import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type pg from 'pg';
import * as schema from './schema.js';
import type { Db } from './pool.js';
import { TenantContext, TenantContextMissingError, isUuid } from '../tenant/tenant-context.js';
import { DB_POOL, DRIZZLE } from './db.tokens.js';

export type Tx = PgTransaction<NodePgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

/**
 * THE data-access boundary for clinic data (BR-030).
 *
 * Every read/write of tenant data goes through `withTenant()`:
 *   BEGIN → set_config('app.tenant_id', <uuid>, true) → your queries → COMMIT
 *
 * `set_config(..., true)` is exactly `SET LOCAL`: it lives and dies with the
 * transaction, so a pooled connection never carries tenant state to the next borrower.
 * Session-level SET is forbidden and caught by scripts/check-tenant-rules.mjs.
 *
 * There is deliberately no `query()` method without a tenant. The two non-tenant entry
 * points below are narrow by construction: a token lookup (RLS lets exactly the row whose
 * token_hash matches through) and a slug lookup against the directory table.
 */
@Injectable()
export class TenantDb implements OnModuleDestroy {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    @Inject(DB_POOL) private readonly pool: pg.Pool,
    @Inject(TenantContext) private readonly ctx: TenantContext,
  ) {}

  /** Runs `fn` in a transaction bound to the tenant from the current request context. */
  async withTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const { tenantId } = this.ctx.require();
    return this.withTenantId(tenantId, fn);
  }

  /**
   * Same, for an explicit tenant id. Used by provisioning (the tenant does not exist in
   * any request context yet — FR-CLD-005), by login (the tenant was just resolved from the
   * organization slug) and by the test harness. Request handlers must use `withTenant()`.
   */
  async withTenantId<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!isUuid(tenantId)) throw new TenantContextMissingError('Refusing transaction: tenant id is not a UUID');
    return this.db.transaction(async (tx) => {
      // Transaction-local (third arg = true). Parameterised: no string concatenation.
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      return fn(tx);
    });
  }

  /**
   * A consistent, read-only view of the tenant's data for a long read (the full data export,
   * FR-PLT-015): REPEATABLE READ, so every table is read as of the same instant, with
   * timestamps rendered in UTC. Same tenant binding as withTenant().
   */
  async withTenantSnapshot<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const { tenantId } = this.ctx.require();
    if (!isUuid(tenantId)) throw new TenantContextMissingError('Refusing transaction: tenant id is not a UUID');
    return this.db.transaction(
      async (tx) => {
        await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true), set_config('TimeZone', 'UTC', true)`);
        return fn(tx);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * Token lookup before the tenant is known (session cookie, reset token). The RLS policy
   * on user_session/auth_token admits only the row whose token_hash equals this value, for
   * this transaction only. Nothing else is visible: no tenant context is set.
   */
  async withLookupHash<T>(tokenHash: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!/^[0-9a-f]{64}$/.test(tokenHash)) throw new TenantContextMissingError('Refusing lookup: token hash is not SHA-256 hex');
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.lookup_hash', ${tokenHash}, true)`);
      return fn(tx);
    });
  }

  /**
   * Platform scope (migration 0004): sign-up requests, platform outbox, platform audit,
   * disposable-domain list. Their RLS admits rows only when app.platform_scope = 'platform'
   * for the current transaction — tenant transactions never set it.
   *
   * `tenantId` additionally binds a tenant for the same transaction. Used by provisioning,
   * where creating the tenant and marking its sign-up request provisioned must commit
   * together (hpk AC-1). Only platform-scoped code paths call this.
   */
  async withPlatform<T>(fn: (tx: Tx) => Promise<T>, opts: { tenantId?: string } = {}): Promise<T> {
    if (opts.tenantId !== undefined && !isUuid(opts.tenantId)) throw new TenantContextMissingError('Refusing transaction: tenant id is not a UUID');
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.platform_scope', 'platform', true)`);
      if (opts.tenantId) await tx.execute(sql`select set_config('app.tenant_id', ${opts.tenantId}, true)`);
      return fn(tx);
    });
  }

  /**
   * Plain transaction with NO tenant and NO platform scope — for global reference tables
   * without RLS (legal_document). Every RLS-protected table returns zero rows in here, so
   * misuse fails closed (BR-032).
   */
  async withReferenceData<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }

  /** organization_directory is the only tenant-column table without RLS (see migration 0002). */
  async resolveOrganizationSlug(slug: string): Promise<{ organizationId: string; status: string } | undefined> {
    const rows = await this.db
      .select({ organizationId: schema.organizationDirectory.organizationId, status: schema.organizationDirectory.status })
      .from(schema.organizationDirectory)
      .where(sql`${schema.organizationDirectory.slug} = ${slug.toLowerCase()}`)
      .limit(1);
    return rows[0];
  }

  /** How many clinics this server holds (organization_directory has no RLS and lists every one). */
  async countOrganizations(): Promise<number> {
    const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(schema.organizationDirectory);
    return r?.n ?? 0;
  }

  /** TENANCY=single: the server's clinic — the directory row, when there is exactly one. */
  async resolveOnlyOrganization(): Promise<{ organizationId: string; status: string } | undefined> {
    const rows = await this.db
      .select({ organizationId: schema.organizationDirectory.organizationId, status: schema.organizationDirectory.status })
      .from(schema.organizationDirectory)
      .limit(2);
    return rows.length === 1 ? rows[0] : undefined;
  }

  async organizationSlugById(organizationId: string): Promise<string | undefined> {
    const rows = await this.db
      .select({ slug: schema.organizationDirectory.slug })
      .from(schema.organizationDirectory)
      .where(sql`${schema.organizationDirectory.organizationId} = ${organizationId}`)
      .limit(1);
    return rows[0]?.slug;
  }

  /** Every tenant id + status from the directory (no personal data) — for platform sweeps. */
  async listDirectory(): Promise<{ organizationId: string; slug: string; status: string }[]> {
    return this.db
      .select({ organizationId: schema.organizationDirectory.organizationId, slug: schema.organizationDirectory.slug, status: schema.organizationDirectory.status })
      .from(schema.organizationDirectory);
  }

  /** Liveness probe only — touches no tenant data. */
  async ping(): Promise<boolean> {
    const r = await this.db.execute(sql`select 1 as ok`);
    return r.rows.length === 1;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
