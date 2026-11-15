import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { getEnv, mfaEnabled, singleTenant } from '../config/env.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { appUser, authToken, mfaRecoveryCode, organizationSecurityPolicy, role, userRole, type AppUser } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { SecretBox, randomToken, sha256Hex } from './crypto.js';
import { MailerService } from './mailer.service.js';
import { PasswordService } from './password.service.js';
import { SessionService } from './session.service.js';
import { generateTotpSecret, otpauthUri, verifyTotp } from './totp.js';

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

export type LoginResult =
  | { kind: 'session'; token: string; expiresAt: Date; mustChangePassword: boolean; mfaEnrollmentRequired: boolean }
  | { kind: 'mfa_required'; mfaToken: string; expiresAt: Date };

const GENERIC_LOGIN_ERROR = { code: 'INVALID_CREDENTIALS', message: 'Invalid organization, e-mail or password' };
const MFA_CHALLENGE_TTL_MS = 5 * 60_000;

/**
 * Authentication flows (tickets hny, hnz). Every branch of login takes the same path
 * length — unknown organization, unknown user, wrong password and locked account all
 * end in the same generic error after a real argon2 verification.
 */
@Injectable()
export class AuthService {
  private readonly log = new Logger('auth');
  private readonly box: SecretBox;

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {
    this.box = new SecretBox(getEnv().APP_ENCRYPTION_KEY);
  }

  // ---------------------------------------------------------------------------
  // Login
  // ---------------------------------------------------------------------------

  /**
   * The clinic a sign-in or a password reset is for. Multi-clinic: the Clinic ID. Single-clinic
   * (TENANCY=single): the server's only clinic, whatever Clinic ID came with the request. If several
   * clinics exist anyway (a server switched from multi), the Clinic ID decides, so nobody is locked out.
   */
  private async resolveClinic(slug: string | undefined): Promise<{ organizationId: string; status: string } | undefined> {
    if (singleTenant()) {
      const only = await this.db.resolveOnlyOrganization();
      if (only) return only;
    }
    return slug ? this.db.resolveOrganizationSlug(slug) : undefined;
  }

  async login(input: { organizationSlug?: string; email: string; password: string }, meta: RequestMeta): Promise<LoginResult> {
    const email = input.email.trim().toLowerCase();
    const org = await this.resolveClinic(input.organizationSlug);
    if (!org || org.status === 'closed' || org.status === 'suspended') {
      await this.passwords.verifyDummy(input.password);
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }
    const tenantId = org.organizationId;

    // The transaction never throws: failure bookkeeping (lockout counters, audit rows) must
    // COMMIT. The generic error is raised afterwards, outside the transaction.
    const outcome = await this.db.withTenantId(tenantId, async (tx): Promise<LoginResult | { kind: 'failed' }> => {
      // Locked: an administrator's password reset waits for a sign-in in flight (and then ends the session it made),
      // and a sign-in that starts after the reset reads the new hash. No session survives on the old password.
      const [user] = await tx.select().from(appUser).where(eq(appUser.email, email)).limit(1).for('update');
      const [policy] = await tx.select().from(organizationSecurityPolicy).limit(1);
      const now = new Date();

      if (!user) {
        await this.passwords.verifyDummy(input.password);
        await this.audit.record(tx, { action: 'auth.login.failed', category: 'auth', outcome: 'denied', actorUserId: null, metadata: { reason: 'unknown_user' } });
        return { kind: 'failed' };
      }

      const locked = user.lockedUntil !== null && user.lockedUntil > now;
      const ok = await this.passwords.verify(user.passwordHash, input.password);

      if (!ok || locked || user.status !== 'active') {
        const reason = locked ? 'locked' : user.status !== 'active' ? 'disabled' : 'bad_password';
        if (!locked && user.status === 'active') await this.registerFailure(tx, user, policy, now);
        await this.audit.record(tx, { action: 'auth.login.failed', category: 'auth', outcome: 'denied', actorUserId: user.id, resourceType: 'user', resourceId: user.id, metadata: { reason } });
        return { kind: 'failed' };
      }

      // Success: clear counters, opportunistically upgrade the hash (hny AC-1). With MFA on, the
      // password alone is not a successful login: counters clear only once the code is right,
      // so failed MFA codes accumulate toward the lockout (completeMfaLogin).
      // MFA=off: an enrolled user signs in with the password alone; nobody is made to enrol.
      const mfaOn = mfaEnabled();
      const upgrade = this.passwords.needsRehash(user.passwordHash) ? { passwordHash: await this.passwords.hash(input.password) } : {};
      const clear = mfaOn && user.mfaEnabled ? {} : { failedLoginCount: 0, failedLoginWindowStart: null, lockedUntil: null };
      await tx
        .update(appUser)
        .set({ ...clear, lastLoginAt: now, ...upgrade })
        .where(eq(appUser.id, user.id));

      const mfaRequiredByRole = mfaOn && (await this.mfaRequiredFor(tx, user.id));

      if (mfaOn && user.mfaEnabled) {
        const mfaToken = await this.issueToken(tx, user.id, 'mfa_challenge', MFA_CHALLENGE_TTL_MS);
        await this.audit.record(tx, { action: 'auth.login.mfa_challenge', category: 'auth', actorUserId: user.id, resourceType: 'user', resourceId: user.id });
        return { kind: 'mfa_required', mfaToken: mfaToken.raw, expiresAt: mfaToken.expiresAt };
      }

      const s = await this.sessions.create(tx, { userId: user.id, ip: meta.ip, userAgent: meta.userAgent, mfaVerified: false });
      await this.audit.record(tx, { action: 'auth.login.succeeded', category: 'auth', actorUserId: user.id, resourceType: 'session', resourceId: s.sessionId, metadata: { mfa: false } });
      return { kind: 'session', token: s.token, expiresAt: s.expiresAt, mustChangePassword: user.mustChangePassword, mfaEnrollmentRequired: mfaRequiredByRole && !user.mfaEnabled };
    });

    if (outcome.kind === 'failed') throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    return outcome;
  }

  async completeMfaLogin(input: { mfaToken: string; code?: string; recoveryCode?: string }, meta: RequestMeta): Promise<Extract<LoginResult, { kind: 'session' }>> {
    assertMfaOn();
    const found = await this.consumeToken(input.mfaToken, 'mfa_challenge');
    if (!found) throw new UnauthorizedException({ code: 'MFA_TOKEN_INVALID', message: 'MFA challenge expired or invalid' });

    // Like login, the transaction never throws on a wrong code: the failure counter and the
    // audit row must COMMIT. The error is raised afterwards, outside the transaction.
    const outcome = await this.db.withTenantId(found.organizationId, async (tx): Promise<Extract<LoginResult, { kind: 'session' }> | { kind: 'invalid' } | { kind: 'failed' }> => {
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, found.userId)).limit(1);
      if (!user || user.status !== 'active' || !user.mfaEnabled || !user.mfaSecretEnc) return { kind: 'invalid' };
      const now = new Date();
      const method = input.recoveryCode ? 'recovery' : 'totp';
      if (user.lockedUntil !== null && user.lockedUntil > now) {
        await this.audit.record(tx, { action: 'auth.mfa.failed', category: 'auth', outcome: 'denied', actorUserId: user.id, resourceType: 'user', resourceId: user.id, metadata: { method, reason: 'locked' } });
        return { kind: 'failed' };
      }
      const passed = input.code ? verifyTotp(this.box.open(user.mfaSecretEnc), input.code) : input.recoveryCode ? await this.useRecoveryCode(tx, user.id, input.recoveryCode) : false;
      if (!passed) {
        // A wrong code counts toward the account lockout, exactly like a wrong password.
        const [policy] = await tx.select().from(organizationSecurityPolicy).limit(1);
        await this.registerFailure(tx, user, policy, now);
        await this.audit.record(tx, { action: 'auth.mfa.failed', category: 'auth', outcome: 'denied', actorUserId: user.id, resourceType: 'user', resourceId: user.id, metadata: { method } });
        // Re-issue nothing: the challenge token is consumed; the client restarts from login.
        return { kind: 'failed' };
      }
      await tx.update(appUser).set({ failedLoginCount: 0, failedLoginWindowStart: null, lockedUntil: null }).where(eq(appUser.id, user.id));
      const s = await this.sessions.create(tx, { userId: user.id, ip: meta.ip, userAgent: meta.userAgent, mfaVerified: true });
      await this.audit.record(tx, {
        action: input.recoveryCode ? 'auth.mfa.recovery_used' : 'auth.login.succeeded',
        category: 'auth',
        actorUserId: user.id,
        resourceType: 'session',
        resourceId: s.sessionId,
        metadata: { mfa: true, method: input.recoveryCode ? 'recovery' : 'totp' },
      });
      return { kind: 'session', token: s.token, expiresAt: s.expiresAt, mustChangePassword: user.mustChangePassword, mfaEnrollmentRequired: false };
    });

    if (outcome.kind === 'invalid') throw new UnauthorizedException({ code: 'MFA_TOKEN_INVALID', message: 'MFA challenge expired or invalid' });
    if (outcome.kind === 'failed') throw new UnauthorizedException({ code: 'MFA_CODE_INVALID', message: 'Invalid code' });
    return outcome;
  }

  async logout(): Promise<void> {
    const p = this.ctx.requirePrincipal();
    await this.db.withTenant(async (tx) => {
      await this.sessions.revoke(tx, p.sessionId, p.userId, 'logout');
      await this.audit.record(tx, { action: 'auth.logout', category: 'auth', resourceType: 'session', resourceId: p.sessionId });
    });
  }

  // ---------------------------------------------------------------------------
  // Passwords
  // ---------------------------------------------------------------------------

  /** Always resolves; the response never reveals whether the account exists (hny AC-4). */
  async forgotPassword(input: { organizationSlug?: string; email: string }): Promise<void> {
    const email = input.email.trim().toLowerCase();
    const org = await this.resolveClinic(input.organizationSlug);
    if (!org) return;
    await this.db.withTenantId(org.organizationId, async (tx) => {
      const [user] = await tx.select().from(appUser).where(and(eq(appUser.email, email), eq(appUser.status, 'active'))).limit(1);
      if (!user) return;
      const [policy] = await tx.select().from(organizationSecurityPolicy).limit(1);
      const ttl = (policy?.passwordResetTtlMinutes ?? 30) * 60_000;
      // Invalidate earlier reset tokens: one live link at a time.
      await tx.update(authToken).set({ usedAt: new Date() }).where(and(eq(authToken.userId, user.id), eq(authToken.purpose, 'password_reset'), isNull(authToken.usedAt)));
      const t = await this.issueToken(tx, user.id, 'password_reset', ttl);
      const link = `${getEnv().WEB_ORIGIN}/auth/reset-password?token=${encodeURIComponent(t.raw)}`;
      await this.mailer.queue(tx, { to: user.email, template: 'password_reset', data: { displayName: user.displayName, link, expiresAt: t.expiresAt.toISOString() } });
      await this.audit.record(tx, { action: 'auth.password.reset_requested', category: 'auth', actorUserId: user.id, resourceType: 'user', resourceId: user.id });
    });
  }

  async resetPassword(input: { token: string; newPassword: string }): Promise<void> {
    const found = await this.consumeToken(input.token, 'password_reset');
    if (!found) throw new BadRequestException({ code: 'RESET_TOKEN_INVALID', message: 'Reset link expired or invalid' });
    await this.db.withTenantId(found.organizationId, async (tx) => {
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, found.userId)).limit(1);
      if (!user) throw new BadRequestException({ code: 'RESET_TOKEN_INVALID', message: 'Reset link expired or invalid' });
      await this.assertPasswordAcceptable(tx, input.newPassword, user.email);
      await tx
        .update(appUser)
        .set({ passwordHash: await this.passwords.hash(input.newPassword), passwordChangedAt: new Date(), mustChangePassword: false, failedLoginCount: 0, lockedUntil: null })
        .where(eq(appUser.id, user.id));
      const n = await this.sessions.revokeAllForUser(tx, user.id, null, 'password_reset');
      await this.mailer.queue(tx, { to: user.email, template: 'password_changed', data: { displayName: user.displayName } });
      await this.audit.record(tx, { action: 'auth.password.reset', category: 'auth', actorUserId: user.id, resourceType: 'user', resourceId: user.id, metadata: { sessionsRevoked: n } });
    });
  }

  async changePassword(input: { currentPassword: string; newPassword: string }): Promise<void> {
    const p = this.ctx.requirePrincipal();
    await this.db.withTenant(async (tx) => {
      // Locked, so an administrator's reset cannot be overwritten halfway: after it the old password no longer verifies.
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, p.userId)).limit(1).for('update');
      if (!user || !(await this.passwords.verify(user.passwordHash, input.currentPassword))) {
        await this.audit.recordDetached({ action: 'auth.password.change_failed', category: 'auth', outcome: 'denied', resourceType: 'user', resourceId: p.userId });
        throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Current password is incorrect' });
      }
      if (input.currentPassword === input.newPassword) throw new BadRequestException({ code: 'PASSWORD_UNCHANGED', message: 'Choose a different password' });
      await this.assertPasswordAcceptable(tx, input.newPassword, user.email);
      await tx
        .update(appUser)
        .set({ passwordHash: await this.passwords.hash(input.newPassword), passwordChangedAt: new Date(), mustChangePassword: false })
        .where(eq(appUser.id, user.id));
      const n = await this.sessions.revokeAllForUser(tx, user.id, user.id, 'password_changed', p.sessionId);
      await this.audit.record(tx, { action: 'auth.password.changed', category: 'auth', resourceType: 'user', resourceId: user.id, metadata: { otherSessionsRevoked: n } });
    });
  }

  // ---------------------------------------------------------------------------
  // MFA enrolment (own account)
  // ---------------------------------------------------------------------------

  async startMfaEnrollment(): Promise<{ secret: string; otpauthUri: string }> {
    assertMfaOn();
    const p = this.ctx.requirePrincipal();
    const secret = generateTotpSecret();
    await this.db.withTenant(async (tx) => {
      await tx.update(appUser).set({ mfaPendingSecretEnc: this.box.seal(secret) }).where(eq(appUser.id, p.userId));
      await this.audit.record(tx, { action: 'auth.mfa.enrollment_started', category: 'auth', resourceType: 'user', resourceId: p.userId });
    });
    return { secret, otpauthUri: otpauthUri(secret, p.email) };
  }

  /** Confirms with a live code; returns recovery codes exactly once (hnz AC-3). */
  async confirmMfaEnrollment(input: { code: string }): Promise<{ recoveryCodes: string[] }> {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, p.userId)).limit(1);
      if (!user?.mfaPendingSecretEnc) throw new BadRequestException({ code: 'MFA_NOT_PENDING', message: 'Start enrolment first' });
      const secret = this.box.open(user.mfaPendingSecretEnc);
      if (!verifyTotp(secret, input.code)) {
        await this.audit.recordDetached({ action: 'auth.mfa.enrollment_failed', category: 'auth', outcome: 'denied', resourceType: 'user', resourceId: p.userId });
        throw new BadRequestException({ code: 'MFA_CODE_INVALID', message: 'Invalid code' });
      }
      await tx
        .update(appUser)
        .set({ mfaEnabled: true, mfaSecretEnc: user.mfaPendingSecretEnc, mfaPendingSecretEnc: null, mfaEnrolledAt: new Date() })
        .where(eq(appUser.id, p.userId));
      const codes = await this.issueRecoveryCodes(tx, p.userId);
      // Other sessions were established without MFA; end them.
      await this.sessions.revokeAllForUser(tx, p.userId, p.userId, 'mfa_enrolled', p.sessionId);
      await this.audit.record(tx, { action: 'auth.mfa.enabled', category: 'auth', resourceType: 'user', resourceId: p.userId });
      return { recoveryCodes: codes };
    });
  }

  /** Requires password + current code; refused when a role mandates MFA (hnz AC-2). */
  async disableMfa(input: { password: string; code: string }): Promise<void> {
    const p = this.ctx.requirePrincipal();
    await this.db.withTenant(async (tx) => {
      if (await this.mfaRequiredFor(tx, p.userId)) throw new ForbiddenException({ code: 'MFA_REQUIRED_BY_ROLE', message: 'Your role requires MFA' });
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, p.userId)).limit(1);
      if (!user?.mfaEnabled || !user.mfaSecretEnc) throw new BadRequestException({ code: 'MFA_NOT_ENABLED' });
      const ok = (await this.passwords.verify(user.passwordHash, input.password)) && verifyTotp(this.box.open(user.mfaSecretEnc), input.code);
      if (!ok) {
        await this.audit.recordDetached({ action: 'auth.mfa.disable_failed', category: 'auth', outcome: 'denied', resourceType: 'user', resourceId: p.userId });
        throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS' });
      }
      await tx.update(appUser).set({ mfaEnabled: false, mfaSecretEnc: null, mfaEnrolledAt: null }).where(eq(appUser.id, p.userId));
      await tx.delete(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, p.userId));
      await this.audit.record(tx, { action: 'auth.mfa.disabled', category: 'auth', resourceType: 'user', resourceId: p.userId });
    });
  }

  async regenerateRecoveryCodes(input: { code: string }): Promise<{ recoveryCodes: string[] }> {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, p.userId)).limit(1);
      if (!user?.mfaEnabled || !user.mfaSecretEnc) throw new BadRequestException({ code: 'MFA_NOT_ENABLED' });
      if (!verifyTotp(this.box.open(user.mfaSecretEnc), input.code)) throw new UnauthorizedException({ code: 'MFA_CODE_INVALID' });
      const codes = await this.issueRecoveryCodes(tx, p.userId);
      await this.audit.record(tx, { action: 'auth.mfa.recovery_regenerated', category: 'auth', resourceType: 'user', resourceId: p.userId });
      return { recoveryCodes: codes };
    });
  }

  /** Does any of the user's roles mandate MFA? */
  async mfaRequiredFor(tx: Tx, userId: string): Promise<boolean> {
    const rows = await tx
      .select({ r: role.mfaRequired })
      .from(userRole)
      .innerJoin(role, eq(role.id, userRole.roleId))
      .where(and(eq(userRole.userId, userId), eq(role.mfaRequired, true)))
      .limit(1);
    return rows.length > 0;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  async assertPasswordAcceptable(tx: Tx, plain: string, email: string): Promise<void> {
    const [policy] = await tx.select().from(organizationSecurityPolicy).limit(1);
    const problems = await this.passwords.validate(plain, policy ?? { minPasswordLength: 12, breachedPasswordCheck: true }, { email });
    if (problems.length) throw new BadRequestException({ code: 'PASSWORD_POLICY', message: 'Password does not meet the policy', problems, minLength: policy?.minPasswordLength ?? 12 });
  }

  private async registerFailure(tx: Tx, user: AppUser, policy: typeof organizationSecurityPolicy.$inferSelect | undefined, now: Date): Promise<void> {
    const threshold = policy?.lockoutThreshold ?? 5;
    const windowMs = (policy?.lockoutWindowMinutes ?? 15) * 60_000;
    const lockMs = (policy?.lockoutDurationMinutes ?? 15) * 60_000;
    const inWindow = user.failedLoginWindowStart && now.getTime() - user.failedLoginWindowStart.getTime() < windowMs;
    const count = (inWindow ? user.failedLoginCount : 0) + 1;
    const lock = count >= threshold;
    await tx
      .update(appUser)
      .set({
        failedLoginCount: count,
        failedLoginWindowStart: inWindow ? user.failedLoginWindowStart : now,
        lockedUntil: lock ? new Date(now.getTime() + lockMs) : user.lockedUntil,
      })
      .where(eq(appUser.id, user.id));
    if (lock) {
      await this.audit.record(tx, { action: 'auth.account.locked', category: 'auth', outcome: 'denied', actorUserId: user.id, resourceType: 'user', resourceId: user.id, metadata: { failures: count, lockMinutes: lockMs / 60_000 } });
      this.log.warn({ event: 'auth.account_locked', userId: user.id }, 'Account locked after repeated failures');
    }
  }

  private async issueToken(tx: Tx, userId: string, purpose: 'password_reset' | 'mfa_challenge' | 'email_verify', ttlMs: number): Promise<{ raw: string; expiresAt: Date }> {
    const raw = randomToken(32);
    const expiresAt = new Date(Date.now() + ttlMs);
    await tx.insert(authToken).values({ organizationId: sql`app.current_tenant_id()`, userId, purpose, tokenHash: sha256Hex(raw), expiresAt });
    return { raw, expiresAt };
  }

  /** Marks the token used and returns its owner — atomically, so a token cannot be replayed. */
  private async consumeToken(raw: string, purpose: 'password_reset' | 'mfa_challenge' | 'email_verify'): Promise<{ organizationId: string; userId: string } | undefined> {
    if (!raw || raw.length > 200) return undefined;
    const hash = sha256Hex(raw);
    return this.db.withLookupHash(hash, async (tx) => {
      const [row] = await tx.select().from(authToken).where(eq(authToken.tokenHash, hash)).limit(1);
      if (!row || row.purpose !== purpose || row.usedAt || row.expiresAt <= new Date()) return undefined;
      // The lookup policy admits the row for SELECT; the UPDATE's WITH CHECK needs tenant
      // context, so the consume happens in a tenant-bound transaction right after.
      return { organizationId: row.organizationId, userId: row.userId, id: row.id };
    }).then(async (found) => {
      if (!found) return undefined;
      return this.db.withTenantId(found.organizationId, async (tx) => {
        const rows = await tx
          .update(authToken)
          .set({ usedAt: new Date() })
          .where(and(eq(authToken.id, found.id), isNull(authToken.usedAt)))
          .returning({ id: authToken.id });
        return rows.length ? { organizationId: found.organizationId, userId: found.userId } : undefined;
      });
    });
  }

  private async issueRecoveryCodes(tx: Tx, userId: string): Promise<string[]> {
    await tx.delete(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, userId));
    const codes = Array.from({ length: 8 }, () => formatRecoveryCode(randomToken(6)));
    await tx.insert(mfaRecoveryCode).values(codes.map((c) => ({ organizationId: sql`app.current_tenant_id()`, userId, codeHash: sha256Hex(normalizeRecoveryCode(c)) })));
    return codes;
  }

  private async useRecoveryCode(tx: Tx, userId: string, code: string): Promise<boolean> {
    const hash = sha256Hex(normalizeRecoveryCode(code));
    const rows = await tx
      .update(mfaRecoveryCode)
      .set({ usedAt: new Date() })
      .where(and(eq(mfaRecoveryCode.userId, userId), eq(mfaRecoveryCode.codeHash, hash), isNull(mfaRecoveryCode.usedAt)))
      .returning({ id: mfaRecoveryCode.id });
    return rows.length === 1;
  }
}

/** MFA=off: enrolment and the code step are not offered (404, like any feature that is off). */
export function assertMfaOn(): void {
  if (!mfaEnabled()) throw new NotFoundException({ code: 'FEATURE_OFF', message: 'Two-factor sign-in is not offered on this server' });
}

function normalizeRecoveryCode(c: string): string {
  return c.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/** 10 base32-ish chars grouped as xxxxx-xxxxx for humans to type. */
function formatRecoveryCode(raw: string): string {
  const s = raw.replace(/[^a-z0-9]/gi, '').toLowerCase().padEnd(10, 'x').slice(0, 10);
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
