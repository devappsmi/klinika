import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { toCsv } from '../common/csv.js';
import { AUDIT_CSV_COLUMNS, AUDIT_EXPORT_MAX_ROWS, AuditSearchSchema, buildAuditSearch, clinicalRowCount, encodeCursor, redactClinical, type AuditRow, type AuditSearch } from './audit-search.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { auditEvent } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';

export type AuditCategory = 'auth' | 'authz' | 'change' | 'read' | 'break_glass' | 'platform' | 'legal';
export type AuditOutcome = 'success' | 'denied' | 'failure';

export interface AuditInput {
  action: string;
  category: AuditCategory;
  outcome?: AuditOutcome;
  resourceType?: string;
  resourceId?: string;
  oldValue?: unknown;
  newValue?: unknown;
  metadata?: Record<string, unknown>;
  /** Override actor (e.g. a failed login names the targeted user without a principal). */
  actorUserId?: string | null;
  actorType?: 'user' | 'system' | 'platform';
}

/** Fields that must never land in audit payloads (NFR-013). Stripped recursively. */
const REDACT_KEYS = new Set(['password', 'passwordHash', 'password_hash', 'newPassword', 'currentPassword', 'temporaryPassword', 'token', 'tokenHash', 'token_hash', 'mfaToken', 'totpCode', 'recoveryCode', 'secret', 'mfaSecretEnc', 'mfa_secret_enc', 'mfaPendingSecretEnc', 'recoveryCodes', 'cookie', 'authorization']);

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 6) return value ?? null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT_KEYS.has(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Append-only audit writer (FR-ADM-005, BR-012, G-6).
 * `record(tx, …)` writes inside the caller's tenant transaction so the audit row commits
 * or rolls back together with the change it describes. `recordNow(…)` opens its own.
 */
@Injectable()
export class AuditService {
  private readonly log = new Logger('audit');

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
  ) {}

  async record(tx: Tx, input: AuditInput): Promise<void> {
    await this.recordMany(tx, [input]);
  }

  /** Several rows in the caller's transaction, written in batches (a master data import). */
  async recordMany(tx: Tx, inputs: AuditInput[]): Promise<void> {
    if (!inputs.length) return;
    const ctx = this.ctx.current();
    const principal = ctx?.principal;
    const tenantId = ctx?.tenantId ?? (await this.tenantOfTx(tx));
    const rows = inputs.map((input) => ({
      organizationId: tenantId,
      actorUserId: input.actorUserId === undefined ? (principal?.userId ?? null) : input.actorUserId,
      actorType: input.actorType ?? (principal ? 'user' : 'system'),
      action: input.action,
      category: input.category,
      outcome: input.outcome ?? 'success',
      resourceType: input.resourceType ?? null,
      resourceId: input.resourceId ?? null,
      oldValue: input.oldValue === undefined ? null : redact(input.oldValue),
      newValue: input.newValue === undefined ? null : redact(input.newValue),
      metadata: (redact(input.metadata ?? {}) as Record<string, unknown>) ?? {},
      requestId: ctx?.requestId ?? null,
      ip: ctx?.ip ?? null,
      breakGlassId: principal?.breakGlassId ?? null,
    }));
    for (let i = 0; i < rows.length; i += 400) await tx.insert(auditEvent).values(rows.slice(i, i + 400));
  }

  /**
   * Detached write: its OWN transaction, so the row survives when the caller's transaction
   * is rolled back by the exception that follows. Use for every denial/failure audit written
   * from inside a transaction that is about to throw. Picks the tenant from the request
   * context, or from `tenantId` when there is none yet (login).
   */
  async recordDetached(input: AuditInput & { tenantId?: string }): Promise<void> {
    const tenantId = input.tenantId ?? this.ctx.current()?.tenantId;
    if (!tenantId) {
      this.log.error({ event: 'audit.no_tenant', action: input.action }, 'Detached audit without tenant');
      return;
    }
    const { tenantId: _t, ...rest } = input;
    try {
      await this.db.withTenantId(tenantId, (tx) => this.record(tx, rest));
    } catch (e) {
      this.log.error({ event: 'audit.write_failed', action: input.action }, (e as Error).message);
    }
  }

  /** Standalone write in the current request's tenant. Never throws into the request path. */
  async recordNow(input: AuditInput): Promise<void> {
    try {
      await this.db.withTenant((tx) => this.record(tx, input));
    } catch (e) {
      this.log.error({ event: 'audit.write_failed', action: input.action }, (e as Error).message);
    }
  }

  /** Same, for an explicit tenant (login failures happen before any request context). */
  async recordForTenant(tenantId: string, input: AuditInput): Promise<void> {
    try {
      await this.db.withTenantId(tenantId, (tx) => this.record(tx, input));
    } catch (e) {
      this.log.error({ event: 'audit.write_failed', action: input.action }, (e as Error).message);
    }
  }

  /** Authorization denial — BR-003 / ticket hp0 AC-4: actor, resource, missing permission. */
  async denied(input: { permission: string; method: string; path: string }): Promise<void> {
    await this.recordNow({
      action: 'authz.denied',
      category: 'authz',
      outcome: 'denied',
      resourceType: 'endpoint',
      resourceId: `${input.method} ${input.path}`,
      metadata: { missingPermission: input.permission },
    });
  }

  /**
   * Audit log search (FR-ADM-014, ticket hpf). Bounded time range (partition pruning),
   * combinable filters, keyset pagination, actor names joined in. READ-ONLY: there is no
   * update/delete path here or anywhere (and the app role has no UPDATE/DELETE grant).
   */
  async search(f: AuditSearch): Promise<{ rows: AuditRow[]; nextCursor: string | null }> {
    return this.db.withTenant(async (tx) => {
      const rows = (await buildAuditSearch(tx, f, f.limit + 1)) as AuditRow[];
      const more = rows.length > f.limit;
      const page = more ? rows.slice(0, f.limit) : rows;
      const last = page.at(-1);
      // A reader who holds clinical.read gets the clinical values as they are: that is a read of clinical content
      // like any other, so it is recorded (category read). A reader without it gets them redacted, nothing to record.
      const clinical = this.canReadClinical() ? clinicalRowCount(page) : 0;
      if (clinical > 0) await this.record(tx, { action: 'audit.clinical_viewed', category: 'read', resourceType: 'audit_event', metadata: { rows: clinical, via: 'search', filter: { ...f, limit: undefined, before: undefined } } });
      return { rows: redactClinical(page, this.canReadClinical()), nextCursor: more && last ? encodeCursor(last.cursorAt, last.id) : null };
    });
  }

  /** Export of a search for external examination (hpf AC-4). The export is itself audited. */
  async exportCsv(f: AuditSearch): Promise<{ csv: string; rows: number; truncated: boolean }> {
    return this.db.withTenant(async (tx) => {
      const rows = (await buildAuditSearch(tx, { ...f, before: undefined }, AUDIT_EXPORT_MAX_ROWS + 1)) as AuditRow[];
      const truncated = rows.length > AUDIT_EXPORT_MAX_ROWS;
      const page = truncated ? rows.slice(0, AUDIT_EXPORT_MAX_ROWS) : rows;
      await this.record(tx, { action: 'audit.exported', category: 'authz', resourceType: 'audit_event', metadata: { filter: { ...f, limit: undefined, before: undefined }, rows: page.length, truncated, clinicalRows: this.canReadClinical() ? clinicalRowCount(page) : 0 } });
      return { csv: toCsv(AUDIT_CSV_COLUMNS, redactClinical(page, this.canReadClinical()) as unknown as Record<string, unknown>[]), rows: page.length, truncated };
    });
  }

  private canReadClinical(): boolean {
    return this.ctx.current()?.principal?.permissions.has('clinical.read') ?? false;
  }

  /** Back-compat shim for callers of the WS-2 slice. */
  async list(filter: Partial<AuditSearch> & { limit?: number }) {
    const parsed = AuditSearchSchema.parse(filter);
    return (await this.search(parsed)).rows;
  }

  private async tenantOfTx(tx: Tx): Promise<string> {
    const r = await tx.execute(sql`select app.current_tenant_id()::text as id`);
    const id = (r.rows[0] as { id: string | null } | undefined)?.id;
    if (!id) throw new Error('audit: no tenant in transaction');
    return id;
  }
}
