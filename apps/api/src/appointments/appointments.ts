import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpException, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { CalendarDay, Instant } from '../common/calendar.js';
import { canSignEncounters, displayName, hasAny, logRead, nextCounter, notFound, pgConstraint, resolveSite, rethrowDbGuard, siteTimeZone, staleIf, todayIn } from '../clinical/clinical-common.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ConfigService } from '../configuration/config.service.js';
import { isExclusionViolation } from '../db/pg-errors.js';
import { APPOINTMENT_CHANNELS, APPOINTMENT_STATUSES, appointment, appointmentEvent, appUser, encounter, patient, queueTicket, type AppointmentRow } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { addDays, daysBetween, OPEN, slotsFor, type Slot } from './scheduling-common.js';

const Day = CalendarDay;
const Reason = z.string().trim().min(3).max(500);
const RowVersion = z.number().int().positive();
const BookSchema = z.object({
  patientId: z.string().uuid(),
  practitionerUserId: z.string().uuid(),
  startsAt: Instant,
  reason: z.string().trim().max(500).optional().nullable().transform((v) => (v ? v : null)),
  channel: z.enum(APPOINTMENT_CHANNELS).default('desk'),
  siteId: z.string().uuid().optional(),
});
const RescheduleSchema = z.object({ startsAt: Instant, practitionerUserId: z.string().uuid().optional(), reason: Reason, rowVersion: RowVersion });
const CancelSchema = z.object({ reason: Reason, rowVersion: RowVersion });
const VersionSchema = z.object({ rowVersion: RowVersion });
const CheckInSchema = z.object({ rowVersion: RowVersion, priority: z.enum(['normal', 'urgent']).default('normal') });
const ReasonEditSchema = z.object({ reason: z.string().trim().max(500).nullable().transform((v) => (v ? v : null)), rowVersion: RowVersion });
const SlotsSchema = z.object({
  date: Day.optional(),
  days: z.coerce.number().int().min(1).max(14).default(1),
  practitionerUserId: z.string().uuid().optional(),
  siteId: z.string().uuid().optional(),
});
const ListSchema = z.object({
  date: Day.optional(),
  patientId: z.string().uuid().optional(),
  practitionerUserId: z.string().uuid().optional(),
  status: z.string().max(100).optional(),
  siteId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

/** Reasons for a visit or a cancellation are patient information (RBAC-02): not for aggregate-only roles. */
const HIDDEN_REASONS = { reason: null, cancelReason: null, changeReason: null };

const DB_REFUSALS = {
  appointment_seat_uq: { code: 'SLOT_TAKEN', message: 'Someone else just booked this slot' },
  queue_ticket_one_active: { code: 'ALREADY_IN_QUEUE', message: 'This patient is already waiting or being seen today' },
};

/** What the front desk sees: the stored state, plus what the queue and the encounter say since check-in. */
function displayStatus(status: AppointmentRow['status'], ticketStatus: string | null): string {
  if (status !== 'checked_in') return status;
  if (ticketStatus === 'in_consultation' || ticketStatus === 'completed') return ticketStatus;
  // The front desk took the patient out of the queue after all.
  if (ticketStatus === 'cancelled' || ticketStatus === 'no_show') return ticketStatus === 'no_show' ? 'no_show' : 'cancelled';
  return 'checked_in';
}

/**
 * Appointments (UC-02; FR-APT-002…004, 006, 010). Booking revalidates the slot inside the
 * transaction (BR-005): it must be in the practitioner's schedule, not on leave, not past, within
 * the booking horizon, with a free seat — and the database's seat uniqueness decides any race
 * (UAT-004). Check-in creates the queue ticket; the encounter stays separate (BR-006).
 */
@Injectable()
export class AppointmentsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  /** Site, its time zone and today, and the booking rules — read before any transaction opens. */
  private async rules(requestedSite?: string | null) {
    const p = this.ctx.requirePrincipal();
    const siteId = await this.db.withTenant((tx) => resolveSite(tx, p, requestedSite ?? undefined));
    const all = await this.config.effective({ siteId });
    const v = <T>(k: string) => all.find((e) => e.key === k)?.value as T;
    const timezone = await this.db.withTenant((tx) => siteTimeZone(tx, siteId, v<string>('localization.timezone')));
    return { siteId, timezone, today: todayIn(timezone), horizonDays: v<number>('appointments.booking_horizon_days'), noShowAfterMinutes: v<number>('appointments.no_show_after_minutes') };
  }

  private async guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (isExclusionViolation(e) && pgConstraint(e) === 'appointment_patient_overlap') {
        throw new ConflictException({ code: 'PATIENT_BUSY', message: 'This patient already has an appointment at that time' });
      }
      if (isExclusionViolation(e) && pgConstraint(e) === 'appointment_practitioner_overlap') {
        throw new ConflictException({ code: 'PRACTITIONER_BUSY', message: 'The practitioner already has an appointment at that time' });
      }
      rethrowDbGuard(e, DB_REFUSALS);
    }
  }

  private async siteOf(id: string): Promise<string | undefined> {
    return this.db.withTenant(async (tx) => (await tx.select({ siteId: appointment.siteId }).from(appointment).where(eq(appointment.id, id)).limit(1))[0]?.siteId);
  }

  // ---- slots ---------------------------------------------------------------------------------

  async slots(q: z.infer<typeof SlotsSchema>) {
    const r = await this.rules(q.siteId);
    const from = q.date ?? r.today;
    const to = addDays(from, q.days - 1);
    const now = Date.now();
    return this.db.withTenant(async (tx) => {
      const rows = await slotsFor(tx, { siteId: r.siteId, timezone: r.timezone, from, to, practitionerUserId: q.practitionerUserId });
      return {
        siteId: r.siteId,
        timezone: r.timezone,
        today: r.today,
        from,
        to,
        horizonDays: r.horizonDays,
        slots: rows.map((s) => {
          const beyondHorizon = daysBetween(r.today, todayIn(r.timezone, s.startsAt)) > r.horizonDays;
          const available = Math.max(0, s.capacity - s.booked);
          const past = s.startsAt.getTime() <= now;
          return { ...s, available, past, beyondHorizon, bookable: !past && !s.blocked && !s.busy && !beyondHorizon && available > 0 };
        }),
      };
    });
  }

  /** The slot of this practitioner starting exactly then, if the schedule has one. */
  private async slotAt(tx: Tx, r: { siteId: string; timezone: string }, practitionerUserId: string, startsAt: Date, excludeAppointmentId?: string): Promise<Slot | undefined> {
    const day = todayIn(r.timezone, startsAt);
    const rows = await slotsFor(tx, { siteId: r.siteId, timezone: r.timezone, from: day, to: day, practitionerUserId, excludeAppointmentId });
    return rows.find((s) => s.startsAt.getTime() === startsAt.getTime());
  }

  /** EX-002: the next free slots of the practitioner, to offer instead. */
  private async alternatives(tx: Tx, r: { siteId: string; timezone: string; today: string; horizonDays: number }, practitionerUserId: string, fromDay: string) {
    const now = Date.now();
    const rows = await slotsFor(tx, { siteId: r.siteId, timezone: r.timezone, from: fromDay, to: addDays(fromDay, 13), practitionerUserId });
    return rows.filter((s) => !s.blocked && !s.busy && s.booked < s.capacity && s.startsAt.getTime() > now && daysBetween(r.today, todayIn(r.timezone, s.startsAt)) <= (r as { horizonDays?: number }).horizonDays!).slice(0, 6).map((s) => ({ startsAt: s.startsAt, endsAt: s.endsAt, practitionerUserId: s.practitionerUserId }));
  }

  /** The lowest free seat of a slot, or null. */
  private async freeSeat(tx: Tx, practitionerUserId: string, startsAt: Date, capacity: number, excludeAppointmentId?: string): Promise<number | null> {
    const taken = await tx
      .select({ seat: appointment.seat })
      .from(appointment)
      .where(and(eq(appointment.practitionerUserId, practitionerUserId), eq(appointment.startsAt, startsAt), inArray(appointment.status, ['booked', 'confirmed', 'checked_in']), excludeAppointmentId ? ne(appointment.id, excludeAppointmentId) : undefined));
    const used = new Set(taken.map((t) => t.seat));
    for (let s = 1; s <= capacity; s++) if (!used.has(s)) return s;
    return null;
  }

  /** Every check a booking or a reschedule must pass for the target slot; returns slot + seat. */
  private async claim(tx: Tx, r: Awaited<ReturnType<AppointmentsService['rules']>>, practitionerUserId: string, startsAt: Date, excludeAppointmentId?: string) {
    if (startsAt.getTime() <= Date.now()) throw new ConflictException({ code: 'SLOT_PAST', message: 'This slot has already started' });
    const day = todayIn(r.timezone, startsAt);
    if (daysBetween(r.today, day) > r.horizonDays) throw new ConflictException({ code: 'BEYOND_HORIZON', message: `Appointments can be booked up to ${r.horizonDays} days ahead`, horizonDays: r.horizonDays });
    // The practitioner's schedule cannot change under a claim (leave, deactivation, capacity take
    // the exclusive lock); claims on one slot are serialized. The database's seat and overlap
    // constraints are the guarantee, the locks keep the answers exact.
    await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${`schedule:${practitionerUserId}`}))`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`slot:${practitionerUserId}:${startsAt.toISOString()}`}))`);
    const slot = await this.slotAt(tx, r, practitionerUserId, startsAt, excludeAppointmentId);
    const refuse = async (code: string, message: string) => new ConflictException({ code, message, alternatives: await this.alternatives(tx, r, practitionerUserId, day) });
    if (!slot) throw await refuse('SLOT_UNAVAILABLE', 'This time is not in the practitioner\'s schedule');
    if (slot.blocked) throw await refuse('PRACTITIONER_UNAVAILABLE', 'The practitioner is not available at that time');
    if (slot.busy) throw await refuse('PRACTITIONER_BUSY', 'The practitioner already has an appointment at that time');
    if (slot.booked >= slot.capacity) throw await refuse('SLOT_TAKEN', 'This slot is fully booked');
    const seat = await this.freeSeat(tx, practitionerUserId, startsAt, slot.capacity, excludeAppointmentId);
    if (seat === null) throw await refuse('SLOT_TAKEN', 'This slot is fully booked');
    return { slot, seat };
  }

  // ---- booking -------------------------------------------------------------------------------

  async book(dto: z.infer<typeof BookSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const r = await this.rules(dto.siteId);
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const [pt] = await tx.select({ id: patient.id, status: patient.status }).from(patient).where(eq(patient.id, dto.patientId)).for('share').limit(1);
        if (!pt) throw notFound('Patient');
        if (pt.status !== 'active') throw new ConflictException({ code: 'PATIENT_NOT_ACTIVE', message: 'Only an active patient can be booked' });
        if (!(await canSignEncounters(tx, dto.practitionerUserId))) throw new BadRequestException({ code: 'PRACTITIONER_INVALID', message: 'Choose an active practitioner who can sign encounters' });
        const { slot, seat } = await this.claim(tx, r, dto.practitionerUserId, dto.startsAt);
        const [row] = await tx
          .insert(appointment)
          .values({ organizationId: tenantId, siteId: r.siteId, patientId: dto.patientId, practitionerUserId: dto.practitionerUserId, sessionId: slot.sessionId, startsAt: slot.startsAt, endsAt: slot.endsAt, seat, status: 'booked', reason: dto.reason, channel: dto.channel, createdBy: p.userId, updatedBy: p.userId })
          .returning();
        await this.audit.record(tx, { action: 'appointment.booked', category: 'change', resourceType: 'appointment', resourceId: row!.id, newValue: { startsAt: row!.startsAt, practitionerUserId: row!.practitionerUserId, channel: row!.channel }, metadata: { patientId: dto.patientId } });
        return row!;
      }),
    );
  }

  private async lockOpen(tx: Tx, id: string, rowVersion: number) {
    const [a] = await tx.select().from(appointment).where(eq(appointment.id, id)).for('update').limit(1);
    if (!a) throw notFound('Appointment');
    if (!(OPEN as readonly string[]).includes(a.status)) throw new ConflictException({ code: 'APPOINTMENT_STATE', message: `This appointment is ${a.status.replace('_', ' ')}` , status: a.status });
    staleIf(a.rowVersion !== rowVersion);
    return a;
  }

  /** FR-APT-004: a recorded change (not a state) with its reason; the database writes the history. */
  async reschedule(id: string, dto: z.infer<typeof RescheduleSchema>) {
    const p = this.ctx.requirePrincipal();
    const r = await this.rules(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const a = await this.lockOpen(tx, id, dto.rowVersion);
        const [pt] = await tx.select({ status: patient.status }).from(patient).where(eq(patient.id, a.patientId)).for('share').limit(1);
        if (pt?.status !== 'active') throw new ConflictException({ code: 'PATIENT_NOT_ACTIVE', message: 'Only an active patient can be booked' });
        const practitionerUserId = dto.practitionerUserId ?? a.practitionerUserId;
        if (practitionerUserId === a.practitionerUserId && dto.startsAt.getTime() === a.startsAt.getTime()) throw new ConflictException({ code: 'RESCHEDULE_SAME', message: 'That is the current time of the appointment' });
        if (practitionerUserId !== a.practitionerUserId && !(await canSignEncounters(tx, practitionerUserId))) throw new BadRequestException({ code: 'PRACTITIONER_INVALID', message: 'Choose an active practitioner who can sign encounters' });
        const { slot, seat } = await this.claim(tx, r, practitionerUserId, dto.startsAt, a.id);
        const [after] = await tx
          .update(appointment)
          .set({ startsAt: slot.startsAt, endsAt: slot.endsAt, sessionId: slot.sessionId, seat, practitionerUserId, changeReason: dto.reason, rescheduleCount: a.rescheduleCount + 1, rowVersion: a.rowVersion + 1, updatedBy: p.userId })
          .where(eq(appointment.id, id))
          .returning();
        await this.audit.record(tx, { action: 'appointment.rescheduled', category: 'change', resourceType: 'appointment', resourceId: id, oldValue: { startsAt: a.startsAt, practitionerUserId: a.practitionerUserId }, newValue: { startsAt: after!.startsAt, practitionerUserId, reason: dto.reason }, metadata: { patientId: a.patientId } });
        return after!;
      }),
    );
  }

  async editReason(id: string, dto: z.infer<typeof ReasonEditSchema>) {
    const p = this.ctx.requirePrincipal();
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const a = await this.lockOpen(tx, id, dto.rowVersion);
        const [after] = await tx.update(appointment).set({ reason: dto.reason, rowVersion: a.rowVersion + 1, updatedBy: p.userId }).where(eq(appointment.id, id)).returning();
        await this.audit.record(tx, { action: 'appointment.reason_changed', category: 'change', resourceType: 'appointment', resourceId: id, oldValue: { reason: a.reason }, newValue: { reason: dto.reason }, metadata: { patientId: a.patientId } });
        return after!;
      }),
    );
  }

  async confirm(id: string, rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const a = await this.lockOpen(tx, id, rowVersion);
        if (a.status !== 'booked') throw new ConflictException({ code: 'APPOINTMENT_STATE', message: 'This appointment is already confirmed', status: a.status });
        const [after] = await tx.update(appointment).set({ status: 'confirmed', confirmedAt: new Date(), confirmedBy: p.userId, rowVersion: a.rowVersion + 1, updatedBy: p.userId }).where(eq(appointment.id, id)).returning();
        await this.audit.record(tx, { action: 'appointment.confirmed', category: 'change', resourceType: 'appointment', resourceId: id, oldValue: { status: a.status }, newValue: { status: 'confirmed' }, metadata: { patientId: a.patientId } });
        return after!;
      }),
    );
  }

  async cancel(id: string, dto: z.infer<typeof CancelSchema>) {
    const p = this.ctx.requirePrincipal();
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const a = await this.lockOpen(tx, id, dto.rowVersion);
        const [after] = await tx.update(appointment).set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: p.userId, cancelReason: dto.reason, rowVersion: a.rowVersion + 1, updatedBy: p.userId }).where(eq(appointment.id, id)).returning();
        await this.audit.record(tx, { action: 'appointment.cancelled', category: 'change', resourceType: 'appointment', resourceId: id, oldValue: { status: a.status, startsAt: a.startsAt }, newValue: { status: 'cancelled', reason: dto.reason }, metadata: { patientId: a.patientId } });
        return after!;
      }),
    );
  }

  /** FR-APT-010: absence is recorded, nothing is deleted, the seat is released. */
  async noShow(id: string, rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    const r = await this.rules(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const a = await this.lockOpen(tx, id, rowVersion);
        const allowedAt = a.startsAt.getTime() + r.noShowAfterMinutes * 60_000;
        if (Date.now() < allowedAt) throw new ConflictException({ code: 'NO_SHOW_TOO_EARLY', message: `A no-show can be recorded ${r.noShowAfterMinutes} minutes after the appointment starts`, allowedAt: new Date(allowedAt) });
        const [after] = await tx.update(appointment).set({ status: 'no_show', noShowAt: new Date(), noShowBy: p.userId, rowVersion: a.rowVersion + 1, updatedBy: p.userId }).where(eq(appointment.id, id)).returning();
        await this.audit.record(tx, { action: 'appointment.no_show', category: 'change', resourceType: 'appointment', resourceId: id, oldValue: { status: a.status }, newValue: { status: 'no_show' }, metadata: { patientId: a.patientId } });
        return after!;
      }),
    );
  }

  /** FR-APT-006: check-in, recorded once — on the appointment's day, into today's queue. */
  async checkIn(id: string, dto: z.infer<typeof CheckInSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const r = await this.rules(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const a = await this.lockOpen(tx, id, dto.rowVersion);
        if (todayIn(r.timezone, a.startsAt) !== r.today) throw new ConflictException({ code: 'CHECK_IN_NOT_TODAY', message: 'An appointment is checked in on its own day; reschedule it or register a walk-in' });
        const [pt] = await tx.select({ status: patient.status }).from(patient).where(eq(patient.id, a.patientId)).limit(1);
        if (pt?.status !== 'active') throw new ConflictException({ code: 'PATIENT_NOT_ACTIVE', message: 'Only an active patient can be checked in' });
        const n = await nextCounter(tx, tenantId, `queue:${a.siteId}`, r.today);
        const [t] = await tx
          .insert(queueTicket)
          .values({ organizationId: tenantId, siteId: a.siteId, serviceDate: r.today, number: n, label: String(n).padStart(3, '0'), patientId: a.patientId, practitionerUserId: a.practitionerUserId, kind: 'appointment', priority: dto.priority, reason: a.reason, status: 'waiting', createdBy: p.userId })
          .returning();
        const [after] = await tx.update(appointment).set({ status: 'checked_in', checkedInAt: new Date(), checkedInBy: p.userId, queueTicketId: t!.id, rowVersion: a.rowVersion + 1, updatedBy: p.userId }).where(eq(appointment.id, id)).returning();
        await this.audit.record(tx, { action: 'appointment.checked_in', category: 'change', resourceType: 'appointment', resourceId: id, oldValue: { status: a.status }, newValue: { status: 'checked_in', ticket: t!.label }, metadata: { patientId: a.patientId, queueTicketId: t!.id } });
        await this.audit.record(tx, { action: 'queue.checked_in', category: 'change', resourceType: 'queue_ticket', resourceId: t!.id, newValue: { label: t!.label, serviceDate: t!.serviceDate, priority: t!.priority, practitionerUserId: t!.practitionerUserId }, metadata: { patientId: a.patientId, kind: 'appointment', appointmentId: id } });
        return { appointment: after!, ticket: t! };
      }),
    );
  }

  // ---- read ----------------------------------------------------------------------------------

  async list(q: z.infer<typeof ListSchema>) {
    const p = this.ctx.requirePrincipal();
    const seesPatients = hasAny(p, 'patients.read', 'patients.read_limited');
    if (q.patientId && !seesPatients) throw new BadRequestException({ code: 'PATIENT_ACCESS', message: 'Listing a patient\'s appointments needs access to patients' });
    const r = await this.rules(q.siteId);
    const date = q.date ?? (q.patientId ? undefined : r.today);
    const statuses = q.status?.split(',').filter((s): s is AppointmentRow['status'] => (APPOINTMENT_STATUSES as readonly string[]).includes(s));
    return this.db.withTenant(async (tx) => {
      const where = [];
      if (date) where.push(eq(appointment.siteId, r.siteId), sql`("appointment"."starts_at" at time zone ${r.timezone})::date = ${date}::date`);
      if (q.patientId) where.push(eq(appointment.patientId, q.patientId));
      if (q.practitionerUserId) where.push(eq(appointment.practitionerUserId, q.practitionerUserId));
      if (statuses?.length) where.push(inArray(appointment.status, statuses));
      const rows = await tx
        .select({
          a: appointment,
          p: { id: patient.id, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName, sex: patient.sex, dateOfBirth: patient.dateOfBirth, phone: patient.phone, identityIncomplete: patient.identityIncomplete },
          practitionerName: appUser.displayName,
          ticket: { label: queueTicket.label, status: queueTicket.status, encounterId: queueTicket.encounterId },
          encounterStatus: encounter.status,
          onLeave: sql<boolean>`exists (select 1 from schedule_block b where b.practitioner_user_id = "appointment"."practitioner_user_id" and b.cancelled_at is null and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange("appointment"."starts_at", "appointment"."ends_at", '[)'))`,
        })
        .from(appointment)
        .innerJoin(patient, eq(patient.id, appointment.patientId))
        .innerJoin(appUser, eq(appUser.id, appointment.practitionerUserId))
        .leftJoin(queueTicket, eq(queueTicket.id, appointment.queueTicketId))
        .leftJoin(encounter, eq(encounter.id, queueTicket.encounterId))
        .where(and(...where))
        .orderBy(q.patientId && !date ? desc(appointment.startsAt) : asc(appointment.startsAt), asc(appointment.seat))
        .limit(q.limit);
      if (seesPatients) await logRead(this.audit, tx, 'appointment.list_viewed', 'appointment', undefined, { siteId: r.siteId, date: date ?? null, patientId: q.patientId ?? null, results: rows.length });
      return {
        siteId: r.siteId,
        timezone: r.timezone,
        today: r.today,
        date: date ?? null,
        appointments: rows.map((x) => ({
          ...x.a,
          ...(seesPatients ? {} : HIDDEN_REASONS),
          displayStatus: displayStatus(x.a.status, x.ticket?.status ?? null),
          patient: seesPatients ? { ...x.p, displayName: displayName(x.p) } : null,
          practitionerName: x.practitionerName,
          ticket: x.ticket?.label ? x.ticket : null,
          encounterStatus: x.encounterStatus,
          onLeave: (OPEN as readonly string[]).includes(x.a.status) && x.onLeave,
        })),
      };
    });
  }

  async get(id: string) {
    const p = this.ctx.requirePrincipal();
    const seesPatients = hasAny(p, 'patients.read', 'patients.read_limited');
    return this.db.withTenant(async (tx) => {
      const [x] = await tx
        .select({ a: appointment, p: { id: patient.id, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName, phone: patient.phone }, practitionerName: appUser.displayName, ticket: { id: queueTicket.id, label: queueTicket.label, status: queueTicket.status, encounterId: queueTicket.encounterId } })
        .from(appointment)
        .innerJoin(patient, eq(patient.id, appointment.patientId))
        .innerJoin(appUser, eq(appUser.id, appointment.practitionerUserId))
        .leftJoin(queueTicket, eq(queueTicket.id, appointment.queueTicketId))
        .where(eq(appointment.id, id))
        .limit(1);
      if (!x) throw notFound('Appointment');
      const events = await tx
        .select({ e: appointmentEvent, actorName: appUser.displayName })
        .from(appointmentEvent)
        .leftJoin(appUser, eq(appUser.id, appointmentEvent.actorUserId))
        .where(eq(appointmentEvent.appointmentId, id))
        .orderBy(asc(appointmentEvent.at));
      if (seesPatients) await logRead(this.audit, tx, 'appointment.viewed', 'appointment', id, { patientId: x.a.patientId });
      return {
        ...x.a,
        ...(seesPatients ? {} : HIDDEN_REASONS),
        displayStatus: displayStatus(x.a.status, x.ticket?.status ?? null),
        patient: seesPatients ? { ...x.p, displayName: displayName(x.p) } : null,
        practitionerName: x.practitionerName,
        ticket: x.ticket?.id ? x.ticket : null,
        events: events.map((r) => ({ ...r.e, reason: seesPatients ? r.e.reason : null, actorName: r.actorName })),
      };
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1/appointments')
export class AppointmentsController {
  constructor(@Inject(AppointmentsService) private readonly svc: AppointmentsService) {}

  @Get('slots')
  @RequirePermission('appointments.read')
  slots(@Query(new ZodValidationPipe(SlotsSchema)) q: z.infer<typeof SlotsSchema>) {
    return this.svc.slots(q);
  }

  @Get()
  @RequirePermission('appointments.read')
  list(@Query(new ZodValidationPipe(ListSchema)) q: z.infer<typeof ListSchema>) {
    return this.svc.list(q);
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('appointments.manage')
  book(@Body(new ZodValidationPipe(BookSchema)) dto: z.infer<typeof BookSchema>) {
    return this.svc.book(dto);
  }

  @Get(':id')
  @RequirePermission('appointments.read')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @RequirePermission('appointments.manage')
  reschedule(@Param('id', Id) id: string, @Body(new ZodValidationPipe(RescheduleSchema)) dto: z.infer<typeof RescheduleSchema>) {
    return this.svc.reschedule(id, dto);
  }

  @Post(':id/reason')
  @HttpCode(200)
  @RequirePermission('appointments.manage')
  editReason(@Param('id', Id) id: string, @Body(new ZodValidationPipe(ReasonEditSchema)) dto: z.infer<typeof ReasonEditSchema>) {
    return this.svc.editReason(id, dto);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission('appointments.manage')
  confirm(@Param('id', Id) id: string, @Body(new ZodValidationPipe(VersionSchema)) dto: { rowVersion: number }) {
    return this.svc.confirm(id, dto.rowVersion);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('appointments.manage')
  cancel(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CancelSchema)) dto: z.infer<typeof CancelSchema>) {
    return this.svc.cancel(id, dto);
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @RequirePermission('appointments.manage', 'queue.manage')
  noShow(@Param('id', Id) id: string, @Body(new ZodValidationPipe(VersionSchema)) dto: { rowVersion: number }) {
    return this.svc.noShow(id, dto.rowVersion);
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @RequirePermission('appointments.manage', 'queue.manage')
  checkIn(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CheckInSchema)) dto: z.infer<typeof CheckInSchema>) {
    return this.svc.checkIn(id, dto);
  }
}

