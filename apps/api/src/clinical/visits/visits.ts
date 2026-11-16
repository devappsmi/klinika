import { Controller, Get, Inject, Injectable, Param, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { balancesOf } from '../../billing/balances.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { appUser, encounter, encounterAddendum, encounterDiagnosis, encounterVersion, ENCOUNTER_STATUSES, invoice, patient, prescription, prescriptionItem, queueTicket, site } from '../../db/schema.js';
import { TenantDb } from '../../db/tenant-db.js';
import { dispenseSummary, siteToday } from '../../pharmacy/pharmacy-common.js';
import { TenantContext } from '../../tenant/tenant-context.js';
import { displayName, logRead, notFound, resolveSite } from '../clinical-common.js';
import { patientMatch } from '../patients/patients.service.js';

const DateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v); // 2026-02-30 and 2026-13-01 are not days
  }, 'not a calendar date')
  .refine((v) => v >= '1900-01-01' && v <= '2999-12-31', 'out of range'); // a visit register has no year 0, and PostgreSQL refuses it

/** `status=draft,finalized` → ['draft', 'finalized'], each one a real encounter status. */
const StatusList = z
  .string()
  .optional()
  .transform((v) => [...new Set(v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [])])
  .pipe(z.array(z.enum(ENCOUNTER_STATUSES)).max(ENCOUNTER_STATUSES.length));

export const VisitListQuery = z
  .object({
    /** One box: the patient (name, MRN, identifier, phone, date of birth), the practitioner, the complaint or a diagnosis. */
    q: z.string().trim().max(100).refine((v) => !v.includes('\u0000'), 'not text').optional().transform((v) => v || undefined),
    patientId: z.string().uuid().optional(),
    siteId: z.string().uuid().optional(),
    /** Presets, judged by the clinic's calendar day (the default site's). `from`/`to` win over a preset. */
    period: z.enum(['today', '7d', '30d', 'month', 'all']).optional(),
    from: DateStr.optional(),
    to: DateStr.optional(),
    status: StatusList,
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((d) => !d.from || !d.to || d.from <= d.to, { message: 'from must not be after to', path: ['from'] });
export type VisitListQueryDto = z.infer<typeof VisitListQuery>;

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** A LIKE pattern for user text: `%`, `_` and `\` are literal. */
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Visit register: who came, when, to whom, and where each visit stands — across patients, searchable, by period, by
 * status, or for one patient. Reading is for people who may read clinical records (`clinical.read`): the rows carry the
 * chief complaint and the primary diagnosis. The record itself stays on the consultation screen.
 */
@Injectable()
export class VisitsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(q: VisitListQueryDto) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      // Sites the caller works at (null = all of the clinic's). Always an explicit list, so the (organization, site, started_at)
      // index serves the query; nobody assigned to a site sees no visits.
      const sites = (await tx.select({ id: site.id }).from(site)).map((x) => x.id);
      const visible = p.siteIds === null ? sites : sites.filter((x) => p.siteIds!.includes(x));
      const empty = visible.length === 0;
      const where: (SQL | undefined)[] = [];
      if (!empty) where.push(inArray(encounter.siteId, visible));
      if (q.siteId) where.push(eq(encounter.siteId, await resolveSite(tx, p, q.siteId)));

      let who: { id: string; mrn: string; displayName: string } | null = null;
      if (q.patientId) {
        const [pt] = await tx.select({ id: patient.id, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName }).from(patient).where(eq(patient.id, q.patientId)).limit(1);
        if (!pt) throw notFound('Patient');
        who = { id: pt.id, mrn: pt.mrn, displayName: displayName(pt) };
        where.push(eq(encounter.patientId, q.patientId));
      }

      // The period, as calendar days. A preset counts "today" by the default site's clock; each visit's own day is judged
      // by ITS site's time zone (the database's rule, `app.site_timezone`).
      let from = q.from;
      let to = q.to;
      let today: string | null = null;
      if (!empty && (q.period && q.period !== 'all') && !from && !to) {
        today = (await siteToday(tx, await resolveSite(tx, p))).today;
        if (q.period === 'today') [from, to] = [today, today];
        if (q.period === '7d') [from, to] = [addDays(today, -6), today];
        if (q.period === '30d') [from, to] = [addDays(today, -29), today];
        if (q.period === 'month') [from, to] = [`${today.slice(0, 8)}01`, today];
      }
      const visitDay = sql`(${encounter.startedAt} at time zone app.site_timezone(${encounter.siteId}))::date`;
      // The exact test is the visit's own calendar day. A coarse range on started_at goes with it so the index can be used: no
      // site's zone is more than a day from UTC, so every visit of the days asked lies inside [from − 1 day, to + 2 days) UTC.
      if (from) {
        where.push(sql`${encounter.startedAt} >= ((${from}::date - 1)::timestamp at time zone 'UTC')`);
        where.push(sql`${visitDay} >= ${from}::date`);
      }
      if (to) {
        where.push(sql`${encounter.startedAt} < ((${to}::date + 2)::timestamp at time zone 'UTC')`);
        where.push(sql`${visitDay} <= ${to}::date`);
      }
      if (q.status.length) where.push(inArray(encounter.status, q.status));
      if (q.q) {
        const like = likePattern(q.q);
        where.push(sql`(
          ${patientMatch(q.q)}
          OR ${appUser.displayName} ilike ${like} escape '\\'
          OR ${encounter.chiefComplaint} ilike ${like} escape '\\'
          OR exists (select 1 from encounter_diagnosis d where d.encounter_id = ${encounter.id} and (d.display ilike ${like} escape '\\' or d.code ilike ${like} escape '\\'))
        )`);
      }
      const filter = and(...where);

      const [agg] = empty
        ? [{ total: 0, patients: 0 }]
        : await tx
            .select({ total: sql<number>`count(*)::int`, patients: sql<number>`count(distinct ${encounter.patientId})::int` })
            .from(encounter)
            .innerJoin(patient, eq(patient.id, encounter.patientId))
            .innerJoin(appUser, eq(appUser.id, encounter.practitionerUserId))
            .where(filter);
      const rows = empty
        ? []
        : await tx
            .select({
              id: encounter.id,
              status: encounter.status,
              version: encounter.version,
              startedAt: encounter.startedAt,
              finalizedAt: encounter.finalizedAt,
              closedAt: encounter.closedAt,
              cancelledAt: encounter.cancelledAt,
              chiefComplaint: encounter.chiefComplaint,
              primaryDiagnosis: sql<string | null>`(select coalesce(d.code || ' ' || d.display, d.display) from encounter_diagnosis d where d.encounter_id = ${encounter.id} and d.rank = 'primary' limit 1)`,
              patientId: patient.id,
              mrn: patient.mrn,
              givenName: patient.givenName,
              familyName: patient.familyName,
              sex: patient.sex,
              dateOfBirth: patient.dateOfBirth,
              practitionerName: appUser.displayName,
              siteId: site.id,
              siteName: site.name,
              queueLabel: queueTicket.label,
            })
            .from(encounter)
            .innerJoin(patient, eq(patient.id, encounter.patientId))
            .innerJoin(appUser, eq(appUser.id, encounter.practitionerUserId))
            .innerJoin(site, eq(site.id, encounter.siteId))
            .leftJoin(queueTicket, eq(queueTicket.id, encounter.queueTicketId))
            .where(filter)
            .orderBy(desc(encounter.startedAt), desc(encounter.id))
            .limit(q.pageSize)
            .offset((q.page - 1) * q.pageSize);

      // Metadata only: what kind of read, how much, which filters were used — never the search text (a name) itself.
      // One patient's list is a read of that patient's visits (as the patient page's tab is): the patient is the resource.
      await logRead(this.audit, tx, 'visit.list_viewed', q.patientId ? 'patient' : 'encounter', q.patientId, { results: rows.length, total: agg!.total, page: q.page, filters: { query: Boolean(q.q), patient: Boolean(q.patientId), period: Boolean(from || to), statuses: q.status.length } });
      return {
        total: agg!.total,
        patients: agg!.patients,
        page: q.page,
        pageSize: q.pageSize,
        patient: who,
        range: from || to ? { from: from ?? null, to: to ?? null } : null,
        today,
        rows: rows.map(({ givenName, familyName, ...r }) => ({ ...r, patientName: displayName({ givenName, familyName, mrn: r.mrn }) })),
      };
    });
  }

  /** One visit with where it stands: the timeline, the diagnoses, the prescriptions, the invoice. Not the record's text. */
  async get(id: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [e] = await tx.select().from(encounter).where(eq(encounter.id, id)).limit(1);
      if (!e || (p.siteIds !== null && !p.siteIds.includes(e.siteId))) throw notFound('Visit');
      const [pt] = await tx.select().from(patient).where(eq(patient.id, e.patientId)).limit(1);
      const [s] = await tx.select({ name: site.name }).from(site).where(eq(site.id, e.siteId)).limit(1);
      const ticket = e.queueTicketId
        ? (await tx.select({ label: queueTicket.label, kind: queueTicket.kind, status: queueTicket.status, arrivedAt: queueTicket.arrivedAt, calledAt: queueTicket.calledAt, completedAt: queueTicket.completedAt }).from(queueTicket).where(eq(queueTicket.id, e.queueTicketId)).limit(1))[0] ?? null
        : null;
      const diagnoses = await tx.select({ code: encounterDiagnosis.code, display: encounterDiagnosis.display, rank: encounterDiagnosis.rank, certainty: encounterDiagnosis.certainty }).from(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, id)).orderBy(sql`case when ${encounterDiagnosis.rank} = 'primary' then 0 else 1 end`, asc(encounterDiagnosis.createdAt));
      const versions = await tx.select({ version: encounterVersion.version, kind: encounterVersion.kind, signedBy: encounterVersion.signedBy, signedAt: encounterVersion.signedAt }).from(encounterVersion).where(eq(encounterVersion.encounterId, id)).orderBy(asc(encounterVersion.version));
      const addenda = await tx.select({ id: encounterAddendum.id, authorUserId: encounterAddendum.authorUserId, createdAt: encounterAddendum.createdAt, prescriptionId: encounterAddendum.prescriptionId }).from(encounterAddendum).where(eq(encounterAddendum.encounterId, id)).orderBy(asc(encounterAddendum.createdAt));
      const rxs = await tx.select({ id: prescription.id, number: prescription.number, status: prescription.status, supplementary: prescription.supplementary }).from(prescription).where(eq(prescription.encounterId, id)).orderBy(asc(prescription.createdAt));
      const lineCounts = rxs.length ? await tx.select({ prescriptionId: prescriptionItem.prescriptionId, n: sql<number>`count(*)::int` }).from(prescriptionItem).where(inArray(prescriptionItem.prescriptionId, rxs.map((r) => r.id))).groupBy(prescriptionItem.prescriptionId) : [];
      const dispensing = await dispenseSummary(tx, rxs);

      const peopleIds = [...new Set([e.practitionerUserId, ...(e.finalizedBy ? [e.finalizedBy] : []), ...versions.map((v) => v.signedBy), ...addenda.map((a) => a.authorUserId)])];
      const people = await tx.select({ id: appUser.id, name: appUser.displayName }).from(appUser).where(inArray(appUser.id, peopleIds));
      const nameOf = (uid: string | null) => people.find((x) => x.id === uid)?.name ?? null;

      // Billing is another permission: without it the visit simply has no invoice section.
      let inv: Record<string, unknown> | null = null;
      if (p.permissions.has('billing.invoice.read')) {
        const [i] = await tx.select({ id: invoice.id, number: invoice.number, status: invoice.status, totalMinor: invoice.totalMinor, currency: invoice.currency, currencyDecimals: invoice.currencyDecimals, finalizedAt: invoice.finalizedAt }).from(invoice).where(eq(invoice.encounterId, id)).orderBy(sql`(${invoice.status} = 'void')`, desc(invoice.createdAt)).limit(1);
        if (i) {
          const b = await balancesOf(tx, i.id);
          inv = { ...i, paidMinor: b.patientPaidMinor + b.payerPaidMinor, balanceMinor: b.balanceMinor };
        }
      }

      await logRead(this.audit, tx, 'visit.viewed', 'encounter', id, { patientId: e.patientId, status: e.status });
      return {
        visit: {
          id: e.id,
          status: e.status,
          version: e.version,
          siteName: s?.name ?? null,
          practitionerName: nameOf(e.practitionerUserId),
          chiefComplaint: e.chiefComplaint,
          startedAt: e.startedAt,
          finalizedAt: e.finalizedAt,
          finalizedByName: nameOf(e.finalizedBy),
          closedAt: e.closedAt,
          cancelledAt: e.cancelledAt,
          cancelReason: e.cancelReason,
        },
        patient: pt ? { id: pt.id, mrn: pt.mrn, displayName: displayName(pt), sex: pt.sex, dateOfBirth: pt.dateOfBirth } : null,
        queue: ticket,
        diagnoses,
        versions: versions.map((v) => ({ version: v.version, kind: v.kind, signedAt: v.signedAt, signedByName: nameOf(v.signedBy) })),
        addenda: addenda.map((a) => ({ id: a.id, createdAt: a.createdAt, authorName: nameOf(a.authorUserId), supplementaryPrescriptionId: a.prescriptionId })),
        prescriptions: rxs.map((r) => ({ id: r.id, number: r.number, status: r.status, supplementary: r.supplementary, items: lineCounts.find((c) => c.prescriptionId === r.id)?.n ?? 0, dispenseStatus: dispensing.get(r.id)?.dispenseStatus ?? r.status })),
        invoice: inv,
      };
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class VisitsController {
  constructor(@Inject(VisitsService) private readonly svc: VisitsService) {}

  @Get('visits')
  @RequirePermission('clinical.read')
  list(@Query(new ZodValidationPipe(VisitListQuery)) q: VisitListQueryDto) {
    return this.svc.list(q);
  }

  @Get('visits/:id')
  @RequirePermission('clinical.read')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }
}
