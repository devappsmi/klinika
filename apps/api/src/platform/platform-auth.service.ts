import { BadRequestException, Inject, Injectable, UnauthorizedException, UnprocessableEntityException } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { PlatformAuditService } from '../audit/platform-audit.service.js';
import { SecretBox, randomToken, sha256Hex } from '../auth/crypto.js';
import { PasswordService, type PasswordPolicy } from '../auth/password.service.js';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../auth/totp.js';
import { getEnv, mfaEnabled } from '../config/env.js';
import { assertMfaOn } from '../auth/auth.service.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { platformAuthToken, platformUser, type PlatformUserRow } from '../db/schema.js';
import { auditActor, type PlatformActor } from './platform-access.js';
import { PlatformSessionService } from './platform-session.service.js';

/** Staff hold the keys to every tenant's sign-up and legal state: stricter than clinic policy. */
export const PLATFORM_PASSWORD_POLICY: PasswordPolicy = { minPasswordLength: 14, breachedPasswordCheck: true };
const LOCKOUT = { threshold: 5, windowMinutes: 15, durationMinutes: 15 };
const MFA_CHALLENGE_TTL_MS = 5 * 60_000;
const GENERIC = { code: 'INVALID_CREDENTIALS', message: 'Invalid e-mail or password' };

export interface Meta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export type PlatformLoginResult =
  | { kind: 'session'; token: string; expiresAt: Date; mustChangePassword: boolean; mfaEnrollmentRequired: boolean }
  | { kind: 'mfa_required'; mfaToken: string; expiresAt: Date };

type Staff = Extract<PlatformActor, { kind: 'staff' }>;

/**
 * Platform staff sign-in (System Admin, BRD §11: "TOTP MFA wajib untuk Clinic Admin dan
 * System Admin"). Mirrors the clinic flow: generic errors with a dummy verification,
 * lockout, forced change of the temporary password, then MFA enrolment before anything
 * else; once enrolled, every sign-in needs the authenticator code. No recovery codes for
 * staff on purpose — another platform admin resets a lost authenticator, and that is audited.
 */
@Injectable()
export class PlatformAuthService {
  private readonly box = new SecretBox(getEnv().APP_ENCRYPTION_KEY);

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(PlatformSessionService) private readonly sessions: PlatformSessionService,
    @Inject(PlatformAuditService) private readonly audit: PlatformAuditService,
  ) {}

  async login(input: { email: string; password: string }, meta: Meta): Promise<PlatformLoginResult> {
    const email = input.email.trim().toLowerCase();
    // Never throws inside: lockout counters and audit rows must commit.
    const outcome = await this.db.withPlatform(async (tx): Promise<PlatformLoginResult | { kind: 'failed' }> => {
      const [user] = await tx.select().from(platformUser).where(eq(platformUser.email, email)).limit(1);
      const now = new Date();
      if (!user) {
        await this.passwords.verifyDummy(input.password);
        await this.audit.record(tx, { action: 'platform.login.failed', actorType: 'anonymous', outcome: 'denied', ip: meta.ip, requestId: meta.requestId, metadata: { reason: 'unknown_user' } });
        return { kind: 'failed' };
      }
      const locked = user.lockedUntil !== null && user.lockedUntil > now;
      const ok = await this.passwords.verify(user.passwordHash, input.password);
      if (!ok || locked || user.status !== 'active') {
        const reason = locked ? 'locked' : user.status !== 'active' ? 'disabled' : 'bad_password';
        if (!locked && user.status === 'active') await this.registerFailure(tx, user, now);
        await this.audit.record(tx, { action: 'platform.login.failed', actorType: 'anonymous', actorLabel: user.email, actorPlatformUserId: user.id, outcome: 'denied', ip: meta.ip, requestId: meta.requestId, metadata: { reason } });
        return { kind: 'failed' };
      }
      const upgrade = this.passwords.needsRehash(user.passwordHash) ? { passwordHash: await this.passwords.hash(input.password) } : {};
      await tx.update(platformUser).set({ failedLoginCount: 0, failedLoginWindowStart: null, lockedUntil: null, lastLoginAt: now, ...upgrade }).where(eq(platformUser.id, user.id));

      // MFA=off: the password alone signs in (an enrolled authenticator is simply not asked for).
      const mfaOn = mfaEnabled();
      if (mfaOn && user.mfaEnabled) {
        const raw = randomToken(32);
        const expiresAt = new Date(now.getTime() + MFA_CHALLENGE_TTL_MS);
        await tx.insert(platformAuthToken).values({ userId: user.id, purpose: 'mfa_challenge', tokenHash: sha256Hex(raw), expiresAt });
        await this.audit.record(tx, { action: 'platform.login.mfa_challenge', actorType: 'platform', actorLabel: user.email, actorPlatformUserId: user.id, ip: meta.ip, requestId: meta.requestId });
        return { kind: 'mfa_required', mfaToken: raw, expiresAt };
      }
      // MFA on and not enrolled yet (new account): a setup-only session — the guard allows nothing else.
      const s = await this.sessions.create(tx, { userId: user.id, mfaVerified: false, ip: meta.ip, userAgent: meta.userAgent });
      await this.audit.record(tx, { action: 'platform.login.succeeded', actorType: 'platform', actorLabel: user.email, actorPlatformUserId: user.id, ip: meta.ip, requestId: meta.requestId, metadata: { mfa: false, setupOnly: mfaOn } });
      return { kind: 'session', token: s.token, expiresAt: s.expiresAt, mustChangePassword: user.mustChangePassword, mfaEnrollmentRequired: mfaOn };
    });
    if (outcome.kind === 'failed') throw new UnauthorizedException(GENERIC);
    return outcome;
  }

  async verifyMfa(input: { mfaToken: string; code: string }, meta: Meta): Promise<Extract<PlatformLoginResult, { kind: 'session' }>> {
    assertMfaOn();
    const tokenHash = sha256Hex(input.mfaToken);
    const outcome = await this.db.withPlatform(async (tx) => {
      const [tok] = await tx
        .select()
        .from(platformAuthToken)
        .where(and(eq(platformAuthToken.tokenHash, tokenHash), eq(platformAuthToken.purpose, 'mfa_challenge'), isNull(platformAuthToken.usedAt)))
        .for('update')
        .limit(1);
      if (!tok || tok.expiresAt <= new Date()) return { kind: 'expired' as const };
      await tx.update(platformAuthToken).set({ usedAt: new Date() }).where(eq(platformAuthToken.id, tok.id)); // single use, right or wrong
      const [user] = await tx.select().from(platformUser).where(eq(platformUser.id, tok.userId)).limit(1);
      if (!user || user.status !== 'active' || !user.mfaSecretEnc || !verifyTotp(this.box.open(user.mfaSecretEnc), input.code)) {
        await this.audit.record(tx, { action: 'platform.login.mfa_failed', actorType: 'anonymous', actorLabel: user?.email ?? null, actorPlatformUserId: user?.id ?? null, outcome: 'denied', ip: meta.ip, requestId: meta.requestId });
        return { kind: 'bad_code' as const };
      }
      const s = await this.sessions.create(tx, { userId: user.id, mfaVerified: true, ip: meta.ip, userAgent: meta.userAgent });
      await this.audit.record(tx, { action: 'platform.login.succeeded', actorType: 'platform', actorLabel: user.email, actorPlatformUserId: user.id, ip: meta.ip, requestId: meta.requestId, metadata: { mfa: true } });
      return { kind: 'session' as const, token: s.token, expiresAt: s.expiresAt, mustChangePassword: user.mustChangePassword, mfaEnrollmentRequired: false };
    });
    if (outcome.kind === 'expired') throw new UnauthorizedException({ code: 'MFA_TOKEN_INVALID', message: 'Sign-in step expired; start again' });
    if (outcome.kind === 'bad_code') throw new UnauthorizedException({ code: 'MFA_CODE_INVALID', message: 'Invalid code; start again' });
    return outcome;
  }

  async logout(actor: Staff): Promise<void> {
    await this.db.withPlatform(async (tx) => {
      await this.sessions.revoke(tx, actor.sessionId, 'logout');
      await this.audit.record(tx, { ...auditActor(actor), action: 'platform.logout' });
    });
  }

  async changePassword(actor: Staff, input: { currentPassword: string; newPassword: string }): Promise<void> {
    const problems = await this.passwords.validate(input.newPassword, PLATFORM_PASSWORD_POLICY, { email: actor.email });
    if (problems.length) throw new UnprocessableEntityException({ code: 'PASSWORD_POLICY', message: 'Password does not meet the policy', problems });
    const user = await this.load(actor.staffId);
    if (!(await this.passwords.verify(user.passwordHash, input.currentPassword))) throw new BadRequestException({ code: 'CURRENT_PASSWORD_WRONG', message: 'Current password is incorrect' });
    if (await this.passwords.verify(user.passwordHash, input.newPassword)) throw new BadRequestException({ code: 'PASSWORD_UNCHANGED', message: 'Choose a different password' });
    const hash = await this.passwords.hash(input.newPassword);
    await this.db.withPlatform(async (tx) => {
      await tx.update(platformUser).set({ passwordHash: hash, mustChangePassword: false, passwordChangedAt: new Date() }).where(eq(platformUser.id, actor.staffId));
      await this.sessions.revokeAllForUser(tx, actor.staffId, 'password_changed', actor.sessionId);
      await this.audit.record(tx, { ...auditActor(actor), action: 'platform.password.changed', subjectType: 'platform_user', subjectId: actor.staffId });
    });
  }

  async startEnrollment(actor: Staff): Promise<{ secret: string; otpauthUri: string }> {
    assertMfaOn();
    if (actor.mfaEnrolled) throw new BadRequestException({ code: 'MFA_ALREADY_ENABLED', message: 'Ask another platform admin to reset it first' });
    const secret = generateTotpSecret();
    await this.db.withPlatform((tx) => tx.update(platformUser).set({ mfaPendingSecretEnc: this.box.seal(secret) }).where(eq(platformUser.id, actor.staffId)));
    return { secret, otpauthUri: otpauthUri(secret, actor.email, 'UCMS Platform') };
  }

  async confirmEnrollment(actor: Staff, input: { code: string }): Promise<void> {
    const user = await this.load(actor.staffId);
    if (!user.mfaPendingSecretEnc) throw new BadRequestException({ code: 'MFA_NOT_PENDING', message: 'Start enrolment first' });
    if (!verifyTotp(this.box.open(user.mfaPendingSecretEnc), input.code)) throw new BadRequestException({ code: 'MFA_CODE_INVALID', message: 'Invalid code' });
    await this.db.withPlatform(async (tx) => {
      await tx.update(platformUser).set({ mfaEnabled: true, mfaSecretEnc: user.mfaPendingSecretEnc, mfaPendingSecretEnc: null, mfaEnrolledAt: new Date() }).where(eq(platformUser.id, actor.staffId));
      // The person just proved possession of the authenticator on THIS session; others end.
      await this.sessions.markMfaVerified(tx, actor.sessionId);
      await this.sessions.revokeAllForUser(tx, actor.staffId, 'mfa_enrolled', actor.sessionId);
      await this.audit.record(tx, { ...auditActor(actor), action: 'platform.mfa.enabled', subjectType: 'platform_user', subjectId: actor.staffId });
    });
  }

  private async load(id: string): Promise<PlatformUserRow> {
    const [u] = await this.db.withPlatform((tx) => tx.select().from(platformUser).where(eq(platformUser.id, id)).limit(1));
    if (!u) throw new UnauthorizedException({ code: 'PLATFORM_AUTH_REQUIRED', message: 'Platform credentials required' });
    return u;
  }

  private async registerFailure(tx: Tx, user: PlatformUserRow, now: Date): Promise<void> {
    const windowStart = user.failedLoginWindowStart && now.getTime() - user.failedLoginWindowStart.getTime() < LOCKOUT.windowMinutes * 60_000 ? user.failedLoginWindowStart : now;
    const count = windowStart === user.failedLoginWindowStart ? user.failedLoginCount + 1 : 1;
    const lockedUntil = count >= LOCKOUT.threshold ? new Date(now.getTime() + LOCKOUT.durationMinutes * 60_000) : null;
    await tx.update(platformUser).set({ failedLoginCount: lockedUntil ? 0 : count, failedLoginWindowStart: lockedUntil ? null : windowStart, lockedUntil }).where(eq(platformUser.id, user.id));
  }
}
