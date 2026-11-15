import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { randomToken } from '../auth/crypto.js';
import { MailerService } from '../auth/mailer.service.js';
import { RateLimiter } from '../auth/rate-limiter.js';
import { PasswordService } from '../auth/password.service.js';
import { SessionService } from '../auth/session.service.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { appUser, authToken, breakGlassSession, mfaRecoveryCode, organization, role, rolePermission, site, userRole } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { PRIVILEGED_PERMISSIONS, type Permission } from './permissions.js';

/** A role granted for the whole organization (siteId null) or restricted to one site (hp7 AC-4). */
export interface RoleAssignment {
  roleId: string;
  siteId: string | null;
}

/** A one-time password an administrator hands over: 21 URL-safe characters from the CSPRNG (about 120 bits). */
const newTemporaryPassword = () => `${randomToken(9)}-${randomToken(6)}`;

function normalizeAssignments(input: { roleIds?: string[]; assignments?: RoleAssignment[] }): RoleAssignment[] {
  const list = input.assignments ?? (input.roleIds ?? []).map((roleId) => ({ roleId, siteId: null }));
  const seen = new Set<string>();
  return list.filter((a) => {
    const k = `${a.roleId}:${a.siteId ?? ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface UserView {
  id: string;
  email: string;
  displayName: string;
  status: 'active' | 'disabled';
  mustChangePassword: boolean;
  mfaEnabled: boolean;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  roles: { id: string; key: string; name: string; siteId: string | null }[];
}

/**
 * User administration (FR-ADM-003). Anti-escalation rules (ticket hp0 AC-6):
 *   - nobody edits their own roles or status through this API;
 *   - a role carrying an ADMINISTRATIVE permission (PRIVILEGED_PERMISSIONS) can only be granted
 *     by someone who holds that permission; operational/clinical permissions are the admin's to assign.
 */
@Injectable()
export class UsersService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  async list(): Promise<UserView[]> {
    return this.db.withTenant(async (tx) => {
      const users = await tx.select().from(appUser).orderBy(appUser.displayName);
      // Sequential on purpose: one transaction = one connection; pg@9 forbids overlapping queries on it.
      const out = [];
      for (const u of users) out.push(await this.view(tx, u));
      return out;
    });
  }

  async get(id: string): Promise<UserView> {
    return this.db.withTenant(async (tx) => this.view(tx, await this.mustFind(tx, id)));
  }

  async create(input: { email: string; displayName: string; roleIds?: string[]; assignments?: RoleAssignment[] }): Promise<{ user: UserView; temporaryPassword: string }> {
    const actor = this.ctx.requirePrincipal();
    const assignments = normalizeAssignments(input);
    return this.db.withTenant(async (tx) => {
      await this.assertCanGrant(tx, assignments.map((a) => a.roleId));
      await this.assertSites(tx, assignments);
      const dup = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.email, input.email)).limit(1);
      if (dup.length) throw new ConflictException({ code: 'EMAIL_EXISTS', message: 'A user with this e-mail already exists' });

      const temporaryPassword = newTemporaryPassword();
      const [created] = await tx
        .insert(appUser)
        .values({
          organizationId: sql`app.current_tenant_id()`,
          email: input.email,
          displayName: input.displayName,
          passwordHash: await this.passwords.hash(temporaryPassword),
          mustChangePassword: true,
        })
        .returning();
      if (assignments.length) {
        await tx.insert(userRole).values(assignments.map((a) => ({ organizationId: sql`app.current_tenant_id()`, userId: created!.id, roleId: a.roleId, siteId: a.siteId, grantedBy: actor.userId })));
      }
      await this.mailer.queue(tx, { to: created!.email, template: 'account_invited', data: { displayName: created!.displayName, invitedBy: actor.displayName } });
      const view = await this.view(tx, created!);
      await this.audit.record(tx, { action: 'user.created', category: 'change', resourceType: 'user', resourceId: created!.id, newValue: view });
      return { user: view, temporaryPassword };
    });
  }

  async update(id: string, input: { displayName?: string; status?: 'active' | 'disabled'; roleIds?: string[]; assignments?: RoleAssignment[] }): Promise<UserView> {
    const actor = this.ctx.requirePrincipal();
    const rolesGiven = input.roleIds !== undefined || input.assignments !== undefined;
    if (id === actor.userId && (input.status !== undefined || rolesGiven)) {
      throw new ForbiddenException({ code: 'SELF_MODIFICATION', message: 'You cannot change your own roles or status' });
    }
    const assignments = rolesGiven ? normalizeAssignments(input) : undefined;
    return this.db.withTenant(async (tx) => {
      const before = await this.view(tx, await this.mustFind(tx, id));
      if (assignments) {
        const roleIds = assignments.map((a) => a.roleId);
        await this.assertCanGrant(tx, roleIds);
        await this.assertSites(tx, assignments);
        await this.assertNotLastAdmin(tx, id, roleIds);
        await tx.delete(userRole).where(eq(userRole.userId, id));
        if (assignments.length) {
          await tx.insert(userRole).values(assignments.map((a) => ({ organizationId: sql`app.current_tenant_id()`, userId: id, roleId: a.roleId, siteId: a.siteId, grantedBy: actor.userId })));
        }
      }
      if (input.displayName !== undefined || input.status !== undefined) {
        await tx.update(appUser).set({ displayName: input.displayName, status: input.status }).where(eq(appUser.id, id));
      }
      if (input.status === 'disabled') await this.sessions.revokeAllForUser(tx, id, actor.userId, 'user_disabled');
      if (assignments) await this.sessions.revokeAllForUser(tx, id, actor.userId, 'roles_changed'); // permissions are cached in the session
      const after = await this.view(tx, await this.mustFind(tx, id));
      await this.audit.record(tx, { action: 'user.updated', category: 'change', resourceType: 'user', resourceId: id, oldValue: before, newValue: after });
      return after;
    });
  }

  /** Admin MFA reset (hnz AC-4): user must re-enrol on next login; all sessions end; audited. */
  async resetMfa(id: string): Promise<void> {
    const actor = this.ctx.requirePrincipal();
    if (id === actor.userId) throw new ForbiddenException({ code: 'SELF_MODIFICATION', message: 'Use the MFA settings for your own account' });
    await this.db.withTenant(async (tx) => {
      const u = await this.mustFind(tx, id);
      await tx.update(appUser).set({ mfaEnabled: false, mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaEnrolledAt: null }).where(eq(appUser.id, id));
      await tx.delete(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, id));
      const n = await this.sessions.revokeAllForUser(tx, id, actor.userId, 'mfa_reset_by_admin');
      await this.mailer.queue(tx, { to: u.email, template: 'mfa_reset', data: { displayName: u.displayName, by: actor.displayName } });
      await this.audit.record(tx, { action: 'auth.mfa.reset_by_admin', category: 'auth', resourceType: 'user', resourceId: id, metadata: { sessionsRevoked: n } });
    });
  }

  /**
   * Admin password reset: a new temporary password, shown once to the administrator, who hands it to the user.
   *   - never for yourself (your own password: /v1/auth/password/change) and never for a disabled account;
   *   - anti-escalation, like granting a role, and scope-aware: for every ADMINISTRATIVE permission the target holds
   *     (in a role for the whole clinic or for one site) the actor must hold it for at least that scope, or a delegated
   *     user manager could take over an administrator's account (or a branch manager a head-office one);
   *   - the target row is locked, so two resets, or a reset and the user's own sign-in or password change, never interleave;
   *   - the user must choose their own password at the next sign-in, every session and any open emergency access ends,
   *     a lock is lifted (also the per-account sign-in counter), and an open "forgot password" link or pending
   *     two-factor challenge dies with it;
   *   - the user is told by e-mail that it happened (never the password); audited with the target's roles (never the password).
   * Known and accepted: whoever knows the temporary password can sign in as the user (and then pick their own
   * password) — administrators do not hold clinical permissions by design, so this is a decision for the PO, see status log §0v.
   */
  async resetPassword(id: string): Promise<{ temporaryPassword: string; user: UserView }> {
    const actor = this.ctx.requirePrincipal();
    if (id === actor.userId) throw new ForbiddenException({ code: 'SELF_MODIFICATION', message: 'Use your account page to change your own password' });
    return this.db.withTenant(async (tx) => {
      const [target] = await tx.select().from(appUser).where(eq(appUser.id, id)).limit(1).for('update');
      if (!target) throw new NotFoundException({ code: 'USER_NOT_FOUND' });
      if (target.status !== 'active') throw new ConflictException({ code: 'USER_DISABLED', message: 'Enable the account before resetting its password' });
      const missing = await this.uncoveredPrivileges(tx, actor.userId, id);
      if (missing.length) {
        // Detached: the exception below rolls this transaction back, the audit row must survive.
        await this.audit.recordDetached({ action: 'authz.escalation_blocked', category: 'authz', outcome: 'denied', resourceType: 'user', resourceId: id, metadata: { missing, reason: 'password_reset' } });
        throw new ForbiddenException({ code: 'ESCALATION_BLOCKED', message: 'You cannot reset the password of a user who holds administrative permissions you do not hold', missing });
      }
      const temporaryPassword = newTemporaryPassword();
      await tx
        .update(appUser)
        .set({ passwordHash: await this.passwords.hash(temporaryPassword), passwordChangedAt: new Date(), mustChangePassword: true, lockedUntil: null, failedLoginCount: 0, failedLoginWindowStart: null })
        .where(eq(appUser.id, id));
      // One live way in only: a reset link or a two-factor challenge issued before the reset must not outlive it.
      await tx.update(authToken).set({ usedAt: new Date() }).where(and(eq(authToken.userId, id), inArray(authToken.purpose, ['password_reset', 'mfa_challenge']), isNull(authToken.usedAt)));
      const sessionsRevoked = await this.sessions.revokeAllForUser(tx, id, actor.userId, 'password_reset_by_admin');
      // An open emergency-access window is attached to the next principal of that user: it ends too.
      const emergencyEnded = await tx
        .update(breakGlassSession)
        .set({ endedAt: new Date(), endedBy: actor.userId })
        .where(and(eq(breakGlassSession.userId, id), isNull(breakGlassSession.endedAt)))
        .returning({ id: breakGlassSession.id });
      await this.forgetLoginAttempts(tx, target.email);
      const roleKeys = (await tx.select({ key: role.key }).from(userRole).innerJoin(role, eq(role.id, userRole.roleId)).where(eq(userRole.userId, id))).map((r) => r.key);
      await this.mailer.queue(tx, { to: target.email, template: 'password_reset_by_admin', data: { displayName: target.displayName, by: actor.displayName } });
      await this.audit.record(tx, {
        action: 'auth.password.reset_by_admin',
        category: 'auth',
        resourceType: 'user',
        resourceId: id,
        metadata: { sessionsRevoked, emergencyAccessEnded: emergencyEnded.length, wasLocked: target.lockedUntil !== null && target.lockedUntil > new Date(), targetRoles: [...new Set(roleKeys)] },
      });
      return { temporaryPassword, user: await this.view(tx, await this.mustFind(tx, id)) };
    });
  }

  async revokeSessions(id: string): Promise<{ revoked: number }> {
    const actor = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      await this.mustFind(tx, id);
      const revoked = await this.sessions.revokeAllForUser(tx, id, actor.userId, 'revoked_by_admin');
      await this.audit.record(tx, { action: 'auth.sessions.revoked_by_admin', category: 'auth', resourceType: 'user', resourceId: id, metadata: { revoked } });
      return { revoked };
    });
  }

  async unlock(id: string): Promise<void> {
    await this.db.withTenant(async (tx) => {
      const u = await this.mustFind(tx, id);
      await tx.update(appUser).set({ lockedUntil: null, failedLoginCount: 0, failedLoginWindowStart: null }).where(eq(appUser.id, id));
      await this.forgetLoginAttempts(tx, u.email);
      await this.audit.record(tx, { action: 'auth.account.unlocked', category: 'auth', resourceType: 'user', resourceId: id });
    });
  }

  // ---- helpers ---------------------------------------------------------------

  /**
   * The sign-in limiter counts every attempt of an account (10 per 15 minutes), not only failures: a user locked out
   * after guessing would otherwise be refused with 429 right after the administrator unlocked or reset the account.
   * The keys are the guard's own: `login:acct:<clinic slug, or "-" on a single-clinic server>:<e-mail>`.
   */
  private async forgetLoginAttempts(tx: Tx, email: string): Promise<void> {
    const [org] = await tx.select({ slug: organization.slug }).from(organization).limit(1);
    const e = email.trim().toLowerCase();
    for (const slug of [org?.slug.toLowerCase(), '-']) if (slug) this.limiter.reset(`login:acct:${slug}:${e}`);
  }

  /**
   * ADMINISTRATIVE permissions the target holds that the actor does not hold for at least the same scope: a grant of the
   * whole clinic needs the actor's whole-clinic grant; a grant for one site is covered by a whole-clinic grant or by the
   * actor's grant for that same site. Read from the roles, not from the session's union of all assignments.
   */
  private async uncoveredPrivileges(tx: Tx, actorId: string, targetId: string): Promise<string[]> {
    const grants = async (userId: string) =>
      (await tx.select({ p: rolePermission.permission, siteId: userRole.siteId }).from(userRole).innerJoin(rolePermission, eq(rolePermission.roleId, userRole.roleId)).where(eq(userRole.userId, userId))).filter((g) =>
        PRIVILEGED_PERMISSIONS.has(g.p as Permission),
      );
    const mine = await grants(actorId);
    const wholeClinic = new Set(mine.filter((g) => g.siteId === null).map((g) => g.p));
    const perSite = new Set(mine.filter((g) => g.siteId !== null).map((g) => `${g.siteId}:${g.p}`));
    const covered = (g: { p: string; siteId: string | null }) => wholeClinic.has(g.p) || (g.siteId !== null && perSite.has(`${g.siteId}:${g.p}`));
    return [...new Set((await grants(targetId)).filter((g) => !covered(g)).map((g) => g.p))];
  }

  /** Site-restricted assignments must point at sites of this organization (RLS makes foreign ids invisible → 400). */
  private async assertSites(tx: Tx, assignments: RoleAssignment[]): Promise<void> {
    const siteIds = [...new Set(assignments.map((a) => a.siteId).filter((x): x is string => Boolean(x)))];
    if (!siteIds.length) return;
    const found = await tx.select({ id: site.id }).from(site).where(inArray(site.id, siteIds));
    if (found.length !== siteIds.length) throw new BadRequestException({ code: 'SITE_NOT_FOUND', message: 'One or more sites do not exist' });
  }

  private async mustFind(tx: Tx, id: string) {
    const [u] = await tx.select().from(appUser).where(eq(appUser.id, id)).limit(1);
    if (!u) throw new NotFoundException({ code: 'USER_NOT_FOUND' });
    return u;
  }

  private async view(tx: Tx, u: typeof appUser.$inferSelect): Promise<UserView> {
    const roles = await tx
      .select({ id: role.id, key: role.key, name: role.name, siteId: userRole.siteId })
      .from(userRole)
      .innerJoin(role, eq(role.id, userRole.roleId))
      .where(eq(userRole.userId, u.id));
    return {
      id: u.id,
      email: u.email,
      displayName: u.displayName,
      status: u.status,
      mustChangePassword: u.mustChangePassword,
      mfaEnabled: u.mfaEnabled,
      lockedUntil: u.lockedUntil,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      roles,
    };
  }

  /** Grantor must hold every ADMINISTRATIVE permission of every role granted (no escalation by proxy). */
  private async assertCanGrant(tx: Tx, roleIds: string[]): Promise<void> {
    if (roleIds.length === 0) return;
    const actor = this.ctx.requirePrincipal();
    const found = await tx.select({ id: role.id }).from(role).where(inArray(role.id, roleIds));
    if (found.length !== new Set(roleIds).size) throw new BadRequestException({ code: 'ROLE_NOT_FOUND', message: 'One or more roles do not exist' });
    const perms = await tx.select({ p: rolePermission.permission }).from(rolePermission).where(inArray(rolePermission.roleId, roleIds));
    const missing = [...new Set(perms.map((x) => x.p))].filter((p) => PRIVILEGED_PERMISSIONS.has(p as Permission) && !actor.permissions.has(p));
    if (missing.length) {
      // Detached: the exception below rolls this transaction back, the audit row must survive.
      await this.audit.recordDetached({ action: 'authz.escalation_blocked', category: 'authz', outcome: 'denied', resourceType: 'role', metadata: { missing, roleIds } });
      throw new ForbiddenException({ code: 'ESCALATION_BLOCKED', message: 'You cannot grant administrative permissions you do not hold', missing });
    }
  }

  /** The organization must always keep at least one active Clinic Administrator. */
  private async assertNotLastAdmin(tx: Tx, userId: string, newRoleIds: string[]): Promise<void> {
    const [adminRole] = await tx.select({ id: role.id }).from(role).where(eq(role.key, 'clinic_admin')).limit(1);
    if (!adminRole || newRoleIds.includes(adminRole.id)) return;
    const admins = await tx
      .select({ userId: userRole.userId })
      .from(userRole)
      .innerJoin(appUser, eq(appUser.id, userRole.userId))
      .where(and(eq(userRole.roleId, adminRole.id), eq(appUser.status, 'active')));
    const others = admins.filter((a) => a.userId !== userId);
    if (others.length === 0) throw new BadRequestException({ code: 'LAST_ADMIN', message: 'The organization needs at least one Clinic Administrator' });
  }
}
