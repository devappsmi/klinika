import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, HttpException, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { CalendarDay, Instant } from '../common/calendar.js';
import { canSignEncounters, notFound, pgConstraint, resolveSite, rethrowDbGuard, siteTimeZone, todayIn } from '../clinical/clinical-common.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ConfigService } from '../configuration/config.service.js';
import { isExclusionViolation } from '../db/pg-errors.js';
import { appointment, appUser, BLOCK_KINDS, scheduleBlock, scheduleSession } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { addDays, daysBetween, minuteOf, OPEN } from './scheduling-common.js';

const Day = CalendarDay;
const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
/** A session may run until midnight. */
const EndTime = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'HH:MM');
const SessionSchema = z
  .object({
    practitionerUserId: z.string().uuid(),
    siteId: z.string().uuid().optional(),
    weekday: z.number().int().min(1).max(7).optional(),
    onDate: Day.optional(),
    startTime: TimeOfDay,
    endTime: EndTime,
    slotMinutes: z.number().int().min(5).max(720),
    capacity: z.number().int().min(1).max(200).default(1),
    validFrom: Day.optional(),
    validTo: Day.optional().nullable(),
    note: z.string().trim().max(200).optional().nullable().transform((v) => (v ? v : null)),
  })
  .refine((s) => (s.weekday === undefined) !== (s.onDate === undefined), { message: 'a weekday (every week) or a date (once)', path: ['weekday'] })
  .refine((s) => minuteOf(s.endTime) > minuteOf(s.startTime), { message: 'ends after it starts', path: ['endTime'] })
  .refine((s) => minuteOf(s.endTime) - minuteOf(s.startTime) >= s.slotMinutes, { message: 'at least one slot fits', path: ['slotMinutes'] });
const SessionUpdateSchema = z
  .object({
    capacity: z.number().int().min(1).max(200),
    validTo: Day.nullable(),
    note: z.string().trim().max(200).nullable().transform((v) => (v ? v : null)),
    active: z.boolean(),
  })
  .partial();
const BlockSchema = z
  .object({
    practitionerUserId: z.string().uuid(),
    /** Whole days in the site's calendar … */
    fromDate: Day.optional(),
    toDate: Day.optional(),
    /** … or an exact period. */
    startsAt: Instant.optional(),
    endsAt: Instant.optional(),
    kind: z.enum(BLOCK_KINDS).default('leave'),
    reason: z.string().trim().min(1).max(300),
    siteId: z.string().uuid().optional(),
  })
  .refine((b) => (b.fromDate && b.toDate && !b.startsAt && !b.endsAt) || (!b.fromDate && !b.toDate && b.startsAt && b.endsAt), { message: 'whole days (from/to date) or an exact period (start/end)', path: ['fromDate'] });
const ListSchema = z.object({ practitionerUserId: z.string().uuid().optional(), siteId: z.string().uuid().optional() });

const OVERLAP = { code: 'SESSION_OVERLAP', message: 'This practitioner already has a session at that time' };

/**
 * Doctor schedules (FR-APT-001): weekly and one-off sessions cut into slots, plus leave and
 * other unavailability. Managed by configuration managers for everyone and by practitioners
 * with `appointments.own_schedule` for themselves; front-desk staff (`appointments.manage`)
 * may record a practitioner's leave (the doctor who calls in sick).
 */
@Injectable()
export class SchedulesService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  /** May the caller change this practitioner's schedule? */
  private mayManage(practitionerUserId: string, also: 'config.manage' | 'appointments.manage' | null = null) {
    const p = this.ctx.requirePrincipal();
    if (p.permissions.has('config.manage') || (also && p.permissions.has(also))) return;
    if (p.permissions.has('appointments.own_schedule') && p.userId === practitionerUserId) return;
    throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may change only your own schedule' });
  }

  private async siteAndZone(requested?: string) {
    const p = this.ctx.requirePrincipal();
    const siteId = await this.db.withTenant((tx) => resolveSite(tx, p, requested));
    const configured = await this.config.get<string>('localization.timezone', { siteId });
    const timezone = await this.db.withTenant((tx) => siteTimeZone(tx, siteId, configured));
    return { siteId, timezone, today: todayIn(timezone) };
  }

  private async guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (isExclusionViolation(e) && pgConstraint(e) === 'schedule_session_overlap') throw new ConflictException(OVERLAP);
      rethrowDbGuard(e);
    }
  }

  async list(q: z.infer<typeof ListSchema>) {
    const { siteId, today } = await this.siteAndZone(q.siteId);
    return this.db.withTenant(async (tx) => {
      const sessions = await tx
        .select({ s: scheduleSession, practitionerName: appUser.displayName })
        .from(scheduleSession)
        .innerJoin(appUser, eq(appUser.id, scheduleSession.practitionerUserId))
        .where(and(eq(scheduleSession.siteId, siteId), q.practitionerUserId ? eq(scheduleSession.practitionerUserId, q.practitionerUserId) : undefined))
        .orderBy(asc(appUser.displayName), asc(scheduleSession.weekday), asc(scheduleSession.onDate), asc(scheduleSession.startTime));
      const blocks = await tx
        .select({ b: scheduleBlock, practitionerName: appUser.displayName })
        .from(scheduleBlock)
        .innerJoin(appUser, eq(appUser.id, scheduleBlock.practitionerUserId))
        .where(and(isNull(scheduleBlock.cancelledAt), gte(scheduleBlock.endsAt, sql`now()`), q.practitionerUserId ? eq(scheduleBlock.practitionerUserId, q.practitionerUserId) : undefined))
        .orderBy(asc(scheduleBlock.startsAt));
      return {
        siteId,
        today,
        sessions: sessions.map((r) => ({ ...r.s, practitionerName: r.practitionerName, ended: !!r.s.validTo && r.s.validTo < today })),
        blocks: blocks.map((r) => ({ ...r.b, practitionerName: r.practitionerName })),
      };
    });
  }

  async createSession(dto: z.infer<typeof SessionSchema>) {
    this.mayManage(dto.practitionerUserId);
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const { siteId, today } = await this.siteAndZone(dto.siteId);
    const validFrom = dto.onDate ?? dto.validFrom ?? today;
    const validTo = dto.onDate ?? dto.validTo ?? null;
    if (validFrom < today) throw new BadRequestException({ code: 'SESSION_PAST', message: 'A session starts today or later' });
    if (validTo && validTo < validFrom) throw new BadRequestException({ code: 'SESSION_INVALID', message: 'The end date is before the start date' });
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        if (!(await canSignEncounters(tx, dto.practitionerUserId))) throw new BadRequestException({ code: 'PRACTITIONER_INVALID', message: 'Choose an active practitioner who can sign encounters' });
        // Overlaps with any other active session (weekly or one-off) are refused by the exclusion constraint.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`schedule:${dto.practitionerUserId}`}))`);
        const [row] = await tx
          .insert(scheduleSession)
          .values({ organizationId: tenantId, siteId, practitionerUserId: dto.practitionerUserId, weekday: dto.weekday ?? null, onDate: dto.onDate ?? null, startTime: dto.startTime, endTime: dto.endTime, slotMinutes: dto.slotMinutes, capacity: dto.capacity, validFrom, validTo, note: dto.note, createdBy: p.userId, updatedBy: p.userId })
          .returning();
        await this.audit.record(tx, { action: 'schedule.session_created', category: 'change', resourceType: 'schedule_session', resourceId: row!.id, newValue: row });
        return row!;
      }),
    );
  }

  /**
   * End, deactivate, re-capacity or annotate a session. Live appointments that the change
   * leaves outside the schedule stay booked and are returned, so someone reschedules them.
   */
  async updateSession(id: string, dto: z.infer<typeof SessionUpdateSchema>) {
    const p = this.ctx.requirePrincipal();
    const before = await this.db.withTenant(async (tx) => (await tx.select().from(scheduleSession).where(eq(scheduleSession.id, id)).limit(1))[0]);
    if (!before) throw notFound('Session');
    this.mayManage(before.practitionerUserId);
    const { timezone, today } = await this.siteAndZone(before.siteId);
    if (dto.validTo && dto.validTo < addDays(today, -1)) throw new BadRequestException({ code: 'SESSION_PAST', message: 'A session cannot be ended in the past' });
    if (dto.validTo && dto.validTo < before.validFrom) throw new BadRequestException({ code: 'SESSION_INVALID', message: 'The end date is before the start date' });
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`schedule:${before.practitionerUserId}`}))`);
        // Never below what is already booked in one of its future slots.
        if (dto.capacity !== undefined && dto.capacity < before.capacity) {
          const r = await tx.execute<{ n: number }>(sql`select coalesce(max(n), 0)::int as n from (
              select count(*) as n from appointment where session_id = ${id}::uuid and status in ('booked', 'confirmed', 'checked_in') and starts_at >= now() group by starts_at) x`);
          const booked = Number(r.rows[0]?.n ?? 0);
          if (dto.capacity < booked) throw new ConflictException({ code: 'CAPACITY_IN_USE', message: `${booked} patients are already booked in one slot`, booked });
        }
        const [after] = await tx.update(scheduleSession).set({ ...dto, updatedBy: p.userId }).where(eq(scheduleSession.id, id)).returning();
        await this.audit.record(tx, { action: 'schedule.session_changed', category: 'change', resourceType: 'schedule_session', resourceId: id, oldValue: { capacity: before.capacity, validTo: before.validTo, active: before.active, note: before.note }, newValue: dto });
        // Future live appointments of this session that no longer fall on one of its days.
        const affected = await tx
          .select({ id: appointment.id, startsAt: appointment.startsAt, patientId: appointment.patientId })
          .from(appointment)
          .where(and(eq(appointment.sessionId, id), inArray(appointment.status, [...OPEN]), gte(appointment.startsAt, sql`now()`),
            sql`(not ${after!.active} or (${after!.validTo}::date is not null and ("appointment"."starts_at" at time zone ${timezone})::date > ${after!.validTo}::date))`));
        return { ...after!, affectedAppointments: affected };
      }),
    );
  }

  /** Leave / unavailability. Live appointments inside it are returned for rescheduling. */
  async createBlock(dto: z.infer<typeof BlockSchema>) {
    this.mayManage(dto.practitionerUserId, 'appointments.manage');
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const { timezone } = await this.siteAndZone(dto.siteId);
    if (dto.fromDate && dto.toDate && dto.toDate < dto.fromDate) throw new BadRequestException({ code: 'BLOCK_INVALID', message: 'The last day is before the first day' });
    if (dto.startsAt && dto.endsAt && dto.endsAt <= dto.startsAt) throw new BadRequestException({ code: 'BLOCK_INVALID', message: 'The period ends before it starts' });
    const span = dto.fromDate && dto.toDate ? daysBetween(dto.fromDate, dto.toDate) + 1 : (dto.endsAt!.getTime() - dto.startsAt!.getTime()) / 86_400_000;
    if (span > 366) throw new BadRequestException({ code: 'BLOCK_TOO_LONG', message: 'A block covers at most a year' });
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const [u] = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.id, dto.practitionerUserId)).limit(1);
        if (!u) throw notFound('Practitioner');
        // Bookings hold this lock shared: none slips in between the block and its affected list.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`schedule:${dto.practitionerUserId}`}))`);
        // Whole days → from the first day's midnight to the day after the last, in the site's zone.
        const startsAt = dto.fromDate ? sql`(${dto.fromDate}::date)::timestamp at time zone ${timezone}` : dto.startsAt!;
        const endsAt = dto.toDate ? sql`(${dto.toDate}::date + 1)::timestamp at time zone ${timezone}` : dto.endsAt!;
        const [row] = await tx
          .insert(scheduleBlock)
          .values({ organizationId: tenantId, practitionerUserId: dto.practitionerUserId, startsAt, endsAt, kind: dto.kind, reason: dto.reason, createdBy: p.userId })
          .returning();
        await this.audit.record(tx, { action: 'schedule.block_created', category: 'change', resourceType: 'schedule_block', resourceId: row!.id, newValue: { practitionerUserId: row!.practitionerUserId, startsAt: row!.startsAt, endsAt: row!.endsAt, kind: row!.kind, reason: row!.reason } });
        const affected = await tx
          .select({ id: appointment.id, startsAt: appointment.startsAt, patientId: appointment.patientId })
          .from(appointment)
          .where(and(eq(appointment.practitionerUserId, dto.practitionerUserId), inArray(appointment.status, [...OPEN]),
            sql`tstzrange("appointment"."starts_at", "appointment"."ends_at", '[)') && tstzrange(${row!.startsAt}::timestamptz, ${row!.endsAt}::timestamptz, '[)')`))
          .orderBy(asc(appointment.startsAt));
        return { ...row!, affectedAppointments: affected };
      }),
    );
  }

  async cancelBlock(id: string) {
    const p = this.ctx.requirePrincipal();
    const before = await this.db.withTenant(async (tx) => (await tx.select().from(scheduleBlock).where(eq(scheduleBlock.id, id)).limit(1))[0]);
    if (!before) throw notFound('Block');
    this.mayManage(before.practitionerUserId, 'appointments.manage');
    if (before.cancelledAt) throw new ConflictException({ code: 'BLOCK_LOCKED', message: 'This block is already cancelled' });
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const [after] = await tx.update(scheduleBlock).set({ cancelledAt: new Date(), cancelledBy: p.userId }).where(and(eq(scheduleBlock.id, id), isNull(scheduleBlock.cancelledAt))).returning();
        if (!after) throw new ConflictException({ code: 'BLOCK_LOCKED', message: 'This block is already cancelled' });
        await this.audit.record(tx, { action: 'schedule.block_cancelled', category: 'change', resourceType: 'schedule_block', resourceId: id, oldValue: { startsAt: before.startsAt, endsAt: before.endsAt, reason: before.reason } });
        return after;
      }),
    );
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1/schedules')
export class SchedulesController {
  constructor(@Inject(SchedulesService) private readonly svc: SchedulesService) {}

  @Get()
  @RequirePermission('appointments.read', 'config.manage', 'appointments.own_schedule')
  list(@Query(new ZodValidationPipe(ListSchema)) q: z.infer<typeof ListSchema>) {
    return this.svc.list(q);
  }

  @Post('sessions')
  @HttpCode(201)
  @RequirePermission('config.manage', 'appointments.own_schedule')
  createSession(@Body(new ZodValidationPipe(SessionSchema)) dto: z.infer<typeof SessionSchema>) {
    return this.svc.createSession(dto);
  }

  @Patch('sessions/:id')
  @RequirePermission('config.manage', 'appointments.own_schedule')
  updateSession(@Param('id', Id) id: string, @Body(new ZodValidationPipe(SessionUpdateSchema)) dto: z.infer<typeof SessionUpdateSchema>) {
    return this.svc.updateSession(id, dto);
  }

  @Post('blocks')
  @HttpCode(201)
  @RequirePermission('config.manage', 'appointments.manage', 'appointments.own_schedule')
  createBlock(@Body(new ZodValidationPipe(BlockSchema)) dto: z.infer<typeof BlockSchema>) {
    return this.svc.createBlock(dto);
  }

  @Post('blocks/:id/cancel')
  @HttpCode(200)
  @RequirePermission('config.manage', 'appointments.manage', 'appointments.own_schedule')
  cancelBlock(@Param('id', Id) id: string) {
    return this.svc.cancelBlock(id);
  }
}
