import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { PlatformAuditService } from '../audit/platform-audit.service.js';
import { randomToken } from '../auth/crypto.js';
import { PasswordService } from '../auth/password.service.js';
import { TenantDb } from '../db/tenant-db.js';
import { isUniqueViolation } from '../db/pg-errors.js';
import { platformUser } from '../db/schema.js';
import { auditActor, type PlatformActor, type PlatformRole } from './platform-access.js';
import { PlatformSessionService } from './platform-session.service.js';

const VIEW = {
  id: platformUser.id,
  email: platformUser.email,
  displayName: platformUser.displayName,
  role: platformUser.role,
  status: platformUser.status,
  mfaEnabled: platformUser.mfaEnabled,
  mustChangePassword: platformUser.mustChangePassword,
  lastLoginAt: platformUser.lastLoginAt,
  createdAt: platformUser.createdAt,
  createdBy: platformUser.createdBy,
};

/**
 * Platform staff administration. Rules:
 *  - The FIRST admin is created with PLATFORM_API_KEY; once any active admin exists the key
 *    can no longer create staff (PLATFORM_BOOTSTRAP_DONE) — a leaked key cannot mint people.
 *  - Nobody changes their own role/status or resets their own MFA (PLATFORM_SELF_MODIFICATION).
 *  - The last active admin cannot be demoted or disabled (PLATFORM_LAST_ADMIN).
 *  - New accounts get a one-time temporary password, must change it and enrol MFA.
 */
@Injectable()
export class PlatformStaffService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(PlatformSessionService) private readonly sessions: PlatformSessionService,
    @Inject(PlatformAuditService) private readonly audit: PlatformAuditService,
  ) {}

  async list() {
    return this.db.withPlatform((tx) => tx.select(VIEW).from(platformUser).orderBy(asc(platformUser.email)));
  }

  async create(actor: PlatformActor, input: { email: string; displayName: string; role: PlatformRole }) {
    const temporaryPassword = `${randomToken(10)}-${randomToken(8)}`;
    const hash = await this.passwords.hash(temporaryPassword);
    try {
      const user = await this.db.withPlatform(async (tx) => {
        if (actor.kind === 'key') {
          // Serialise concurrent bootstrap attempts, then check.
          await tx.execute(sql`select pg_advisory_xact_lock(727010)`);
          const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(platformUser).where(and(eq(platformUser.role, 'admin'), eq(platformUser.status, 'active')))) as [{ n: number }];
          if (n > 0) throw new ConflictException({ code: 'PLATFORM_BOOTSTRAP_DONE', message: 'An admin exists; staff are created by a signed-in platform admin' });
          if (input.role !== 'admin') throw new ConflictException({ code: 'PLATFORM_BOOTSTRAP_ADMIN_ONLY', message: 'The first account must be an admin' });
        }
        const [u] = await tx
          .insert(platformUser)
          .values({ email: input.email, displayName: input.displayName, role: input.role, passwordHash: hash, mustChangePassword: true, createdBy: actor.kind === 'staff' ? actor.email : 'platform-api (bootstrap)' })
          .returning(VIEW);
        await this.audit.record(tx, { ...auditActor(actor), action: actor.kind === 'key' ? 'platform.staff.bootstrapped' : 'platform.staff.created', subjectType: 'platform_user', subjectId: u!.id, metadata: { email: input.email, role: input.role } });
        return u!;
      });
      return { user, temporaryPassword };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException({ code: 'PLATFORM_STAFF_EXISTS', message: 'A staff account with that e-mail exists' });
      throw e;
    }
  }

  async update(actor: Extract<PlatformActor, { kind: 'staff' }>, id: string, input: { role?: PlatformRole; status?: 'active' | 'disabled'; displayName?: string }) {
    if (id === actor.staffId && (input.role !== undefined || input.status !== undefined)) throw new ForbiddenException({ code: 'PLATFORM_SELF_MODIFICATION', message: 'You cannot change your own role or status' });
    return this.db.withPlatform(async (tx) => {
      // Serialise role/status changes: two admins disabling each other concurrently would
      // otherwise each see the other still active and both commit — leaving zero admins.
      if (input.role !== undefined || input.status !== undefined) await tx.execute(sql`select pg_advisory_xact_lock(727011)`);
      const [before] = await tx.select(VIEW).from(platformUser).where(eq(platformUser.id, id)).for('update').limit(1);
      if (!before) throw new NotFoundException({ code: 'PLATFORM_STAFF_NOT_FOUND' });
      const losesAdmin = before.role === 'admin' && before.status === 'active' && (input.role === 'reviewer' || input.status === 'disabled');
      if (losesAdmin) {
        const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(platformUser).where(and(eq(platformUser.role, 'admin'), eq(platformUser.status, 'active'), ne(platformUser.id, id)))) as [{ n: number }];
        if (n === 0) throw new ConflictException({ code: 'PLATFORM_LAST_ADMIN', message: 'At least one active platform admin must remain' });
      }
      const [after] = await tx.update(platformUser).set(input).where(eq(platformUser.id, id)).returning(VIEW);
      if (input.status === 'disabled') await this.sessions.revokeAllForUser(tx, id, 'disabled_by_admin');
      await this.audit.record(tx, { ...auditActor(actor), action: 'platform.staff.updated', subjectType: 'platform_user', subjectId: id, metadata: { before: { role: before.role, status: before.status }, after: { role: after!.role, status: after!.status } } });
      return after!;
    });
  }

  async resetMfa(actor: Extract<PlatformActor, { kind: 'staff' }>, id: string) {
    if (id === actor.staffId) throw new ForbiddenException({ code: 'PLATFORM_SELF_MODIFICATION', message: 'Another admin must reset your authenticator' });
    await this.db.withPlatform(async (tx) => {
      const rows = await tx.update(platformUser).set({ mfaEnabled: false, mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaEnrolledAt: null }).where(eq(platformUser.id, id)).returning({ id: platformUser.id });
      if (!rows.length) throw new NotFoundException({ code: 'PLATFORM_STAFF_NOT_FOUND' });
      await this.sessions.revokeAllForUser(tx, id, 'mfa_reset');
      await this.audit.record(tx, { ...auditActor(actor), action: 'platform.staff.mfa_reset', subjectType: 'platform_user', subjectId: id });
    });
  }
}
