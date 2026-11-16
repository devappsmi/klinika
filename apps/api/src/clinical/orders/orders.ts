import { createHash } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import {
  appUser,
  diagnosticAttachment,
  diagnosticOrder,
  diagnosticResult,
  diagnosticTest,
  diagnosticTestAnalyte,
  encounter,
  ORDER_STATUSES,
  partnerLab,
  patient,
  type DiagnosticOrderRow,
  type ResultFlag,
} from '../../db/schema.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { OptText } from '../../pharmacy/pharmacy-common.js';
import { TenantContext, type Principal } from '../../tenant/tenant-context.js';
import { displayName, logRead, nextCounter, notFound, rethrowDbGuard, visibleSiteIds } from '../clinical-common.js';
import { patientMatch } from '../patients/patients.service.js';
import { Decimal } from './diagnostic-catalog.js';

/** A report from an outside laboratory is a PDF of at most this size (the database refuses more). */
export const MAX_REPORT_BYTES = 5 * 1024 * 1024;
/** A visit takes new orders while it is in progress or signed (the database holds the same rule). */
const ORDERABLE_VISIT = ['in_progress', 'finalized', 'amended'];
const OPEN = ['ordered', 'in_progress'];

const CreateOrdersSchema = z
  .object({
    // Ids are compared as text with what the database returns (lower case), so a client's upper-case uuid is folded first.
    testIds: z.array(z.string().uuid().transform((v) => v.toLowerCase())).min(1).max(20),
    destination: z.enum(['internal', 'partner']).default('internal'),
    partnerLabId: z.string().uuid().transform((v) => v.toLowerCase()).optional().nullable().transform((v) => v ?? null),
    note: OptText(500),
  })
  .refine((d) => new Set(d.testIds).size === d.testIds.length, { message: 'A test is ordered once', path: ['testIds'] })
  .refine((d) => (d.destination === 'partner') === (d.partnerLabId !== null), { message: 'Name the partner lab for an order sent to one, and only then', path: ['partnerLabId'] });

const LineSchema = z
  .object({
    analyteId: z.string().uuid().optional().nullable().transform((v) => v ?? null),
    /** Needed when the line is not one of the test's measures (a radiology finding, an extra value). */
    name: z.string().trim().min(1).max(200).optional(),
    valueNumeric: Decimal.optional().nullable().transform((v) => v ?? null),
    valueText: OptText(4000),
    /** Only for a line without a measure of its own: the unit as reported. */
    unit: OptText(30),
    /** For a line without a numeric value and a range to judge by: the one who reports says whether it is abnormal. */
    abnormal: z.boolean().optional(),
  })
  .refine((l) => l.analyteId !== null || !!l.name, { message: 'Name the measure, or choose one of the test', path: ['name'] })
  .refine((l) => l.valueNumeric !== null || !!l.valueText, { message: 'A result has a number or a text', path: ['valueNumeric'] });
const RecordResultsSchema = z
  .object({ lines: z.array(LineSchema).max(100).default([]) })
  .refine((d) => { const ids = d.lines.map((l) => l.analyteId).filter(Boolean); return new Set(ids).size === ids.length; }, { message: 'A measure is reported once', path: ['lines'] });
const CancelSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const AttachQuery = z.object({
  fileName: z.string().trim().min(1).max(255).transform((n) => n.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f"]/g, '').trim() || 'report.pdf'),
  markResulted: z.enum(['true', 'false']).default('false'),
});
const StatusList = z
  .string()
  .optional()
  .transform((v) => [...new Set(v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [])])
  .pipe(z.array(z.enum(ORDER_STATUSES)).max(ORDER_STATUSES.length));
const ListQuery = z.object({
  q: z.string().trim().max(100).refine((v) => !v.includes('\u0000'), 'not text').optional().transform((v) => v || undefined),
  status: StatusList,
  /** Results that are in but not yet marked as read. */
  unread: z.enum(['true', 'false']).default('false'),
  patientId: z.string().uuid().optional(),
  encounterId: z.string().uuid().optional(),
  category: z.enum(['laboratory', 'radiology']).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const num = (v: string | null) => (v === null ? null : Number(v));
const ATTACHMENT_ONCE = { diagnostic_attachment_once_uq: { code: 'DUPLICATE_ATTACHMENT', message: 'This report is attached to the order already' } };

/** The flag of a result: a number is judged against its reference range; anything else is as the reporter says. */
export function flagFor(value: number | null, low: number | null, high: number | null, abnormal: boolean | undefined): ResultFlag | null {
  if (value !== null && (low !== null || high !== null)) {
    if (low !== null && value < low) return 'low';
    if (high !== null && value > high) return 'high';
    return 'normal';
  }
  if (abnormal === true) return 'abnormal';
  if (abnormal === false) return 'normal';
  return null;
}

/**
 * Orders and results of diagnostic tests (FR-ORD-001, 003…008). A doctor orders tests from a visit — one order per test, to the
 * clinic's own laboratory or to a partner lab. An order goes ordered → in progress → resulted, or is cancelled with a reason.
 * Results are structured lines (value, unit, reference range, flag) or an outside report as a PDF kept in the database; both
 * are append-only. A doctor marks a result as read, once. The database holds the same rules (migration 0017).
 */
@Injectable()
export class OrdersService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // ---- reading --------------------------------------------------------------------------------

  /** Counts per order: result lines, those flagged out of range, attached reports. */
  private async counts(tx: Tx, ids: string[]) {
    const out = new Map<string, { lines: number; flagged: number; reports: number }>(ids.map((id) => [id, { lines: 0, flagged: 0, reports: 0 }]));
    if (!ids.length) return out;
    const lines = await tx
      .select({ orderId: diagnosticResult.orderId, n: sql<number>`count(*)::int`, flagged: sql<number>`count(*) filter (where ${diagnosticResult.flag} in ('low', 'high', 'abnormal'))::int` })
      .from(diagnosticResult)
      .where(inArray(diagnosticResult.orderId, ids))
      .groupBy(diagnosticResult.orderId);
    for (const r of lines) Object.assign(out.get(r.orderId)!, { lines: r.n, flagged: r.flagged });
    const reports = await tx.select({ orderId: diagnosticAttachment.orderId, n: sql<number>`count(*)::int` }).from(diagnosticAttachment).where(inArray(diagnosticAttachment.orderId, ids)).groupBy(diagnosticAttachment.orderId);
    for (const r of reports) out.get(r.orderId)!.reports = r.n;
    return out;
  }

  private summary(o: DiagnosticOrderRow, c: { lines: number; flagged: number; reports: number } | undefined) {
    return {
      id: o.id,
      number: o.number,
      status: o.status,
      category: o.category,
      testCode: o.testCode,
      testName: o.testName,
      destination: o.destination,
      partnerLabName: o.partnerLabName,
      encounterId: o.encounterId,
      patientId: o.patientId,
      orderedAt: o.orderedAt,
      resultedAt: o.resultedAt,
      acknowledgedAt: o.acknowledgedAt,
      /** The result is in and nobody has marked it as read yet. */
      unread: o.status === 'resulted' && o.acknowledgedAt === null,
      lineCount: c?.lines ?? 0,
      flaggedCount: c?.flagged ?? 0,
      reportCount: c?.reports ?? 0,
    };
  }

  /** The order, if it is at a site the caller works at; otherwise it is simply not there. */
  private async visibleOrder(tx: Tx, p: Principal, id: string, lock = false) {
    const q = tx.select().from(diagnosticOrder).where(eq(diagnosticOrder.id, id)).limit(1);
    const [o] = lock ? await q.for('update') : await q;
    if (!o || !(await visibleSiteIds(tx, p)).includes(o.siteId)) throw notFound('Order');
    return o;
  }

  async forEncounter(encounterId: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [e] = await tx.select({ id: encounter.id, siteId: encounter.siteId, patientId: encounter.patientId }).from(encounter).where(eq(encounter.id, encounterId)).limit(1);
      if (!e || !(await visibleSiteIds(tx, p)).includes(e.siteId)) throw notFound('Encounter');
      const rows = await tx.select().from(diagnosticOrder).where(eq(diagnosticOrder.encounterId, encounterId)).orderBy(asc(diagnosticOrder.orderedAt), asc(diagnosticOrder.number));
      const counts = await this.counts(tx, rows.map((r) => r.id));
      await logRead(this.audit, tx, 'encounter.orders_viewed', 'encounter', encounterId, { patientId: e.patientId, results: rows.length });
      return rows.map((r) => this.summary(r, counts.get(r.id)));
    });
  }

  async list(q: z.infer<typeof ListQuery>) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const sites = await visibleSiteIds(tx, p);
      if (!sites.length) return { total: 0, page: q.page, pageSize: q.pageSize, unreadTotal: 0, rows: [] };
      const where: (SQL | undefined)[] = [inArray(diagnosticOrder.siteId, sites)];
      if (q.status.length) where.push(inArray(diagnosticOrder.status, q.status));
      if (q.unread === 'true') where.push(sql`${diagnosticOrder.status} = 'resulted' and ${diagnosticOrder.acknowledgedAt} is null`);
      if (q.patientId) where.push(eq(diagnosticOrder.patientId, q.patientId));
      if (q.encounterId) where.push(eq(diagnosticOrder.encounterId, q.encounterId));
      if (q.category) where.push(eq(diagnosticOrder.category, q.category));
      if (q.q) {
        const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        where.push(sql`(${patientMatch(q.q)} OR ${diagnosticOrder.testName} ilike ${like} escape '\\' OR ${diagnosticOrder.number} ilike ${like} escape '\\')`);
      }
      const filter = and(...where);
      const [agg] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(diagnosticOrder)
        .innerJoin(patient, eq(patient.id, diagnosticOrder.patientId))
        .where(filter);
      const [unread] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(diagnosticOrder)
        .where(and(inArray(diagnosticOrder.siteId, sites), sql`${diagnosticOrder.status} = 'resulted' and ${diagnosticOrder.acknowledgedAt} is null`));
      const rows = await tx
        .select({ o: diagnosticOrder, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName, orderedByName: appUser.displayName })
        .from(diagnosticOrder)
        .innerJoin(patient, eq(patient.id, diagnosticOrder.patientId))
        .innerJoin(appUser, eq(appUser.id, diagnosticOrder.orderedBy))
        .where(filter)
        // Results waiting to be read first, then newest.
        .orderBy(sql`(${diagnosticOrder.status} = 'resulted' and ${diagnosticOrder.acknowledgedAt} is null) desc`, desc(diagnosticOrder.orderedAt), desc(diagnosticOrder.id))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      const counts = await this.counts(tx, rows.map((r) => r.o.id));
      // Metadata only: how much, and which filters — never the search text.
      await logRead(this.audit, tx, 'order.worklist_viewed', q.patientId ? 'patient' : 'diagnostic_order', q.patientId, { results: rows.length, total: agg!.total, page: q.page, filters: { query: Boolean(q.q), statuses: q.status.length, unread: q.unread === 'true', patient: Boolean(q.patientId) } });
      return {
        total: agg!.total,
        unreadTotal: unread!.n,
        page: q.page,
        pageSize: q.pageSize,
        rows: rows.map((r) => ({ ...this.summary(r.o, counts.get(r.o.id)), mrn: r.mrn, patientName: displayName({ givenName: r.givenName, familyName: r.familyName, mrn: r.mrn }), orderedByName: r.orderedByName })),
      };
    });
  }

  async get(id: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const o = await this.visibleOrder(tx, p, id);
      const [pt] = await tx.select().from(patient).where(eq(patient.id, o.patientId)).limit(1);
      const results = await tx.select().from(diagnosticResult).where(eq(diagnosticResult.orderId, id)).orderBy(asc(diagnosticResult.sort), asc(diagnosticResult.createdAt));
      const reports = await tx
        .select({ id: diagnosticAttachment.id, fileName: diagnosticAttachment.fileName, sizeBytes: diagnosticAttachment.sizeBytes, sha256: diagnosticAttachment.sha256, uploadedBy: diagnosticAttachment.uploadedBy, uploadedAt: diagnosticAttachment.uploadedAt })
        .from(diagnosticAttachment)
        .where(eq(diagnosticAttachment.orderId, id))
        .orderBy(asc(diagnosticAttachment.uploadedAt));
      // The measures a result is entered against: only while the order is open.
      const analytes = OPEN.includes(o.status) ? await tx.select().from(diagnosticTestAnalyte).where(and(eq(diagnosticTestAnalyte.testId, o.testId), eq(diagnosticTestAnalyte.active, true))).orderBy(asc(diagnosticTestAnalyte.sort)) : [];
      const ids = [...new Set([o.orderedBy, o.inProgressBy, o.resultedBy, o.cancelledBy, o.acknowledgedBy, ...reports.map((r) => r.uploadedBy)].filter((x): x is string => !!x))];
      const people = await tx.select({ id: appUser.id, name: appUser.displayName }).from(appUser).where(inArray(appUser.id, ids));
      const nameOf = (uid: string | null) => people.find((x) => x.id === uid)?.name ?? null;
      await logRead(this.audit, tx, 'order.viewed', 'diagnostic_order', id, { patientId: o.patientId, status: o.status });
      const counts = await this.counts(tx, [id]);
      return {
        order: {
          ...this.summary(o, counts.get(id)),
          testLoinc: o.testLoinc,
          note: o.note,
          cancelReason: o.cancelReason,
          inProgressAt: o.inProgressAt,
          cancelledAt: o.cancelledAt,
          orderedByName: nameOf(o.orderedBy),
          inProgressByName: nameOf(o.inProgressBy),
          resultedByName: nameOf(o.resultedBy),
          cancelledByName: nameOf(o.cancelledBy),
          acknowledgedByName: nameOf(o.acknowledgedBy),
        },
        patient: pt ? { id: pt.id, mrn: pt.mrn, displayName: displayName(pt), sex: pt.sex, dateOfBirth: pt.dateOfBirth } : null,
        results: results.map((r) => ({ id: r.id, analyteId: r.analyteId, name: r.name, loincCode: r.loincCode, valueNumeric: num(r.valueNumeric), valueText: r.valueText, unit: r.unit, refLow: num(r.refLow), refHigh: num(r.refHigh), refText: r.refText, flag: r.flag })),
        reports: reports.map((r) => ({ id: r.id, fileName: r.fileName, sizeBytes: r.sizeBytes, sha256: r.sha256, uploadedAt: r.uploadedAt, uploadedByName: nameOf(r.uploadedBy) })),
        analytes: analytes.map((a) => ({ id: a.id, name: a.name, loincCode: a.loincCode, unit: a.unit, refLow: num(a.refLow), refHigh: num(a.refHigh), refText: a.refText })),
      };
    });
  }

  // ---- ordering -------------------------------------------------------------------------------

  async create(encounterId: string, dto: z.infer<typeof CreateOrdersSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [e] = await tx.select({ id: encounter.id, siteId: encounter.siteId, patientId: encounter.patientId, status: encounter.status }).from(encounter).where(eq(encounter.id, encounterId)).limit(1);
        if (!e || !(await visibleSiteIds(tx, p)).includes(e.siteId)) throw notFound('Encounter');
        if (!ORDERABLE_VISIT.includes(e.status)) throw new ConflictException({ code: 'ENCOUNTER_STATE', message: `Tests are ordered from a visit that is in progress or signed, not a ${e.status} one` });
        const tests = await tx.select().from(diagnosticTest).where(inArray(diagnosticTest.id, dto.testIds));
        const bad = dto.testIds.filter((id) => !tests.some((t) => t.id === id && t.active));
        if (bad.length) throw new BadRequestException({ code: 'TEST_INVALID', message: 'A test is not in the active catalog', tests: bad });
        let lab: { id: string; name: string } | null = null;
        if (dto.partnerLabId) {
          const [l] = await tx.select().from(partnerLab).where(eq(partnerLab.id, dto.partnerLabId)).limit(1);
          if (!l || !l.active) throw new BadRequestException({ code: 'LAB_INVALID', message: 'The partner lab is not in the active list' });
          lab = { id: l.id, name: l.name };
        }
        const made: ReturnType<OrdersService['summary']>[] = [];
        for (const id of dto.testIds) {
          const t = tests.find((x) => x.id === id)!;
          const n = await nextCounter(tx, tenantId, 'ord');
          const [o] = await tx
            .insert(diagnosticOrder)
            .values({ organizationId: tenantId, siteId: e.siteId, patientId: e.patientId, encounterId, testId: t.id, number: `ORD-${String(n).padStart(6, '0')}`, category: t.category, testCode: t.code, testName: t.name, testLoinc: t.loincCode, destination: dto.destination, partnerLabId: lab?.id ?? null, partnerLabName: lab?.name ?? null, note: dto.note, orderedBy: p.userId })
            .returning();
          made.push(this.summary(o!, undefined));
          await this.audit.record(tx, { action: 'order.created', category: 'change', resourceType: 'diagnostic_order', resourceId: o!.id, newValue: { number: o!.number, test: t.name, category: t.category, destination: dto.destination, partnerLab: lab?.name ?? null }, metadata: { encounterId, patientId: e.patientId } });
        }
        return made;
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  // ---- the steps of an order --------------------------------------------------------------------

  private mustBeOpen(o: DiagnosticOrderRow) {
    if (!OPEN.includes(o.status)) throw new ConflictException({ code: 'ORDER_STATE', message: `This order is ${o.status}` });
  }

  async start(id: string) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const o = await this.visibleOrder(tx, p, id, true);
        if (o.status !== 'ordered') throw new ConflictException({ code: 'ORDER_STATE', message: `A ${o.status} order cannot be started` });
        const [after] = await tx.update(diagnosticOrder).set({ status: 'in_progress', inProgressAt: new Date(), inProgressBy: p.userId, rowVersion: o.rowVersion + 1 }).where(eq(diagnosticOrder.id, id)).returning();
        await this.audit.record(tx, { action: 'order.in_progress', category: 'change', resourceType: 'diagnostic_order', resourceId: id, oldValue: { status: o.status }, newValue: { status: 'in_progress' }, metadata: { patientId: o.patientId, number: o.number } });
        return this.summary(after!, (await this.counts(tx, [id])).get(id));
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e);
    }
  }

  async cancel(id: string, reason: string) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const o = await this.visibleOrder(tx, p, id, true);
        this.mustBeOpen(o);
        const [after] = await tx.update(diagnosticOrder).set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: p.userId, cancelReason: reason, rowVersion: o.rowVersion + 1 }).where(eq(diagnosticOrder.id, id)).returning();
        await this.audit.record(tx, { action: 'order.cancelled', category: 'change', resourceType: 'diagnostic_order', resourceId: id, oldValue: { status: o.status }, newValue: { status: 'cancelled', reason }, metadata: { patientId: o.patientId, number: o.number } });
        return this.summary(after!, (await this.counts(tx, [id])).get(id));
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e);
    }
  }

  /** Writes the result lines and marks the order resulted, in one transaction. With no lines, a report must be attached already. */
  async record(id: string, dto: z.infer<typeof RecordResultsSchema>) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const o = await this.visibleOrder(tx, p, id, true);
        this.mustBeOpen(o);
        if (!dto.lines.length) {
          const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(diagnosticAttachment).where(eq(diagnosticAttachment.orderId, id))) as [{ n: number }];
          if (!n) throw new BadRequestException({ code: 'RESULT_EMPTY', message: 'Record at least one result line, or attach the report first' });
        }
        const analytes = await tx.select().from(diagnosticTestAnalyte).where(eq(diagnosticTestAnalyte.testId, o.testId));
        const values = dto.lines.map((l, sort) => {
          const a = l.analyteId ? analytes.find((x) => x.id === l.analyteId) : undefined;
          if (l.analyteId && (!a || !a.active)) throw new BadRequestException({ code: 'ANALYTE_INVALID', message: 'A result line is for a measure that is not one of this test\'s active measures', line: sort + 1 });
          const low = a ? num(a.refLow) : null;
          const high = a ? num(a.refHigh) : null;
          return {
            organizationId: o.organizationId,
            orderId: id,
            analyteId: a?.id ?? null,
            name: a?.name ?? l.name!,
            loincCode: a?.loincCode ?? null,
            valueNumeric: l.valueNumeric === null ? null : String(l.valueNumeric),
            valueText: l.valueText,
            unit: a ? a.unit : l.unit,
            refLow: a?.refLow ?? null,
            refHigh: a?.refHigh ?? null,
            refText: a?.refText ?? null,
            flag: flagFor(l.valueNumeric, low, high, l.abnormal),
            sort,
            createdBy: p.userId,
          };
        });
        if (values.length) await tx.insert(diagnosticResult).values(values);
        const [after] = await tx.update(diagnosticOrder).set({ status: 'resulted', resultedAt: new Date(), resultedBy: p.userId, rowVersion: o.rowVersion + 1 }).where(eq(diagnosticOrder.id, id)).returning();
        const flagged = values.filter((v) => v.flag === 'low' || v.flag === 'high' || v.flag === 'abnormal').length;
        await this.audit.record(tx, { action: 'order.resulted', category: 'change', resourceType: 'diagnostic_order', resourceId: id, oldValue: { status: o.status }, newValue: { status: 'resulted', lines: values.length, flagged }, metadata: { patientId: o.patientId, number: o.number } });
        return this.summary(after!, (await this.counts(tx, [id])).get(id));
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  /** The doctor's mark that the result has been read: once, with who and when. */
  async acknowledge(id: string) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const o = await this.visibleOrder(tx, p, id, true);
        if (o.status !== 'resulted') throw new ConflictException({ code: 'ORDER_STATE', message: `Only a resulted order is marked as read; this one is ${o.status}` });
        if (o.acknowledgedAt) throw new ConflictException({ code: 'ALREADY_ACKNOWLEDGED', message: 'This result was marked as read already' });
        const [after] = await tx.update(diagnosticOrder).set({ acknowledgedAt: new Date(), acknowledgedBy: p.userId, rowVersion: o.rowVersion + 1 }).where(eq(diagnosticOrder.id, id)).returning();
        const counts = await this.counts(tx, [id]);
        await this.audit.record(tx, { action: 'order.acknowledged', category: 'change', resourceType: 'diagnostic_order', resourceId: id, newValue: { acknowledged: true, flagged: counts.get(id)!.flagged }, metadata: { patientId: o.patientId, number: o.number } });
        return this.summary(after!, counts.get(id));
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e);
    }
  }

  // ---- reports (PDF) ----------------------------------------------------------------------------

  async attach(id: string, fileName: string, body: Buffer, markResulted: boolean) {
    const p = this.ctx.requirePrincipal();
    if (!body.length) throw new BadRequestException({ code: 'FILE_EMPTY', message: 'The file is empty' });
    if (body.length > MAX_REPORT_BYTES) throw new BadRequestException({ code: 'FILE_TOO_LARGE', message: `A report is at most ${MAX_REPORT_BYTES / 1024 / 1024} MB` });
    if (body.subarray(0, 5).toString('latin1') !== '%PDF-') throw new BadRequestException({ code: 'FILE_NOT_PDF', message: 'The report must be a PDF file' });
    const sha256 = createHash('sha256').update(body).digest('hex');
    try {
      return await this.db.withTenant(async (tx) => {
        const o = await this.visibleOrder(tx, p, id, true);
        if (o.status === 'cancelled') throw new ConflictException({ code: 'ORDER_STATE', message: 'A report is not attached to a cancelled order' });
        const [a] = await tx.insert(diagnosticAttachment).values({ organizationId: o.organizationId, orderId: id, fileName, contentType: 'application/pdf', sizeBytes: body.length, sha256, data: body, uploadedBy: p.userId }).returning({ id: diagnosticAttachment.id, uploadedAt: diagnosticAttachment.uploadedAt });
        // Metadata only: the file's name, size and fingerprint, never its content.
        await this.audit.record(tx, { action: 'order.report_attached', category: 'change', resourceType: 'diagnostic_order', resourceId: id, newValue: { fileName, sizeBytes: body.length, sha256 }, metadata: { patientId: o.patientId, number: o.number } });
        let status = o.status;
        if (markResulted && OPEN.includes(o.status)) {
          await tx.update(diagnosticOrder).set({ status: 'resulted', resultedAt: new Date(), resultedBy: p.userId, rowVersion: o.rowVersion + 1 }).where(eq(diagnosticOrder.id, id));
          status = 'resulted';
          await this.audit.record(tx, { action: 'order.resulted', category: 'change', resourceType: 'diagnostic_order', resourceId: id, oldValue: { status: o.status }, newValue: { status: 'resulted', lines: 0, flagged: 0, report: true }, metadata: { patientId: o.patientId, number: o.number } });
        }
        return { id: a!.id, fileName, sizeBytes: body.length, sha256, uploadedAt: a!.uploadedAt, orderStatus: status };
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e, ATTACHMENT_ONCE);
    }
  }

  async download(id: string, attachmentId: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const o = await this.visibleOrder(tx, p, id);
      const [a] = await tx.select().from(diagnosticAttachment).where(and(eq(diagnosticAttachment.id, attachmentId), eq(diagnosticAttachment.orderId, id))).limit(1);
      if (!a) throw notFound('Report');
      await logRead(this.audit, tx, 'order.report_downloaded', 'diagnostic_order', id, { patientId: o.patientId, sha256: a.sha256 });
      return { fileName: a.fileName, data: a.data };
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class OrdersController {
  constructor(@Inject(OrdersService) private readonly svc: OrdersService) {}

  @Post('encounters/:id/orders')
  @HttpCode(201)
  @RequirePermission('clinical.write')
  create(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CreateOrdersSchema)) dto: z.infer<typeof CreateOrdersSchema>) {
    return this.svc.create(id, dto);
  }

  @Get('encounters/:id/orders')
  @RequirePermission('clinical.read')
  forEncounter(@Param('id', Id) id: string) {
    return this.svc.forEncounter(id);
  }

  @Get('orders')
  @RequirePermission('clinical.read')
  list(@Query(new ZodValidationPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.svc.list(q);
  }

  @Get('orders/:id')
  @RequirePermission('clinical.read')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  @Post('orders/:id/start')
  @HttpCode(200)
  @RequirePermission('clinical.write')
  start(@Param('id', Id) id: string) {
    return this.svc.start(id);
  }

  @Post('orders/:id/results')
  @HttpCode(200)
  @RequirePermission('clinical.write')
  record(@Param('id', Id) id: string, @Body(new ZodValidationPipe(RecordResultsSchema)) dto: z.infer<typeof RecordResultsSchema>) {
    return this.svc.record(id, dto);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinical.write')
  cancel(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CancelSchema)) dto: z.infer<typeof CancelSchema>) {
    return this.svc.cancel(id, dto.reason);
  }

  @Post('orders/:id/acknowledge')
  @HttpCode(200)
  @RequirePermission('clinical.write')
  acknowledge(@Param('id', Id) id: string) {
    return this.svc.acknowledge(id);
  }

  /** The PDF is the request body itself (application/octet-stream), as for the master data import. */
  @Post('orders/:id/attachments')
  @HttpCode(201)
  @RequirePermission('clinical.write')
  attach(@Param('id', Id) id: string, @Query(new ZodValidationPipe(AttachQuery)) q: z.infer<typeof AttachQuery>, @Body() body: unknown) {
    if (!Buffer.isBuffer(body)) throw new BadRequestException({ code: 'FILE_EXPECTED', message: 'Send the PDF as the request body with content-type application/octet-stream' });
    return this.svc.attach(id, q.fileName, body, q.markResulted === 'true');
  }

  @Get('orders/:id/attachments/:attachmentId')
  @RequirePermission('clinical.read')
  async download(@Param('id', Id) id: string, @Param('attachmentId', Id) attachmentId: string, @Res({ passthrough: true }) reply: FastifyReply) {
    const f = await this.svc.download(id, attachmentId);
    // An uploaded file is never trusted: a download, not a page; no sniffing; sandboxed if a browser shows it anyway.
    void reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'no-store');
    return f.data;
  }
}
