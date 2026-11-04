import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import { PlatformAuditService } from '../../audit/platform-audit.service.js';
import { TenantSeedService, type SeededAdmin } from '../../authz/tenant-seed.service.js';
import { getEnv } from '../../config/env.js';
import { seedConfiguration } from '../../configuration/config-seed.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { isUniqueViolation } from '../../db/pg-errors.js';
import { organization, site, tenantEntitlement, type Organization, type Site } from '../../db/schema.js';
import { LegalService } from '../../legal/legal.service.js';
import { installStarterContent } from './starter-content.js';
import { eq } from 'drizzle-orm';

/** Free Core modules every tenant gets (BRD §1.3). Paid add-ons are added by entitlement later. */
export const FREE_CORE_MODULES = ['core'] as const;

export const PROVISIONING_STEPS = ['organization', 'site', 'entitlements', 'configuration', 'roles_and_admin', 'legal', 'starter_content', 'finalize'] as const;
export type ProvisioningStep = (typeof PROVISIONING_STEPS)[number];

export interface ProvisionInput {
  slug: string;
  name: string;
  countryCode: string;
  timezone: string;
  locale?: string;
  defaultSite: { code: string; name?: string };
  admin: { email: string; displayName: string; passwordHash?: string };
  source: 'platform' | 'signup';
  /** Sign-up path: the acceptance given on the sign-up form, recorded for the new tenant. */
  legal?: { documentIds: string[]; locale: string; acceptedAt: Date; ip: string | null; userAgent: string | null };
}

export interface ProvisionResult {
  organization: Organization;
  site: Site;
  admin: SeededAdmin;
  durationMs: number;
}

export interface ProvisionActor {
  type: 'platform' | 'anonymous' | 'system';
  label?: string | null;
  platformUserId?: string | null;
  ip?: string | null;
  requestId?: string | null;
}

export class ProvisioningFault extends Error {
  override readonly name = 'ProvisioningFault';
}

/**
 * Tenant provisioning (FR-CLD-005, ticket hpk) — the most fragile moment in a tenant's life.
 *
 * ONE transaction, bound to the new organization id (so RLS WITH CHECK passes) and to the
 * platform scope (so the caller can mark its sign-up request in the same commit). Either
 * every row exists — organization, default site, entitlements, conservative configuration,
 * security policy, seven roles, the first Clinic Administrator, recorded ToS/DPA acceptance,
 * starter content — or none does. Retrying after a failure is therefore always safe.
 *
 * Duration is measured and written to the platform audit trail (hpk AC-7), so WS-7 can
 * alert on slow or failing runs.
 */
@Injectable()
export class ProvisioningService {
  private readonly log = new Logger('provisioning');

  /** Test-only fault injection (hpk AC-1 / hpv AC-2). Ignored unless NODE_ENV=test. */
  testFaultAt: ProvisioningStep | null = null;

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantSeedService) private readonly seed: TenantSeedService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PlatformAuditService) private readonly platformAudit: PlatformAuditService,
    @Inject(LegalService) private readonly legal: LegalService,
  ) {}

  /**
   * Provision in a fresh transaction. `alsoInTx` runs inside the same transaction after the
   * tenant is complete (the sign-up flow marks its request provisioned there).
   */
  async provision(input: ProvisionInput, actor: ProvisionActor, alsoInTx?: (tx: Tx, result: ProvisionResult) => Promise<void>): Promise<ProvisionResult> {
    const organizationId = crypto.randomUUID();
    const started = performance.now();
    try {
      const result = await this.db.withPlatform(
        async (tx) => {
          const r = await this.provisionIn(tx, organizationId, input);
          const durationMs = Math.round(performance.now() - started);
          const full = { ...r, durationMs };
          if (alsoInTx) await alsoInTx(tx, full);
          await this.platformAudit.record(tx, {
            action: 'tenant.provisioned',
            actorType: actor.type,
            actorLabel: actor.label ?? null,
            actorPlatformUserId: actor.platformUserId ?? null,
            subjectType: 'organization',
            subjectId: organizationId,
            organizationId,
            ip: actor.ip ?? null,
            requestId: actor.requestId ?? null,
            metadata: { source: input.source, slug: input.slug, countryCode: input.countryCode, durationMs },
          });
          return full;
        },
        { tenantId: organizationId },
      );
      this.log.log({ event: 'tenant.provisioned', organizationId, source: input.source, durationMs: result.durationMs }, 'Tenant provisioned');
      return result;
    } catch (e) {
      const durationMs = Math.round(performance.now() - started);
      this.log.warn({ event: 'tenant.provisioning_failed', source: input.source, durationMs, error: (e as Error).message }, 'Provisioning failed and was rolled back');
      // Failure is recorded in its own transaction: the provisioning one is gone.
      await this.db
        .withPlatform((tx) =>
          this.platformAudit.record(tx, {
            action: 'tenant.provisioning_failed',
            actorType: actor.type,
            actorLabel: actor.label ?? null,
            actorPlatformUserId: actor.platformUserId ?? null,
            outcome: 'failure',
            subjectType: 'organization',
            subjectId: organizationId,
            ip: actor.ip ?? null,
            requestId: actor.requestId ?? null,
            metadata: { source: input.source, slug: input.slug, durationMs, error: isUniqueViolation(e) ? 'slug_taken' : (e as Error).name },
          }),
        )
        .catch(() => undefined);
      if (isUniqueViolation(e)) throw new ConflictException({ code: 'ORGANIZATION_SLUG_EXISTS', message: `Slug ${input.slug} is taken` });
      throw e;
    }
  }

  /** The insert sequence, inside a transaction already bound to `organizationId`. */
  private async provisionIn(tx: Tx, organizationId: string, input: ProvisionInput): Promise<Omit<ProvisionResult, 'durationMs'>> {
    this.fault('organization');
    await tx.insert(organization).values({ id: organizationId, slug: input.slug, name: input.name, countryCode: input.countryCode, timezone: input.timezone, status: 'provisioning', source: input.source });

    this.fault('site');
    const [mainSite] = await tx
      .insert(site)
      .values({ organizationId, code: input.defaultSite.code, name: input.defaultSite.name ?? input.name, isDefault: true })
      .returning();

    this.fault('entitlements');
    await tx.insert(tenantEntitlement).values(FREE_CORE_MODULES.map((module) => ({ organizationId, module })));

    this.fault('configuration');
    await seedConfiguration(tx, organizationId, { timezone: input.timezone, countryCode: input.countryCode });

    this.fault('roles_and_admin');
    const admin = await this.seed.seed(tx, organizationId, input.admin);

    this.fault('legal');
    if (input.legal) {
      await this.legal.recordSignupAcceptance(tx, { userId: admin.userId, email: admin.email, ...input.legal });
    }

    this.fault('starter_content');
    const starter = await installStarterContent(tx, { adminUserId: admin.userId, clinicName: input.name, locale: input.locale ?? 'en' });

    this.fault('finalize');
    const [org] = await tx
      .update(organization)
      .set({ status: 'setup', onboarding: { steps: {}, starterContent: starter } })
      .where(eq(organization.id, organizationId))
      .returning();
    await this.audit.record(tx, {
      action: 'organization.provisioned',
      category: 'platform',
      actorType: input.source === 'signup' ? 'user' : 'platform',
      actorUserId: input.source === 'signup' ? admin.userId : null,
      resourceType: 'organization',
      resourceId: organizationId,
      newValue: { slug: input.slug, name: input.name, countryCode: input.countryCode, timezone: input.timezone, adminEmail: admin.email, source: input.source, starterContent: starter },
    });
    return { organization: org!, site: mainSite!, admin };
  }

  private fault(step: ProvisioningStep): void {
    if (this.testFaultAt === step && getEnv().NODE_ENV === 'test') throw new ProvisioningFault(`injected failure at step ${step}`);
  }
}
