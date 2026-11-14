import { BadRequestException, ConflictException, GoneException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit, ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException } from '@nestjs/common';
import { and, desc, eq, gt, inArray, lt, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { PlatformAuditService } from '../audit/platform-audit.service.js';
import { randomToken, sha256Hex } from '../auth/crypto.js';
import { PasswordService, type PasswordPolicy } from '../auth/password.service.js';
import { SessionService } from '../auth/session.service.js';
import { getEnv, mfaEnabled, tunable, singleTenant } from '../config/env.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { isUniqueViolation } from '../db/pg-errors.js';
import { disposableEmailDomain, signupRequest, type SignupRequestRow } from '../db/schema.js';
import { LegalService, type CurrentLegalDocument } from '../legal/legal.service.js';
import { PlatformMailer } from '../mail/platform-mailer.service.js';
import { ProvisioningService, type ProvisionActor } from '../modules/provisioning/provisioning.service.js';
import { auditActor, type PlatformActor } from '../platform/platform-access.js';
import type { DisposableDomainsDto, ReviewDto, SignupDto, VerifyDto } from './signup.dto.js';
import { domainCandidates, emailDomain, emailSkeleton, networkPrefix, slugBase, type RiskFlag } from './signup-signals.js';

/** Same values as organization_security_policy defaults: the tenant does not exist yet. */
const SIGNUP_PASSWORD_POLICY: PasswordPolicy = { minPasswordLength: 12, breachedPasswordCheck: true };

export function signupSettings() {
  return {
    verifyTtlHours: tunable('SIGNUP_VERIFY_TTL_HOURS', 24),
    resendCooldownSeconds: tunable('SIGNUP_RESEND_COOLDOWN_SECONDS', 60),
    maxVerificationEmails: tunable('SIGNUP_MAX_VERIFICATION_EMAILS', 6),
    maxVerifyFailures: tunable('SIGNUP_MAX_VERIFY_FAILURES', 5),
    similarEmailThreshold: tunable('SIGNUP_SIMILAR_EMAIL_THRESHOLD', 3),
    networkBurstThreshold: tunable('SIGNUP_NETWORK_BURST_THRESHOLD', 5),
    networkWindowMinutes: tunable('SIGNUP_NETWORK_WINDOW_MINUTES', 60),
    fingerprintThreshold: tunable('SIGNUP_FINGERPRINT_THRESHOLD', 3),
    reviewAll: process.env.SIGNUP_REVIEW_ALL === 'on',
    unverifiedRetentionHours: tunable('SIGNUP_UNVERIFIED_RETENTION_HOURS', 72),
    rejectedRetentionDays: tunable('SIGNUP_REJECTED_RETENTION_DAYS', 30),
  };
}

export interface SignupMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export type VerifyResult =
  | { status: 'provisioned'; organizationSlug: string; session?: { token: string; expiresAt: Date }; alreadyDone?: boolean }
  | { status: 'held' };

export type SignupResult = { status: 'verification_sent'; resendAfterSeconds: number } | VerifyResult;

/** SIGNUP_EMAIL_VERIFICATION: whether a sign-up waits for the confirmation e-mail. */
export function emailVerificationRequired(): boolean {
  return getEnv().SIGNUP_EMAIL_VERIFICATION !== 'off';
}

class AlreadyProvisioned extends Error {}
/** The request was rejected or purged while it was being provisioned. */
class RequestClosed extends Error {}

/** A request still open: waiting for its e-mail, or held for review. */
const OPEN_STATUSES: Array<SignupRequestRow['status']> = ['pending_verification', 'held'];
/** pg_advisory_xact_lock(key, hashtext(email)): one sign-up per address at a time (no-e-mail mode). */
const SIGNUP_EMAIL_LOCK = 727006;

type FormRefusal = 'legal_not_ready' | 'legal_changed' | 'disposable';
interface AcceptedLegal {
  tos: CurrentLegalDocument;
  dpa: CurrentLegalDocument;
}

/** Columns safe to show a System Admin (never the password hash or token hash). */
const REVIEW_COLUMNS = {
  id: signupRequest.id,
  email: signupRequest.email,
  emailDomain: signupRequest.emailDomain,
  displayName: signupRequest.displayName,
  clinicName: signupRequest.clinicName,
  countryCode: signupRequest.countryCode,
  timezone: signupRequest.timezone,
  status: signupRequest.status,
  riskFlags: signupRequest.riskFlags,
  ip: signupRequest.ip,
  netPrefix: signupRequest.netPrefix,
  userAgent: signupRequest.userAgent,
  emailVerifiedAt: signupRequest.emailVerifiedAt,
  verifySentCount: signupRequest.verifySentCount,
  reviewedAt: signupRequest.reviewedAt,
  reviewedBy: signupRequest.reviewedBy,
  reviewNote: signupRequest.reviewNote,
  provisionedOrganizationId: signupRequest.provisionedOrganizationId,
  provisioningMs: signupRequest.provisioningMs,
  createdAt: signupRequest.createdAt,
};

/**
 * Public self sign-up (tickets hph, hpm). Every tenant is a recurring cost with no payment
 * gate in front of it, so the flow is built to be cheap to abuse-proof:
 *
 *  1. POST /v1/signup — form + ToS/DPA acceptance (the versions shown must still be in
 *     force). Rate-limited per IP and per /24. Disposable domains refused. The password is
 *     hashed now; nothing tenant-shaped is created. Re-submitting the same e-mail RESUMES
 *     (resends the link, respecting a cooldown) and never overwrites the first submission —
 *     otherwise anyone could replace a stranger's pending password.
 *  2. POST /v1/signup/verify — token from the e-mail AND the password chosen at step 1.
 *     Requiring both means neither "someone who typed my address" nor "someone who saw my
 *     inbox" can complete a sign-up alone. Abuse signals are evaluated here (when the
 *     sibling requests exist): a suspicious request is HELD for manual review, not refused.
 *  3. Provisioning (atomic, ProvisioningService) + the request marked provisioned + a
 *     session — one transaction. A double click finds the request already provisioned.
 *
 * Unverified requests are purged after SIGNUP_UNVERIFIED_RETENTION_HOURS. Every step lands
 * in platform_audit_event.
 */
@Injectable()
export class SignupService implements OnModuleInit {
  private readonly log = new Logger('signup');

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(LegalService) private readonly legal: LegalService,
    @Inject(PlatformMailer) private readonly mailer: PlatformMailer,
    @Inject(PlatformAuditService) private readonly platformAudit: PlatformAuditService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ProvisioningService) private readonly provisioning: ProvisioningService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (singleTenant()) await this.logSingleTenantState();
    if (!mfaEnabled()) {
      this.log.warn(
        { event: 'auth.mfa_off' },
        'MFA=off: nobody is asked for an authenticator code, including platform staff and clinic administrators. Development servers only — set it back to on before real clinics use it.',
      );
    }
    if (!emailVerificationRequired()) {
      this.log.warn(
        { event: 'signup.email_verification_off' },
        'SIGNUP_EMAIL_VERIFICATION=off: anyone who can open /signup creates a clinic with any e-mail address, unconfirmed. Development servers only — restrict who can reach this server, and set it back to on (with working e-mail) before real clinics use it.',
      );
    }
  }

  /** TENANCY=single: say at start-up what the server is waiting for, and warn when it holds more than one clinic. */
  private async logSingleTenantState(): Promise<void> {
    try {
      const n = await this.db.countOrganizations();
      if (n === 0) {
        this.log.warn(
          { event: 'tenancy.single_first_run' },
          'TENANCY=single: no clinic yet. The first person to open this server sets it up (the sign-up form, no key) and becomes its Clinic Administrator — do not expose the server to the internet before that is done.',
        );
      } else if (n > 1) {
        this.log.warn({ event: 'tenancy.single_many', clinics: n }, `TENANCY=single, but this server holds ${n} clinics. Sign-in needs the Clinic ID until only one is left (reset the database for a clean single-clinic server).`);
      }
    } catch (e) {
      this.log.warn({ event: 'tenancy.state_unknown', error: (e as Error).message }, 'Could not read the number of clinics at start-up');
    }
  }

  /** TENANCY=single: the clinic exists already, so there is nothing left to set up. */
  private async assertSetupOpen(): Promise<void> {
    if (singleTenant() && (await this.db.countOrganizations()) > 0) throw new ConflictException({ code: 'SETUP_COMPLETE', message: 'This server already has its clinic. Sign in instead.' });
  }

  /**
   * What the sign-up (or, on a single-clinic server, the first-run set-up) page needs before anyone is
   * signed in. `needsSetup` is only ever true with TENANCY=single and no clinic yet; `enabled` is whether the
   * form can be used now.
   */
  async publicConfig() {
    const s = signupSettings();
    const single = singleTenant();
    const clinics = single ? await this.db.countOrganizations() : 0;
    const needsSetup = single && clinics === 0;
    const open = getEnv().SIGNUP_ENABLED === 'on' && (!single || needsSetup);
    // Whether sign-in asks for a Clinic ID: always on a multi-clinic server, and on a single-clinic one only
    // while it holds several clinics anyway (a server switched over from multi), so nobody is locked out.
    const clinicIdRequired = !single || clinics > 1;
    return { tenancy: getEnv().TENANCY, needsSetup, clinicIdRequired, enabled: open, minPasswordLength: SIGNUP_PASSWORD_POLICY.minPasswordLength, resendCooldownSeconds: s.resendCooldownSeconds, emailVerification: emailVerificationRequired() };
  }

  // ---------------------------------------------------------------------------
  // 1. Sign-up
  // ---------------------------------------------------------------------------

  async signup(dto: SignupDto, meta: SignupMeta): Promise<SignupResult> {
    await this.assertSetupOpen();
    if (getEnv().SIGNUP_ENABLED !== 'on') throw new ServiceUnavailableException({ code: 'SIGNUP_DISABLED', message: 'New registrations are paused. Please try again later.' });
    const problems = await this.passwords.validate(dto.password, SIGNUP_PASSWORD_POLICY, { email: dto.email });
    if (problems.length) throw new UnprocessableEntityException({ code: 'PASSWORD_POLICY', message: 'Password does not meet the policy', problems });
    if (!emailVerificationRequired()) return this.signupWithoutEmail(dto, meta);

    const passwordHash = await this.passwords.hash(dto.password); // CPU-heavy: outside the transaction
    const settings = signupSettings();
    const domain = emailDomain(dto.email);

    const outcome = await this.db.withPlatform(async (tx): Promise<'accepted' | FormRefusal> => {
      const form = await this.checkForm(tx, dto, meta, domain);
      if (!form.ok) return form.refusal;

      const [open] = await tx
        .select()
        .from(signupRequest)
        .where(and(eq(signupRequest.email, dto.email), inArray(signupRequest.status, OPEN_STATUSES)))
        .for('update')
        .limit(1);
      if (open) {
        // Resume, never overwrite (see class comment).
        const sent = open.status === 'pending_verification' ? await this.sendVerification(tx, open) : false;
        await this.platformAudit.record(tx, { action: 'signup.resubmitted', actorType: 'anonymous', subjectType: 'signup_request', subjectId: open.id, ip: meta.ip, requestId: meta.requestId, metadata: { status: open.status, emailSent: sent } });
        return 'accepted';
      }

      const [row] = await tx.insert(signupRequest).values(this.newRequest(dto, meta, domain, passwordHash, form)).returning();
      await this.sendVerification(tx, row!);
      await this.recordRequested(tx, row!, dto, meta, form);
      return 'accepted';
    }).catch((e: unknown) => {
      // Two submissions racing on the same e-mail: the partial unique index lets one win.
      if (isUniqueViolation(e)) return 'accepted' as const;
      throw e;
    });

    if (outcome !== 'accepted') this.refuseForm(outcome);
    return { status: 'verification_sent', resendAfterSeconds: settings.resendCooldownSeconds };
  }

  /**
   * SIGNUP_EMAIL_VERIFICATION=off (development server without e-mail): no link is mailed. The
   * request is admitted at once — the same abuse checks as /verify, then provisioning and a
   * session, or held for review. With no e-mail proving who is asking:
   *  - a request already waiting for the address resumes only with the password chosen then;
   *    wrong passwords are counted, audited and lock the request exactly as on /verify;
   *  - a clinic provisioned for the address in the last 24 hours is not created again (a
   *    repeated submit, or one racing a reviewer's release) → 409 SIGNUP_ALREADY_PROVISIONED;
   *  - an address a reviewer rejected is held for review again, never provisioned directly.
   * Submits for one address run one at a time (advisory lock). The CPU-heavy password work is
   * done before that, never inside a transaction or while holding a row lock.
   */
  private async signupWithoutEmail(dto: SignupDto, meta: SignupMeta): Promise<VerifyResult> {
    const s = signupSettings();
    const domain = emailDomain(dto.email);
    type Step = { kind: 'retry' | 'bad_password' | 'locked' | 'exists' | 'held' | FormRefusal } | { kind: 'provision'; row: SignupRequestRow };

    for (let attempt = 0; attempt < 3; attempt++) {
      // A waiting request, read without locks so its password is checked outside the transaction.
      const [seen] = await this.db.withPlatform((tx) =>
        tx
          .select({ id: signupRequest.id, passwordHash: signupRequest.passwordHash })
          .from(signupRequest)
          .where(and(eq(signupRequest.email, dto.email), inArray(signupRequest.status, OPEN_STATUSES)))
          .limit(1),
      );
      const passwordMatches = seen?.passwordHash ? await this.passwords.verify(seen.passwordHash, dto.password) : false;
      const newHash = seen ? null : await this.passwords.hash(dto.password);

      const step = await this.db
        .withPlatform(async (tx): Promise<Step> => {
          await tx.execute(sql`select pg_advisory_xact_lock(${SIGNUP_EMAIL_LOCK}, hashtext(${dto.email}))`);
          const form = await this.checkForm(tx, dto, meta, domain);
          if (!form.ok) return { kind: form.refusal };
          const rows = await tx
            .select()
            .from(signupRequest)
            .where(
              and(
                eq(signupRequest.email, dto.email),
                or(inArray(signupRequest.status, [...OPEN_STATUSES, 'rejected']), and(eq(signupRequest.status, 'provisioned'), gt(signupRequest.provisionedAt, new Date(Date.now() - 24 * 3_600_000)))),
              ),
            )
            .orderBy(desc(signupRequest.createdAt))
            .for('update');

          const open = rows.find((r) => r.status === 'pending_verification' || r.status === 'held');
          if (open) {
            // Changed since the password was checked (provisioned, rejected, replaced): look again.
            if (!seen || seen.id !== open.id || seen.passwordHash !== open.passwordHash) return { kind: 'retry' };
            if (!open.passwordHash || open.verifyFailedAttempts >= s.maxVerifyFailures) return { kind: 'locked' };
            if (!passwordMatches) {
              const failures = open.verifyFailedAttempts + 1;
              const locked = failures >= s.maxVerifyFailures;
              await tx.update(signupRequest).set({ verifyFailedAttempts: failures, ...(locked ? { verifyTokenHash: null } : {}) }).where(eq(signupRequest.id, open.id));
              await this.platformAudit.record(tx, { action: 'signup.verify_failed', actorType: 'anonymous', outcome: 'denied', subjectType: 'signup_request', subjectId: open.id, ip: meta.ip, requestId: meta.requestId, metadata: { failures, locked, via: 'resubmit', emailVerification: 'off' } });
              return { kind: locked ? 'locked' : 'bad_password' };
            }
            await this.platformAudit.record(tx, { action: 'signup.resubmitted', actorType: 'anonymous', subjectType: 'signup_request', subjectId: open.id, ip: meta.ip, requestId: meta.requestId, metadata: { status: open.status, emailSent: false, emailVerification: 'off' } });
            return this.admit(tx, open, meta, false);
          }
          if (seen) return { kind: 'retry' }; // the waiting request was closed meanwhile
          if (rows.some((r) => r.status === 'provisioned')) {
            await this.platformAudit.record(tx, { action: 'signup.refused', actorType: 'anonymous', outcome: 'denied', ip: meta.ip, requestId: meta.requestId, metadata: { reason: 'already_provisioned', domain, emailVerification: 'off' } });
            return { kind: 'exists' };
          }
          if (!newHash) return { kind: 'retry' };

          const [row] = await tx.insert(signupRequest).values(this.newRequest(dto, meta, domain, newHash, form)).returning();
          await this.recordRequested(tx, row!, dto, meta, form);
          return this.admit(tx, row!, meta, false, rows.some((r) => r.status === 'rejected') ? ['previously_rejected'] : []);
        })
        .catch((e: unknown): Step => {
          if (isUniqueViolation(e)) return { kind: 'retry' };
          throw e;
        });

      switch (step.kind) {
        case 'retry':
          continue;
        case 'legal_not_ready':
        case 'legal_changed':
        case 'disposable':
          return this.refuseForm(step.kind);
        case 'bad_password':
          throw new ConflictException({ code: 'SIGNUP_PENDING', message: 'A registration with this e-mail is already waiting. Sign up again with the password you chose then.' });
        case 'locked':
          throw new ConflictException({ code: 'SIGNUP_LOCKED', message: 'Too many wrong passwords for the registration waiting with this e-mail. Please contact support.' });
        case 'exists':
          throw new ConflictException({ code: 'SIGNUP_ALREADY_PROVISIONED', message: 'A clinic was created for this e-mail in the last 24 hours. Sign in with its Clinic ID, or use another e-mail.' });
        case 'held':
          return { status: 'held' };
        case 'provision':
          return this.provisionFrom(step.row, { type: 'anonymous', ip: meta.ip, requestId: meta.requestId }, { session: meta });
      }
    }
    throw new ConflictException({ code: 'SIGNUP_RETRY', message: 'The registration changed while it was being saved. Please try again.' });
  }

  /** The legal versions shown must still be in force; disposable domains are refused (audited). */
  private async checkForm(tx: Tx, dto: SignupDto, meta: SignupMeta, domain: string): Promise<({ ok: true } & AcceptedLegal) | { ok: false; refusal: FormRefusal }> {
    const legalDocs = await this.legal.currentIn(tx, dto.locale);
    const tos = legalDocs.find((d) => d.kind === 'tos');
    const dpa = legalDocs.find((d) => d.kind === 'dpa');
    if (!tos || !dpa) return { ok: false, refusal: 'legal_not_ready' };
    if (tos.id !== dto.tosDocumentId || dpa.id !== dto.dpaDocumentId) return { ok: false, refusal: 'legal_changed' };
    if (await this.isDisposable(tx, domain)) {
      await this.platformAudit.record(tx, { action: 'signup.refused', actorType: 'anonymous', outcome: 'denied', ip: meta.ip, requestId: meta.requestId, metadata: { reason: 'disposable_domain', domain } });
      return { ok: false, refusal: 'disposable' };
    }
    return { ok: true, tos, dpa };
  }

  private refuseForm(refusal: FormRefusal): never {
    if (refusal === 'legal_not_ready') throw new ServiceUnavailableException({ code: 'LEGAL_NOT_READY', message: 'Registration opens once the Terms of Service and Data Processing Agreement are published.' });
    if (refusal === 'legal_changed') throw new ConflictException({ code: 'LEGAL_VERSION_CHANGED', message: 'The terms were updated while you were filling in the form. Please review them again.' });
    throw new UnprocessableEntityException({ code: 'EMAIL_DISPOSABLE', message: 'Please use a permanent e-mail address for your clinic.' });
  }

  private newRequest(dto: SignupDto, meta: SignupMeta, domain: string, passwordHash: string, legal: AcceptedLegal) {
    return {
      email: dto.email,
      emailDomain: domain,
      emailSkeleton: emailSkeleton(dto.email),
      displayName: dto.displayName,
      passwordHash,
      clinicName: dto.clinicName,
      countryCode: dto.countryCode,
      timezone: dto.timezone,
      locale: dto.locale,
      tosDocumentId: legal.tos.id,
      dpaDocumentId: legal.dpa.id,
      legalLocale: legal.tos.locale,
      legalAcceptedAt: new Date(),
      ip: meta.ip ?? null,
      netPrefix: networkPrefix(meta.ip) ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      fingerprint: dto.fingerprint ?? null,
    };
  }

  private async recordRequested(tx: Tx, row: SignupRequestRow, dto: SignupDto, meta: SignupMeta, legal: AcceptedLegal) {
    await this.platformAudit.record(tx, {
      action: 'signup.requested',
      actorType: 'anonymous',
      subjectType: 'signup_request',
      subjectId: row.id,
      ip: meta.ip,
      requestId: meta.requestId,
      metadata: { domain: row.emailDomain, countryCode: dto.countryCode, netPrefix: row.netPrefix, tos: legal.tos.version, dpa: legal.dpa.version, legalLocale: legal.tos.locale, ...(emailVerificationRequired() ? {} : { emailVerification: 'off' }) },
    });
  }

  /** Always answers the same way, whether or not the address is known. */
  async resend(email: string, meta: SignupMeta): Promise<{ status: 'verification_sent'; resendAfterSeconds: number }> {
    await this.assertSetupOpen();
    // Without e-mail confirmation there is no link to send (the answer stays the same).
    if (emailVerificationRequired()) await this.db.withPlatform(async (tx) => {
      const [open] = await tx
        .select()
        .from(signupRequest)
        .where(and(eq(signupRequest.email, email), eq(signupRequest.status, 'pending_verification')))
        .for('update')
        .limit(1);
      if (!open) return;
      const sent = await this.sendVerification(tx, open);
      await this.platformAudit.record(tx, { action: 'signup.resend_requested', actorType: 'anonymous', subjectType: 'signup_request', subjectId: open.id, ip: meta.ip, requestId: meta.requestId, metadata: { emailSent: sent } });
    });
    return { status: 'verification_sent', resendAfterSeconds: signupSettings().resendCooldownSeconds };
  }

  /** Issues a fresh link (the previous one stops working). Respects cooldown and a per-request cap. */
  private async sendVerification(tx: Tx, row: SignupRequestRow): Promise<boolean> {
    const s = signupSettings();
    const now = Date.now();
    if (row.lastSentAt && now - row.lastSentAt.getTime() < s.resendCooldownSeconds * 1000) return false;
    if (row.verifySentCount >= s.maxVerificationEmails) return false;
    const token = randomToken(32);
    const expiresAt = new Date(now + s.verifyTtlHours * 3_600_000);
    await tx
      .update(signupRequest)
      .set({ verifyTokenHash: sha256Hex(token), verifyExpiresAt: expiresAt, verifySentCount: row.verifySentCount + 1, lastSentAt: new Date(now), verifyFailedAttempts: 0 })
      .where(eq(signupRequest.id, row.id));
    const link = `${getEnv().WEB_ORIGIN}/signup/verify?token=${encodeURIComponent(token)}`;
    await this.mailer.queue(tx, { to: row.email, template: 'signup_verify', locale: row.locale, data: { displayName: row.displayName, clinic: row.clinicName, link, expiresAt: expiresAt.toISOString() } });
    return true;
  }

  // ---------------------------------------------------------------------------
  // 2. Verification
  // ---------------------------------------------------------------------------

  async verify(dto: VerifyDto, meta: SignupMeta): Promise<VerifyResult> {
    const tokenHash = sha256Hex(dto.token);
    const s = signupSettings();

    type Step = { kind: 'invalid' | 'expired' | 'locked' | 'bad_password' | 'held' } | { kind: 'already'; organizationId: string } | { kind: 'provision'; row: SignupRequestRow };
    // The transaction never throws on a business outcome: the failed-attempt counter must commit.
    const step = await this.db.withPlatform(async (tx): Promise<Step> => {
      const [row] = await tx.select().from(signupRequest).where(eq(signupRequest.verifyTokenHash, tokenHash)).for('update').limit(1);
      if (!row || row.status === 'rejected') return { kind: 'invalid' };
      if (row.status === 'provisioned' && row.provisionedOrganizationId) return { kind: 'already', organizationId: row.provisionedOrganizationId };
      if (row.verifyExpiresAt && row.verifyExpiresAt.getTime() < Date.now()) return { kind: 'expired' };
      if (!row.passwordHash) return { kind: 'invalid' };

      if (!(await this.passwords.verify(row.passwordHash, dto.password))) {
        const failures = row.verifyFailedAttempts + 1;
        const locked = failures >= s.maxVerifyFailures;
        await tx.update(signupRequest).set({ verifyFailedAttempts: failures, ...(locked ? { verifyTokenHash: null } : {}) }).where(eq(signupRequest.id, row.id));
        await this.platformAudit.record(tx, { action: 'signup.verify_failed', actorType: 'anonymous', outcome: 'denied', subjectType: 'signup_request', subjectId: row.id, ip: meta.ip, requestId: meta.requestId, metadata: { failures, locked } });
        return { kind: locked ? 'locked' : 'bad_password' };
      }

      return this.admit(tx, row, meta, true);
    });

    switch (step.kind) {
      case 'invalid':
        throw new BadRequestException({ code: 'SIGNUP_TOKEN_INVALID', message: 'This link is not valid. Request a new one.' });
      case 'expired':
        throw new GoneException({ code: 'SIGNUP_TOKEN_EXPIRED', message: 'This link has expired. Request a new one.' });
      case 'locked':
        throw new BadRequestException({ code: 'SIGNUP_TOKEN_LOCKED', message: 'Too many wrong passwords. Request a new link.' });
      case 'bad_password':
        throw new UnauthorizedException({ code: 'SIGNUP_PASSWORD_MISMATCH', message: 'That is not the password you chose when signing up.' });
      case 'held':
        return { status: 'held' };
      case 'already':
        return { status: 'provisioned', organizationSlug: (await this.db.organizationSlugById(step.organizationId)) ?? '', alreadyDone: true };
      case 'provision': {
        const r = await this.provisionFrom(step.row, { type: 'anonymous', ip: meta.ip, requestId: meta.requestId }, { session: meta });
        return r;
      }
    }
  }

  /**
   * The step after the e-mail is confirmed — or, with SIGNUP_EMAIL_VERIFICATION=off, right after
   * the sign-up: a suspicious request is held for review, any other goes on to provisioning.
   * `verified` = the e-mail link was used (recorded); otherwise the skip is recorded instead.
   */
  private async admit(tx: Tx, row: SignupRequestRow, meta: SignupMeta, verified: boolean, extraFlags: RiskFlag[] = []): Promise<{ kind: 'held' } | { kind: 'provision'; row: SignupRequestRow }> {
    // A single-clinic server has no reviewer: nothing is held there, not even a request left over from multi mode.
    if (row.status === 'held' && !singleTenant()) return { kind: 'held' };
    const now = new Date();
    const verifiedAt = verified ? (row.emailVerifiedAt ?? now) : row.emailVerifiedAt;
    const flags = singleTenant() ? [] : [...extraFlags, ...(await this.riskFlags(tx, row))];
    if (flags.length) {
      await tx.update(signupRequest).set({ status: 'held', riskFlags: flags, emailVerifiedAt: verifiedAt }).where(eq(signupRequest.id, row.id));
      // Its text thanks the applicant for confirming the address: only sent once it was confirmed.
      if (verifiedAt) await this.mailer.queue(tx, { to: row.email, template: 'signup_held', locale: row.locale, data: { displayName: row.displayName, clinic: row.clinicName } });
      await this.platformAudit.record(tx, { action: 'signup.held', actorType: 'system', subjectType: 'signup_request', subjectId: row.id, ip: meta.ip, requestId: meta.requestId, metadata: { flags, emailVerified: verified } });
      this.log.warn({ event: 'signup.held', flags, signupId: row.id }, 'Sign-up held for review');
      return { kind: 'held' };
    }
    if (verified) {
      await tx.update(signupRequest).set({ emailVerifiedAt: verifiedAt }).where(eq(signupRequest.id, row.id));
      await this.platformAudit.record(tx, { action: 'signup.verified', actorType: 'anonymous', subjectType: 'signup_request', subjectId: row.id, ip: meta.ip, requestId: meta.requestId });
    } else {
      await this.platformAudit.record(tx, { action: 'signup.verification_skipped', actorType: 'system', subjectType: 'signup_request', subjectId: row.id, ip: meta.ip, requestId: meta.requestId, metadata: { reason: 'SIGNUP_EMAIL_VERIFICATION=off' } });
    }
    return { kind: 'provision', row: { ...row, emailVerifiedAt: verifiedAt } };
  }

  /** Abuse signals for a request, evaluated against its siblings (hpm AC-2). */
  async riskFlags(tx: Tx, row: SignupRequestRow): Promise<RiskFlag[]> {
    // A single-clinic server has no reviewer to release a held set-up (the platform console is off), and
    // the one clinic is the whole point of the server: nothing is held there.
    if (singleTenant()) return [];
    const s = signupSettings();
    const flags: RiskFlag[] = [];
    const since24h = new Date(Date.now() - 24 * 3_600_000);
    const countWhere = async (cond: ReturnType<typeof and>) => {
      const r = await tx.select({ n: sql<number>`count(*)::int` }).from(signupRequest).where(cond);
      return r[0]?.n ?? 0;
    };
    if ((await countWhere(and(eq(signupRequest.emailDomain, row.emailDomain), eq(signupRequest.emailSkeleton, row.emailSkeleton), gt(signupRequest.createdAt, since24h)))) >= s.similarEmailThreshold) flags.push('similar_email');
    if (row.netPrefix && (await countWhere(and(eq(signupRequest.netPrefix, row.netPrefix), gt(signupRequest.createdAt, new Date(Date.now() - s.networkWindowMinutes * 60_000))))) >= s.networkBurstThreshold) flags.push('network_burst');
    if (row.fingerprint && (await countWhere(and(eq(signupRequest.fingerprint, row.fingerprint), gt(signupRequest.createdAt, since24h)))) >= s.fingerprintThreshold) flags.push('shared_fingerprint');
    if (s.reviewAll) flags.push('manual_review_all');
    return flags;
  }

  // ---------------------------------------------------------------------------
  // 3. Provisioning from a request (self-service or released by a reviewer)
  // ---------------------------------------------------------------------------

  private async provisionFrom(row: SignupRequestRow, actor: ProvisionActor, opts: { session?: SignupMeta; review?: ReviewDto & { reviewer: string } }): Promise<Extract<VerifyResult, { status: 'provisioned' }>> {
    const base = slugBase(row.clinicName);
    for (let attempt = 0; attempt < 6; attempt++) {
      const slug = attempt === 0 ? base : `${base.slice(0, 33)}-${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'x'}`;
      if (await this.db.resolveOrganizationSlug(slug)) continue;
      let session: { token: string; expiresAt: Date } | undefined;
      try {
        const result = await this.provisioning.provision(
          {
            slug,
            name: row.clinicName,
            countryCode: row.countryCode,
            timezone: row.timezone,
            locale: row.locale,
            defaultSite: { code: 'MAIN' },
            admin: { email: row.email, displayName: row.displayName, passwordHash: row.passwordHash! },
            source: 'signup',
            legal: { documentIds: [row.tosDocumentId, row.dpaDocumentId], locale: row.legalLocale, acceptedAt: row.legalAcceptedAt, ip: row.ip, userAgent: row.userAgent },
          },
          actor,
          async (tx, r) => {
            const [locked] = await tx.select({ status: signupRequest.status }).from(signupRequest).where(eq(signupRequest.id, row.id)).for('update').limit(1);
            if (!locked || locked.status === 'rejected') throw new RequestClosed();
            if (locked.status === 'provisioned') throw new AlreadyProvisioned();
            await tx
              .update(signupRequest)
              .set({
                status: 'provisioned',
                provisionedOrganizationId: r.organization.id,
                provisionedAt: new Date(),
                provisioningMs: r.durationMs,
                passwordHash: null, // now lives only on the admin account
                ...(opts.review ? { reviewedAt: new Date(), reviewedBy: opts.review.reviewer, reviewNote: opts.review.note ?? null } : {}),
              })
              .where(eq(signupRequest.id, row.id));
            await this.platformAudit.record(tx, {
              action: opts.review ? 'signup.released' : 'signup.provisioned',
              actorType: actor.type,
              actorLabel: actor.label ?? null,
              actorPlatformUserId: actor.platformUserId ?? null,
              subjectType: 'signup_request',
              subjectId: row.id,
              organizationId: r.organization.id,
              ip: actor.ip ?? null,
              requestId: actor.requestId ?? null,
              metadata: { slug, durationMs: r.durationMs, ...(opts.review?.note ? { note: opts.review.note } : {}) },
            });
            const loginUrl = singleTenant() ? `${getEnv().WEB_ORIGIN}/auth/login` : `${getEnv().WEB_ORIGIN}/auth/login?clinic=${encodeURIComponent(slug)}`;
            await this.mailer.queue(tx, {
              to: row.email,
              template: opts.review ? 'signup_approved' : singleTenant() ? 'signup_welcome_single' : 'signup_welcome',
              locale: row.locale,
              data: { displayName: row.displayName, clinic: row.clinicName, slug, email: row.email, loginUrl },
            });
            if (opts.session) {
              const sess = await this.sessions.create(tx, { userId: r.admin.userId, ip: opts.session.ip, userAgent: opts.session.userAgent, mfaVerified: false });
              await this.audit.record(tx, { action: 'auth.login.succeeded', category: 'auth', actorUserId: r.admin.userId, actorType: 'user', resourceType: 'session', resourceId: sess.sessionId, metadata: { via: row.emailVerifiedAt ? 'signup_verification' : 'signup_unverified' } });
              session = { token: sess.token, expiresAt: sess.expiresAt };
            }
          },
        );
        return { status: 'provisioned', organizationSlug: result.organization.slug, session };
      } catch (e) {
        if (e instanceof RequestClosed) throw new ConflictException({ code: 'SIGNUP_CLOSED', message: 'This registration was rejected or has expired, so no clinic was created.' });
        if (e instanceof AlreadyProvisioned) {
          const [again] = await this.db.withPlatform((tx) => tx.select({ org: signupRequest.provisionedOrganizationId }).from(signupRequest).where(eq(signupRequest.id, row.id)).limit(1));
          return { status: 'provisioned', organizationSlug: again?.org ? ((await this.db.organizationSlugById(again.org)) ?? '') : '', alreadyDone: true };
        }
        if (e instanceof ConflictException && (e.getResponse() as { code?: string }).code === 'ORGANIZATION_SLUG_EXISTS') continue;
        throw e;
      }
    }
    throw new ConflictException({ code: 'ORGANIZATION_SLUG_EXHAUSTED', message: 'Could not allocate a clinic ID. Please try again.' });
  }

  // ---------------------------------------------------------------------------
  // Platform: review, maintenance, metrics, disposable domains (hpm AC-4/5/6)
  // ---------------------------------------------------------------------------

  async list(filter: { status?: SignupRequestRow['status']; limit: number }) {
    return this.db.withPlatform((tx) =>
      tx
        .select(REVIEW_COLUMNS)
        .from(signupRequest)
        .where(filter.status ? eq(signupRequest.status, filter.status) : undefined)
        .orderBy(desc(signupRequest.createdAt))
        .limit(filter.limit),
    );
  }

  async release(id: string, review: ReviewDto, actor: PlatformActor, meta: SignupMeta) {
    const who = auditActor(actor);
    const row = await this.db.withPlatform(async (tx) => {
      const [r] = await tx.select().from(signupRequest).where(eq(signupRequest.id, id)).limit(1);
      return r;
    });
    if (!row) throw new NotFoundException({ code: 'SIGNUP_NOT_FOUND' });
    if (row.status !== 'held') throw new ConflictException({ code: 'SIGNUP_NOT_HELD', message: `Request is ${row.status}` });
    const r = await this.provisionFrom(row, { type: 'platform', label: who.actorLabel, platformUserId: who.actorPlatformUserId, ip: meta.ip, requestId: meta.requestId }, { review: { ...review, reviewer: who.actorLabel } });
    return { status: 'provisioned' as const, organizationSlug: r.organizationSlug };
  }

  async reject(id: string, review: ReviewDto, actor: PlatformActor, meta: SignupMeta) {
    const who = auditActor(actor);
    return this.db.withPlatform(async (tx) => {
      const [row] = await tx.select().from(signupRequest).where(eq(signupRequest.id, id)).for('update').limit(1);
      if (!row) throw new NotFoundException({ code: 'SIGNUP_NOT_FOUND' });
      if (row.status !== 'held' && row.status !== 'pending_verification') throw new ConflictException({ code: 'SIGNUP_NOT_REVIEWABLE', message: `Request is ${row.status}` });
      await tx
        .update(signupRequest)
        .set({ status: 'rejected', reviewedAt: new Date(), reviewedBy: who.actorLabel, reviewNote: review.note ?? null, passwordHash: null, verifyTokenHash: null })
        .where(eq(signupRequest.id, id));
      if (row.emailVerifiedAt) await this.mailer.queue(tx, { to: row.email, template: 'signup_rejected', locale: row.locale, data: { displayName: row.displayName, clinic: row.clinicName } });
      await this.platformAudit.record(tx, { ...who, action: 'signup.rejected', subjectType: 'signup_request', subjectId: id, ip: meta.ip, requestId: meta.requestId, metadata: { previous: row.status, note: review.note ?? null } });
      return { status: 'rejected' as const };
    });
  }

  /** Purges never-verified requests and old rejections (hph AC-5). Safe to run on every replica. */
  async runMaintenance(now = new Date()): Promise<{ skipped?: true; purgedUnverified: number; purgedRejected: number }> {
    const s = signupSettings();
    return this.db.withPlatform(async (tx) => {
      const lock = await tx.execute(sql`select pg_try_advisory_xact_lock(727005) as got`);
      if (!(lock.rows[0] as { got: boolean }).got) return { skipped: true as const, purgedUnverified: 0, purgedRejected: 0 };
      const unverified = await tx
        .delete(signupRequest)
        .where(and(eq(signupRequest.status, 'pending_verification'), lt(signupRequest.createdAt, new Date(now.getTime() - s.unverifiedRetentionHours * 3_600_000))))
        .returning({ id: signupRequest.id });
      const rejected = await tx
        .delete(signupRequest)
        .where(and(eq(signupRequest.status, 'rejected'), lt(signupRequest.createdAt, new Date(now.getTime() - s.rejectedRetentionDays * 86_400_000))))
        .returning({ id: signupRequest.id });
      if (unverified.length || rejected.length) {
        await this.platformAudit.record(tx, {
          action: 'signup.purged',
          actorType: 'system',
          metadata: { unverified: unverified.length, rejected: rejected.length, unverifiedOlderThanHours: s.unverifiedRetentionHours, rejectedOlderThanDays: s.rejectedRetentionDays },
        });
      }
      return { purgedUnverified: unverified.length, purgedRejected: rejected.length };
    });
  }

  /** Sign-up rate and provisioning timing for dashboards/alerts (hpm AC-6, hpk AC-7; alert rules in WS-7). */
  async metrics() {
    return this.db.withPlatform(async (tx) => {
      const r = await tx.execute(sql`
        select
          (select count(*)::int from signup_request where created_at > now() - interval '1 hour')  as requested_1h,
          (select count(*)::int from signup_request where created_at > now() - interval '24 hours') as requested_24h,
          (select count(*)::int from signup_request where status = 'held') as held_now,
          (select count(*)::int from signup_request where status = 'pending_verification') as pending_now,
          (select count(*)::int from signup_request where status = 'provisioned' and provisioned_at > now() - interval '24 hours') as provisioned_24h,
          (select count(*)::int from platform_audit_event where action = 'signup.refused' and occurred_at > now() - interval '24 hours') as refused_24h,
          (select count(*)::int from platform_audit_event where action = 'tenant.provisioning_failed' and occurred_at > now() - interval '24 hours') as provisioning_failed_24h,
          (select count(*)::int from platform_audit_event where action = 'tenant.provisioned' and occurred_at > now() - interval '24 hours') as provisioned_runs_24h,
          (select percentile_cont(0.5) within group (order by (metadata->>'durationMs')::int) from platform_audit_event where action = 'tenant.provisioned' and occurred_at > now() - interval '24 hours') as provisioning_p50_ms,
          (select percentile_cont(0.95) within group (order by (metadata->>'durationMs')::int) from platform_audit_event where action = 'tenant.provisioned' and occurred_at > now() - interval '24 hours') as provisioning_p95_ms,
          (select max((metadata->>'durationMs')::int) from platform_audit_event where action = 'tenant.provisioned' and occurred_at > now() - interval '24 hours') as provisioning_max_ms
      `);
      const m = r.rows[0] as Record<string, number | null>;
      const num = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));
      return {
        signups: { requested1h: m.requested_1h, requested24h: m.requested_24h, pendingNow: m.pending_now, heldNow: m.held_now, provisioned24h: m.provisioned_24h, refused24h: m.refused_24h },
        provisioning: { runs24h: m.provisioned_runs_24h, failed24h: m.provisioning_failed_24h, p50Ms: num(m.provisioning_p50_ms), p95Ms: num(m.provisioning_p95_ms), maxMs: num(m.provisioning_max_ms) },
      };
    });
  }

  private async isDisposable(tx: Tx, domain: string): Promise<boolean> {
    const hit = await tx.select({ d: disposableEmailDomain.domain }).from(disposableEmailDomain).where(inArray(disposableEmailDomain.domain, domainCandidates(domain))).limit(1);
    return hit.length > 0;
  }

  async listDisposable() {
    return this.db.withPlatform((tx) => tx.select().from(disposableEmailDomain).orderBy(disposableEmailDomain.domain));
  }

  async addDisposable(dto: DisposableDomainsDto, actor: PlatformActor, meta: SignupMeta) {
    const who = auditActor(actor);
    return this.db.withPlatform(async (tx) => {
      const unique = [...new Set(dto.domains)];
      const added = await tx
        .insert(disposableEmailDomain)
        .values(unique.map((domain) => ({ domain, source: dto.source, addedBy: who.actorLabel })))
        .onConflictDoNothing()
        .returning({ domain: disposableEmailDomain.domain });
      await this.platformAudit.record(tx, { ...who, action: 'disposable_domains.added', ip: meta.ip, requestId: meta.requestId, metadata: { requested: unique.length, added: added.length, source: dto.source } });
      return { added: added.length };
    });
  }

  async removeDisposable(domain: string, actor: PlatformActor, meta: SignupMeta) {
    const who = auditActor(actor);
    return this.db.withPlatform(async (tx) => {
      const removed = await tx.delete(disposableEmailDomain).where(eq(disposableEmailDomain.domain, domain.toLowerCase())).returning({ domain: disposableEmailDomain.domain });
      if (!removed.length) throw new NotFoundException({ code: 'DOMAIN_NOT_FOUND' });
      await this.platformAudit.record(tx, { ...who, action: 'disposable_domains.removed', ip: meta.ip, requestId: meta.requestId, metadata: { domain } });
      return { removed: 1 };
    });
  }
}
