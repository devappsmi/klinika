import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { appUser, breakGlassSession, inAppNotification, role, userRole } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';

export const BREAK_GLASS_MAX_MINUTES = 240;
export const BREAK_GLASS_DEFAULT_MINUTES = 60;

/**
 * Emergency access (BR-019, ticket 86ez01hp1).
 *
 * Break-glass does not switch off access control; it makes an exception expensive and
 * visible: time-boxed (ends by itself, ≤ 4 h), a written reason of at least 10 characters,
 * an immediate in-app notification to every Clinic Administrator, its own audit category,
 * and every read performed while it is active carries break_glass_id (SessionService puts
 * the active id on the principal; AuditService stamps it on each row).
 *
 * What a break-glass session *grants* — e.g. reading a patient outside one's own panel —
 * is decided by the clinical modules in Phase 2 via `principal.breakGlassId`.
 */
@Injectable()
export class BreakGlassService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async start(input: { reason: string; minutes?: number; scope?: Record<string, unknown> }) {
    const p = this.ctx.requirePrincipal();
    const minutes = Math.min(input.minutes ?? BREAK_GLASS_DEFAULT_MINUTES, BREAK_GLASS_MAX_MINUTES);
    return this.db.withTenant(async (tx) => {
      const active = await this.activeFor(tx, p.userId);
      if (active) throw new ConflictException({ code: 'BREAK_GLASS_ACTIVE', message: 'You already have an active emergency access session', id: active.id });

      const expiresAt = new Date(Date.now() + minutes * 60_000);
      const [bg] = await tx
        .insert(breakGlassSession)
        .values({ organizationId: sql`app.current_tenant_id()`, userId: p.userId, reason: input.reason.trim(), scope: input.scope ?? {}, expiresAt })
        .returning();

      const admins = await tx
        .select({ id: appUser.id })
        .from(userRole)
        .innerJoin(role, eq(role.id, userRole.roleId))
        .innerJoin(appUser, eq(appUser.id, userRole.userId))
        .where(and(eq(role.key, 'clinic_admin'), eq(appUser.status, 'active')));
      if (admins.length) {
        await tx.insert(inAppNotification).values(
          admins.map((a) => ({
            organizationId: sql`app.current_tenant_id()`,
            recipientUserId: a.id,
            type: 'break_glass.started',
            title: 'Emergency access activated',
            body: `${p.displayName} activated emergency access until ${expiresAt.toISOString()}. Reason: ${bg!.reason}`,
            data: { breakGlassId: bg!.id, userId: p.userId, expiresAt: expiresAt.toISOString(), scope: bg!.scope },
          })),
        );
      }
      await this.audit.record(tx, {
        action: 'break_glass.started',
        category: 'break_glass',
        resourceType: 'break_glass_session',
        resourceId: bg!.id,
        newValue: { reason: bg!.reason, expiresAt, scope: bg!.scope },
        metadata: { notifiedAdmins: admins.length, minutes },
      });
      return bg!;
    });
  }

  async end(id?: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const target = id ? await this.mustFind(tx, id) : await this.activeFor(tx, p.userId);
      if (!target) throw new NotFoundException({ code: 'BREAK_GLASS_NOT_FOUND' });
      if (target.endedAt) return target;
      // Owner may end their own; reviewers (breakglass.review) may end anyone's.
      if (target.userId !== p.userId && !p.permissions.has('breakglass.review')) throw new NotFoundException({ code: 'BREAK_GLASS_NOT_FOUND' });
      const [ended] = await tx.update(breakGlassSession).set({ endedAt: new Date(), endedBy: p.userId }).where(eq(breakGlassSession.id, target.id)).returning();
      await this.audit.record(tx, { action: 'break_glass.ended', category: 'break_glass', resourceType: 'break_glass_session', resourceId: target.id, metadata: { endedByOwner: target.userId === p.userId } });
      return ended!;
    });
  }

  /** Reviewer view: sessions with their audit trail counts (hp1 AC-4/5). */
  async list(filter: { activeOnly?: boolean; limit?: number }) {
    return this.db.withTenant((tx) => {
      const conds = filter.activeOnly ? [isNull(breakGlassSession.endedAt), sql`${breakGlassSession.expiresAt} > now()`] : [];
      return tx
        .select({
          id: breakGlassSession.id,
          userId: breakGlassSession.userId,
          userName: appUser.displayName,
          reason: breakGlassSession.reason,
          scope: breakGlassSession.scope,
          startedAt: breakGlassSession.startedAt,
          expiresAt: breakGlassSession.expiresAt,
          endedAt: breakGlassSession.endedAt,
          endedBy: breakGlassSession.endedBy,
          eventsDuring: sql<number>`(select count(*)::int from audit_event e where e.break_glass_id = ${breakGlassSession.id})`,
        })
        .from(breakGlassSession)
        .innerJoin(appUser, eq(appUser.id, breakGlassSession.userId))
        .where(conds.length ? and(...conds) : undefined)
        .orderBy(desc(breakGlassSession.startedAt))
        .limit(Math.min(filter.limit ?? 50, 200));
    });
  }

  async mine() {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant((tx) => this.activeFor(tx, p.userId));
  }

  private async activeFor(tx: Tx, userId: string) {
    const [row] = await tx
      .select()
      .from(breakGlassSession)
      .where(and(eq(breakGlassSession.userId, userId), isNull(breakGlassSession.endedAt), sql`${breakGlassSession.expiresAt} > now()`))
      .limit(1);
    return row;
  }

  private async mustFind(tx: Tx, id: string) {
    const [row] = await tx.select().from(breakGlassSession).where(eq(breakGlassSession.id, id)).limit(1);
    return row;
  }
}
