import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { ConfigService } from '../../configuration/config.service.js';
import { appointment, appUser, encounter, patient, queueTicket, QUEUE_STATUSES } from '../../db/schema.js';
import { TenantDb } from '../../db/tenant-db.js';
import { TenantContext } from '../../tenant/tenant-context.js';
import { CalendarDay } from '../../common/calendar.js';
import { canSignEncounters, displayName, logRead, nextCounter, notFound, resolveSite, rethrowDbGuard, siteTimeZone, todayIn } from '../clinical-common.js';

export const WalkInSchema = z.object({
  patientId: z.string().uuid(),
  practitionerUserId: z.string().uuid().optional().nullable(),
  priority: z.enum(['normal', 'urgent']).default('normal'),
  reason: z.string().trim().max(500).optional().nullable().transform((v) => (v ? v : null)),
  siteId: z.string().uuid().optional(),
});
const ListSchema = z.object({
  date: CalendarDay.optional(),
  siteId: z.string().uuid().optional(),
  status: z.string().max(200).optional(),
});
const statusesOf = (s?: string) => (s ? s.split(',').filter((x): x is (typeof QUEUE_STATUSES)[number] => (QUEUE_STATUSES as readonly string[]).includes(x)) : undefined);
const ReasonSchema = z.object({ reason: z.string().trim().min(1).max(500) });

const ALREADY = { queue_ticket_one_active: { code: 'ALREADY_IN_QUEUE', message: 'This patient is already waiting or being seen today' } };

/**
 * Walk-in queue (FR-APT-005…007, 012). Creating the ticket is the check-in, recorded once
 * (arrival time, number and patient are immutable in the database). Numbers restart per
 * site per service day, in the site's configured time zone.
 */
@Injectable()
export class QueueService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  /** Site + today's service date. The time zone is read before any transaction opens. */
  async siteDay(requested?: string, date?: string) {
    const p = this.ctx.requirePrincipal();
    const siteId = await this.db.withTenant((tx) => resolveSite(tx, p, requested));
    const configured = await this.config.get<string>('localization.timezone', { siteId });
    const tz = await this.db.withTenant((tx) => siteTimeZone(tx, siteId, configured));
    return { siteId, date: date ?? todayIn(tz), today: todayIn(tz) };
  }

  async list(q: z.infer<typeof ListSchema>) {
    const { siteId, date } = await this.siteDay(q.siteId, q.date);
    return this.db.withTenant(async (tx) => {
      const where = [eq(queueTicket.siteId, siteId), eq(queueTicket.serviceDate, date)];
      const statuses = statusesOf(q.status);
      if (statuses?.length) where.push(inArray(queueTicket.status, statuses));
      const rows = await tx
        .select({ t: queueTicket, p: { id: patient.id, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName, sex: patient.sex, dateOfBirth: patient.dateOfBirth, identityIncomplete: patient.identityIncomplete }, practitionerName: appUser.displayName, encounterStatus: encounter.status, appointmentId: appointment.id, appointmentStartsAt: appointment.startsAt })
        .from(queueTicket)
        .innerJoin(patient, eq(patient.id, queueTicket.patientId))
        .leftJoin(appUser, eq(appUser.id, queueTicket.practitionerUserId))
        .leftJoin(encounter, eq(encounter.id, queueTicket.encounterId))
        .leftJoin(appointment, eq(appointment.queueTicketId, queueTicket.id))
        .where(and(...where))
        // Urgent first, then by arrival.
        .orderBy(sql`case when ${queueTicket.status} in ('waiting','called') and ${queueTicket.priority} = 'urgent' then 0 else 1 end`, asc(queueTicket.number));
      // The board shows names and visit reasons: a read of patient data (G-6).
      await logRead(this.audit, tx, 'queue.viewed', 'queue', undefined, { siteId, date, results: rows.length });
      return {
        siteId,
        date,
        tickets: rows.map((r) => ({
          ...r.t,
          patient: { ...r.p, displayName: displayName(r.p) },
          practitionerName: r.practitionerName,
          encounterStatus: r.encounterStatus,
          appointment: r.appointmentId ? { id: r.appointmentId, startsAt: r.appointmentStartsAt } : null,
        })),
      };
    });
  }

  async walkIn(dto: z.infer<typeof WalkInSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const { siteId, today } = await this.siteDay(dto.siteId);
    try {
      return await this.db.withTenant(async (tx) => {
        const [pt] = await tx.select({ id: patient.id, status: patient.status }).from(patient).where(eq(patient.id, dto.patientId)).limit(1);
        if (!pt) throw notFound('Patient');
        if (pt.status !== 'active') throw new ConflictException({ code: 'PATIENT_NOT_ACTIVE', message: 'Only an active patient can be checked in' });
        if (dto.practitionerUserId && !(await canSignEncounters(tx, dto.practitionerUserId))) {
          throw new BadRequestException({ code: 'PRACTITIONER_INVALID', message: 'Choose an active practitioner who can sign encounters' });
        }
        const n = await nextCounter(tx, tenantId, `queue:${siteId}`, today);
        const [t] = await tx
          .insert(queueTicket)
          .values({ organizationId: tenantId, siteId, serviceDate: today, number: n, label: String(n).padStart(3, '0'), patientId: dto.patientId, practitionerUserId: dto.practitionerUserId ?? null, kind: 'walk_in', priority: dto.priority, reason: dto.reason, status: 'waiting', createdBy: p.userId })
          .returning();
        await this.audit.record(tx, { action: 'queue.checked_in', category: 'change', resourceType: 'queue_ticket', resourceId: t!.id, newValue: { label: t!.label, serviceDate: t!.serviceDate, priority: t!.priority, practitionerUserId: t!.practitionerUserId }, metadata: { patientId: dto.patientId, kind: 'walk_in' } });
        return t!;
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, ALREADY);
    }
  }

  private async transition(id: string, from: string[], to: 'called' | 'cancelled' | 'no_show', extra: Record<string, unknown> = {}) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [t] = await tx.select().from(queueTicket).where(eq(queueTicket.id, id)).for('update').limit(1);
      if (!t) throw notFound('Queue ticket');
      if (!from.includes(t.status)) throw new ConflictException({ code: 'QUEUE_STATE', message: `A ${t.status} ticket cannot become ${to}` });
      const set = to === 'called' ? { status: to, calledAt: new Date(), calledBy: p.userId } : { status: to, completedAt: new Date(), ...extra };
      const [after] = await tx.update(queueTicket).set(set).where(eq(queueTicket.id, id)).returning();
      await this.audit.record(tx, { action: `queue.${to}`, category: 'change', resourceType: 'queue_ticket', resourceId: id, oldValue: { status: t.status }, newValue: { status: to, ...extra }, metadata: { patientId: t.patientId } });
      return after!;
    });
  }

  call(id: string) {
    return this.transition(id, ['waiting', 'called'], 'called');
  }
  cancel(id: string, reason: string) {
    return this.transition(id, ['waiting', 'called'], 'cancelled', { cancelReason: reason });
  }
  noShow(id: string) {
    return this.transition(id, ['waiting', 'called'], 'no_show');
  }
}

@Controller('v1/queue')
export class QueueController {
  constructor(@Inject(QueueService) private readonly svc: QueueService) {}

  @Get()
  // The board names patients: for the front desk and clinical staff, not for aggregate-only roles (RBAC-02).
  @RequirePermission('queue.manage', 'clinical.read')
  list(@Query(new ZodValidationPipe(ListSchema)) q: z.infer<typeof ListSchema>) {
    return this.svc.list(q);
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('queue.manage')
  walkIn(@Body(new ZodValidationPipe(WalkInSchema)) dto: z.infer<typeof WalkInSchema>) {
    return this.svc.walkIn(dto);
  }

  @Post(':id/call')
  @HttpCode(200)
  @RequirePermission('queue.manage', 'clinical.write')
  call(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string) {
    return this.svc.call(id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('queue.manage')
  cancel(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string, @Body(new ZodValidationPipe(ReasonSchema)) dto: { reason: string }) {
    return this.svc.cancel(id, dto.reason);
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @RequirePermission('queue.manage')
  noShow(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string) {
    return this.svc.noShow(id);
  }
}
