import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { randomToken, sha256Hex } from '../auth/crypto.js';
import { tunable } from '../config/env.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { platformSession, platformUser } from '../db/schema.js';
import type { PlatformActor } from './platform-access.js';

const TOUCH_INTERVAL_MS = 60_000;

export function platformSessionLimits() {
  return { idleMinutes: tunable('PLATFORM_SESSION_IDLE_MINUTES', 15), maxHours: tunable('PLATFORM_SESSION_MAX_HOURS', 8) };
}

/**
 * Platform staff sessions — same opaque-cookie design as tenant sessions (SHA-256 stored,
 * sliding idle window, absolute cap), but in their own platform-scoped table and cookie, so
 * a clinic session can never be presented as a staff session or the other way round.
 * Short leash by default: 15 min idle, 8 h absolute.
 */
@Injectable()
export class PlatformSessionService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  async create(tx: Tx, input: { userId: string; mfaVerified: boolean; ip?: string; userAgent?: string }): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
    const { idleMinutes, maxHours } = platformSessionLimits();
    const token = randomToken(32);
    const now = Date.now();
    const absolute = new Date(now + maxHours * 3_600_000);
    const [row] = await tx
      .insert(platformSession)
      .values({ userId: input.userId, tokenHash: sha256Hex(token), mfaVerified: input.mfaVerified, idleExpiresAt: new Date(now + idleMinutes * 60_000), absoluteExpiresAt: absolute, ip: input.ip ?? null, userAgent: input.userAgent?.slice(0, 300) ?? null })
      .returning({ id: platformSession.id });
    return { token, sessionId: row!.id, expiresAt: absolute };
  }

  async resolve(token: string | undefined, now = new Date()): Promise<Extract<PlatformActor, { kind: 'staff' }> | undefined> {
    if (!token || token.length > 200) return undefined;
    const tokenHash = sha256Hex(token);
    return this.db.withPlatform(async (tx) => {
      const [row] = await tx
        .select({ s: platformSession, u: platformUser })
        .from(platformSession)
        .innerJoin(platformUser, eq(platformUser.id, platformSession.userId))
        .where(eq(platformSession.tokenHash, tokenHash))
        .limit(1);
      if (!row) return undefined;
      const { s, u } = row;
      if (s.revokedAt || s.idleExpiresAt <= now || s.absoluteExpiresAt <= now || u.status !== 'active') return undefined;
      if (now.getTime() - s.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
        await tx.update(platformSession).set({ lastSeenAt: now, idleExpiresAt: new Date(now.getTime() + platformSessionLimits().idleMinutes * 60_000) }).where(eq(platformSession.id, s.id));
      }
      return { kind: 'staff', staffId: u.id, email: u.email, displayName: u.displayName, role: u.role, sessionId: s.id, mfaVerified: s.mfaVerified, mustChangePassword: u.mustChangePassword, mfaEnrolled: u.mfaEnabled };
    });
  }

  async markMfaVerified(tx: Tx, sessionId: string): Promise<void> {
    await tx.update(platformSession).set({ mfaVerified: true }).where(eq(platformSession.id, sessionId));
  }

  async revoke(tx: Tx, sessionId: string, reason: string): Promise<void> {
    await tx.update(platformSession).set({ revokedAt: new Date(), revokeReason: reason }).where(and(eq(platformSession.id, sessionId), isNull(platformSession.revokedAt)));
  }

  async revokeAllForUser(tx: Tx, userId: string, reason: string, exceptSessionId?: string): Promise<void> {
    const rows = await tx.select({ id: platformSession.id }).from(platformSession).where(and(eq(platformSession.userId, userId), isNull(platformSession.revokedAt)));
    for (const r of rows) if (r.id !== exceptSessionId) await this.revoke(tx, r.id, reason);
  }
}
