import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { appUser, breakGlassSession, organization, role, rolePermission, userRole, userSession } from '../db/schema.js';
import { legalDraftsAllowed, mfaEnabled } from '../config/env.js';
import { pendingDocuments } from '../legal/legal.queries.js';
import type { Principal } from '../tenant/tenant-context.js';
import { randomToken, sha256Hex } from './crypto.js';

export interface ResolvedSession {
  tenantId: string;
  sessionId: string;
  principal: Principal;
}

export interface SessionLimits {
  idleMinutes: number;
  maxHours: number;
}

const TOUCH_INTERVAL_MS = 60_000;

/**
 * Opaque-token sessions (ticket 86ez01hnz). The cookie holds a 256-bit random token; the
 * database holds only its SHA-256. Limits come from the user's roles — the MOST restrictive
 * wins (an admin who is also a doctor gets admin timeouts).
 */
@Injectable()
export class SessionService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  /** Effective limits for a user = min over their roles. */
  async limitsFor(tx: Tx, userId: string): Promise<SessionLimits> {
    const rows = await tx
      .select({ idle: role.sessionIdleMinutes, max: role.sessionMaxHours })
      .from(userRole)
      .innerJoin(role, eq(role.id, userRole.roleId))
      .where(eq(userRole.userId, userId));
    if (rows.length === 0) return { idleMinutes: 15, maxHours: 4 }; // no role → very short leash
    return {
      idleMinutes: Math.min(...rows.map((r) => r.idle)),
      maxHours: Math.min(...rows.map((r) => r.max)),
    };
  }

  /** Creates a session inside the caller's tenant transaction; returns the raw token (once). */
  async create(tx: Tx, input: { userId: string; ip?: string; userAgent?: string; mfaVerified: boolean }): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
    const limits = await this.limitsFor(tx, input.userId);
    const token = randomToken(32);
    const now = new Date();
    const idle = new Date(now.getTime() + limits.idleMinutes * 60_000);
    const absolute = new Date(now.getTime() + limits.maxHours * 3_600_000);
    const [row] = await tx
      .insert(userSession)
      .values({
        organizationId: sql`app.current_tenant_id()`,
        userId: input.userId,
        tokenHash: sha256Hex(token),
        mfaVerified: input.mfaVerified,
        idleExpiresAt: idle,
        absoluteExpiresAt: absolute,
        ip: input.ip ?? null,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
      })
      .returning({ id: userSession.id });
    return { token, sessionId: row!.id, expiresAt: absolute };
  }

  /**
   * Resolves a cookie token to a principal, or undefined. Two narrow transactions:
   *  1. lookup-hash scope → the one session row;
   *  2. tenant scope → user, roles, permissions, active break-glass; sliding-touch.
   */
  async resolve(token: string, now = new Date()): Promise<ResolvedSession | undefined> {
    if (!token || token.length > 200) return undefined;
    const tokenHash = sha256Hex(token);

    const session = await this.db.withLookupHash(tokenHash, async (tx) => {
      const rows = await tx.select().from(userSession).where(eq(userSession.tokenHash, tokenHash)).limit(1);
      return rows[0];
    });
    if (!session || session.revokedAt || session.idleExpiresAt <= now || session.absoluteExpiresAt <= now) return undefined;

    return this.db.withTenantId(session.organizationId, async (tx) => {
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, session.userId)).limit(1);
      if (!user || user.status !== 'active') return undefined;

      const roleRows = await tx
        .select({ roleId: role.id, key: role.key, mfaRequired: role.mfaRequired, siteId: userRole.siteId })
        .from(userRole)
        .innerJoin(role, eq(role.id, userRole.roleId))
        .where(eq(userRole.userId, user.id));
      const roleIds = roleRows.map((r) => r.roleId);
      const perms = roleIds.length
        ? await tx.select({ p: rolePermission.permission }).from(rolePermission).where(inArray(rolePermission.roleId, roleIds))
        : [];

      const [bg] = await tx
        .select({ id: breakGlassSession.id })
        .from(breakGlassSession)
        .where(and(eq(breakGlassSession.userId, user.id), isNull(breakGlassSession.endedAt), sql`${breakGlassSession.expiresAt} > now()`))
        .limit(1);

      const [org] = await tx.select({ status: organization.status }).from(organization).limit(1);
      // Same rule as login: a suspended or closed clinic has no live sessions.
      if (org?.status === 'suspended' || org?.status === 'closed') return undefined;
      const legalPending = (await pendingDocuments(tx, { allowDraft: legalDraftsAllowed() })).length > 0;

      // Sliding idle window, written at most once a minute to keep the hot path cheap.
      if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
        const limits = await this.limitsFor(tx, user.id);
        await tx
          .update(userSession)
          .set({ lastSeenAt: now, idleExpiresAt: new Date(now.getTime() + limits.idleMinutes * 60_000) })
          .where(eq(userSession.id, session.id));
      }

      const principal: Principal = {
        userId: user.id,
        sessionId: session.id,
        email: user.email,
        displayName: user.displayName,
        roleKeys: [...new Set(roleRows.map((r) => r.key))],
        permissions: new Set(perms.map((p) => p.p)),
        siteIds: roleRows.some((r) => r.siteId === null) ? null : [...new Set(roleRows.map((r) => r.siteId).filter((x): x is string => Boolean(x)))],
        mfaVerified: session.mfaVerified,
        mustChangePassword: user.mustChangePassword,
        mfaEnrollmentRequired: mfaEnabled() && roleRows.some((r) => r.mfaRequired) && !user.mfaEnabled,
        breakGlassId: bg?.id,
        legalPending,
        organizationStatus: org?.status ?? 'setup',
      };
      return { tenantId: session.organizationId, sessionId: session.id, principal };
    });
  }

  async revoke(tx: Tx, sessionId: string, by: string | null, reason: string): Promise<boolean> {
    const rows = await tx
      .update(userSession)
      .set({ revokedAt: new Date(), revokedBy: by, revokeReason: reason })
      .where(and(eq(userSession.id, sessionId), isNull(userSession.revokedAt)))
      .returning({ id: userSession.id });
    return rows.length > 0;
  }

  /** Revoke every active session of a user (admin action, password reset, MFA reset). */
  async revokeAllForUser(tx: Tx, userId: string, by: string | null, reason: string, exceptSessionId?: string): Promise<number> {
    const conds = [eq(userSession.userId, userId), isNull(userSession.revokedAt)];
    if (exceptSessionId) conds.push(sql`${userSession.id} <> ${exceptSessionId}`);
    const rows = await tx
      .update(userSession)
      .set({ revokedAt: new Date(), revokedBy: by, revokeReason: reason })
      .where(and(...conds))
      .returning({ id: userSession.id });
    return rows.length;
  }

  async listActiveForUser(tx: Tx, userId: string) {
    return tx
      .select({
        id: userSession.id,
        createdAt: userSession.createdAt,
        lastSeenAt: userSession.lastSeenAt,
        idleExpiresAt: userSession.idleExpiresAt,
        absoluteExpiresAt: userSession.absoluteExpiresAt,
        ip: userSession.ip,
        userAgent: userSession.userAgent,
      })
      .from(userSession)
      .where(and(eq(userSession.userId, userId), isNull(userSession.revokedAt), sql`${userSession.absoluteExpiresAt} > now()`, sql`${userSession.idleExpiresAt} > now()`));
  }
}
