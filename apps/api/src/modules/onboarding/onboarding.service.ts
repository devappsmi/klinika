import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../audit/audit.service.js';
import { mfaEnabled } from '../../config/env.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { appUser, organization, type Organization } from '../../db/schema.js';
import { TenantContext } from '../../tenant/tenant-context.js';

/**
 * Setup wizard — steps 1–4 ONLY (ticket hpn; Phase 1 plan §6/§9: the scope is fixed).
 *   1 account       — the administrator's own account is secured (MFA on, terms accepted)
 *   2 profile       — clinic name, address, a way to reach the clinic
 *   3 localization  — language, time zone, currency, units reviewed and confirmed
 *   4 regulatory    — record-keeping parameters reviewed and confirmed
 * Practitioners, services, tariffs and payers need P2/P3 entities and are NOT stubbed here.
 *
 * Progress lives on organization.onboarding, so an administrator can leave and resume.
 * Finishing step 4 moves the organization from 'setup' to 'configured' (hpn AC-6).
 */
export const ONBOARDING_STEPS = ['account', 'profile', 'localization', 'regulatory'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingView {
  organizationId: string;
  slug: string;
  name: string;
  status: Organization['status'];
  configuredAt: Date | null;
  steps: { key: OnboardingStep; done: boolean; completedAt: string | null }[];
  next: OnboardingStep | null;
  /** Set when the next step cannot be completed yet; codes the UI explains. */
  blockers: string[];
}

@Injectable()
export class OnboardingService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async get(): Promise<OnboardingView> {
    return this.db.withTenant(async (tx) => {
      const org = await this.org(tx);
      return this.view(org, await this.blockersFor(tx, org, nextOf(org)));
    });
  }

  async complete(step: OnboardingStep): Promise<OnboardingView> {
    return this.db.withTenant(async (tx) => {
      const org = await this.org(tx);
      const done = org.onboarding.steps ?? {};
      if (done[step]) return this.view(org, []); // idempotent

      const idx = ONBOARDING_STEPS.indexOf(step);
      const missingBefore = ONBOARDING_STEPS.slice(0, idx).filter((s) => !done[s]);
      if (missingBefore.length) throw new ConflictException({ code: 'ONBOARDING_ORDER', message: 'Complete the earlier steps first', missing: missingBefore });

      const blockers = await this.blockersFor(tx, org, step);
      if (blockers.length) throw new UnprocessableEntityException({ code: 'ONBOARDING_INCOMPLETE', message: 'This step is not complete yet', missing: blockers });

      const now = new Date();
      const steps = { ...done, [step]: now.toISOString() };
      const finishing = step === ONBOARDING_STEPS[ONBOARDING_STEPS.length - 1];
      const [after] = await tx
        .update(organization)
        .set({ onboarding: { ...org.onboarding, steps }, ...(finishing && org.status === 'setup' ? { status: 'configured' as const, configuredAt: now } : {}) })
        .where(eq(organization.id, org.id))
        .returning();
      await this.audit.record(tx, { action: 'onboarding.step_completed', category: 'change', resourceType: 'organization', resourceId: org.id, newValue: { step } });
      if (finishing && org.status === 'setup') {
        await this.audit.record(tx, { action: 'organization.configured', category: 'change', resourceType: 'organization', resourceId: org.id, oldValue: { status: org.status }, newValue: { status: 'configured', configuredAt: now } });
      }
      return this.view(after!, await this.blockersFor(tx, after!, nextOf(after!)));
    });
  }

  private async org(tx: Tx): Promise<Organization> {
    const [org] = await tx.select().from(organization).limit(1);
    if (!org) throw new NotFoundException({ code: 'ORGANIZATION_NOT_FOUND' });
    return org;
  }

  /** What still prevents `step` from being completed (empty = can complete). */
  private async blockersFor(tx: Tx, org: Organization, step: OnboardingStep | null): Promise<string[]> {
    const p = this.ctx.requirePrincipal();
    switch (step) {
      case 'account': {
        const [u] = await tx.select({ mfaEnabled: appUser.mfaEnabled }).from(appUser).where(eq(appUser.id, p.userId)).limit(1);
        const out: string[] = [];
        if (mfaEnabled() && !u?.mfaEnabled) out.push('mfa'); // MFA=off: not required
        if (p.legalPending) out.push('legal');
        return out;
      }
      case 'profile': {
        const out: string[] = [];
        if (!org.name.trim()) out.push('name');
        if (!org.address?.line1?.trim()) out.push('address.line1');
        if (!org.address?.city?.trim()) out.push('address.city');
        if (!org.phone?.trim() && !org.email?.trim()) out.push('contact');
        return out;
      }
      default:
        return []; // localization / regulatory: the review itself is the requirement
    }
  }

  private view(org: Organization, blockers: string[]): OnboardingView {
    const done = org.onboarding.steps ?? {};
    return {
      organizationId: org.id,
      slug: org.slug,
      name: org.name,
      status: org.status,
      configuredAt: org.configuredAt,
      steps: ONBOARDING_STEPS.map((key) => ({ key, done: Boolean(done[key]), completedAt: done[key] ?? null })),
      next: nextOf(org),
      blockers,
    };
  }
}

function nextOf(org: Organization): OnboardingStep | null {
  const done = org.onboarding.steps ?? {};
  return ONBOARDING_STEPS.find((s) => !done[s]) ?? null;
}
