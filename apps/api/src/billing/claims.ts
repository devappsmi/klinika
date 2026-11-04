import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { displayName, logRead, notFound, rethrowDbGuard, todayIn } from '../clinical/clinical-common.js';
import { CalendarDay } from '../common/calendar.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  appUser,
  encounter,
  encounterDiagnosis,
  encounterProcedure,
  invoice,
  invoiceLine,
  organization,
  patient,
  payer,
  payerClaim,
  payment,
  practitioner,
  site,
} from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { balancesOf } from './balances.js';
import { BillingContextService } from './billing-context.js';
import type { ClaimStatus } from './invoices.js';

const CLAIM_STATUSES: ClaimStatus[] = ['open', 'submitted', 'partially_paid', 'paid', 'written_off', 'void'];
const ClaimListSchema = z.object({
  status: z.string().max(100).optional().transform((v) => v?.split(',').filter((s): s is ClaimStatus => (CLAIM_STATUSES as string[]).includes(s))),
  payerId: z.string().uuid().optional(),
  outstandingOnly: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
const SubmitSchema = z.object({ submittedOn: CalendarDay, reference: z.string().trim().max(100).optional().nullable().transform((v) => (v ? v : null)) });
const WriteOffSchema = z.object({ reason: z.string().trim().min(3).max(500) });

/** Aging buckets in days since the invoice was finalized (FR-BIL-017). */
export const AGING = [
  { key: 'd0_30', max: 30 },
  { key: 'd31_60', max: 60 },
  { key: 'd61_90', max: 90 },
  { key: 'd90_plus', max: Infinity },
] as const;
type AgingKey = (typeof AGING)[number]['key'];
/** The aging buckets of an amount column, in SQL (`age_days` in scope). */
export const agingSql = (amount: ReturnType<typeof sql>) => sql`
  coalesce(sum(${amount}) filter (where age_days <= 30), 0)::text as d0_30,
  coalesce(sum(${amount}) filter (where age_days between 31 and 60), 0)::text as d31_60,
  coalesce(sum(${amount}) filter (where age_days between 61 and 90), 0)::text as d61_90,
  coalesce(sum(${amount}) filter (where age_days > 90), 0)::text as d90_plus`;
type AgingRow = { d0_30: string; d31_60: string; d61_90: string; d90_plus: string };
const aging = (r: AgingRow): Record<AgingKey, number> => ({ d0_30: Number(r.d0_30), d31_60: Number(r.d31_60), d61_90: Number(r.d61_90), d90_plus: Number(r.d90_plus) });
/** Encounter states that are signed: only then does a claim pack carry the visit's clinical content. */
const SIGNED = ['finalized', 'amended', 'closed'];

/**
 * Every claim with what is paid, outstanding, its derived state and its age (days since its
 * invoice was finalized, on the clinic's calendar) — computed in SQL so filters and totals see
 * every claim. The state follows claimStatus() in invoices.ts.
 */
export const claimsCte = (timezone: string, today: string) => sql`
  with c0 as (
    select c.*, i.number as invoice_number, i.status as invoice_status, i.site_id as invoice_site_id, i.service_date, i.finalized_at, i.patient_id, i.currency, i.currency_decimals,
           app.invoice_party_paid(i.id, 'payer') as paid
      from payer_claim c join invoice i on i.id = c.invoice_id
  ), c1 as (
    select c0.*, case when invoice_status = 'void' then 0 else amount_minor - written_off_minor - paid end as outstanding,
           (${today}::date - (finalized_at at time zone ${timezone})::date) as age_days
      from c0
  ), cl as (
    select c1.*, case when invoice_status = 'void' then 'void'
                      when outstanding <= 0 then (case when written_off_minor > 0 then 'written_off' else 'paid' end)
                      when paid > 0 then 'partially_paid'
                      when submitted_on is not null then 'submitted'
                      else 'open' end as status
      from c1
  )`;

type ClaimRowSql = {
  id: string;
  invoice_id: string;
  invoice_number: string | null;
  invoice_status: string;
  service_date: string;
  finalized_on: string | null;
  payer_id: string;
  payer_code: string;
  payer_name: string;
  patient_id: string;
  mrn: string;
  given_name: string | null;
  family_name: string | null;
  member_id: string;
  amount_minor: string;
  paid_minor: string;
  written_off_minor: string;
  submitted_on: string | null;
  submission_ref: string | null;
  created_at: Date | string;
  currency: string;
  currency_decimals: number;
  age_days: number | null;
  status: ClaimStatus;
  outstanding: string;
};

/**
 * Claims and receivables (FR-BIL-014, 015, 017). A claim is the payer's part of a finalized
 * invoice, written by the database at finalization. Here: submitted to the payer (date and
 * reference), paid by the payer (through the invoice's payments, party = payer), or written off
 * with a reason by someone allowed to; and the receivables — what patients and payers still
 * owe, by age.
 */
@Injectable()
export class ClaimsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
  ) {}

  private async rows(tx: Tx, timezone: string, today: string, where: ReturnType<typeof sql>, limit: number) {
    const r = await tx.execute<ClaimRowSql>(sql`
      ${claimsCte(timezone, today)}
      select cl.id, cl.invoice_id, cl.invoice_number, cl.invoice_status, cl.service_date::text as service_date,
             (cl.finalized_at at time zone ${timezone})::date::text as finalized_on,
             cl.payer_id, py.code as payer_code, py.name as payer_name,
             cl.patient_id, pt.mrn, pt.given_name, pt.family_name, cl.member_id,
             cl.amount_minor::text, cl.paid::text as paid_minor, cl.written_off_minor::text, cl.outstanding::text as outstanding,
             cl.submitted_on::text as submitted_on, cl.submission_ref, cl.created_at, cl.currency, cl.currency_decimals, cl.age_days, cl.status
        from cl
        join payer py on py.id = cl.payer_id
        join patient pt on pt.id = cl.patient_id
       where ${where}
       order by cl.created_at desc
       limit ${limit}`);
    return r.rows.map((x) => {
      const amountMinor = Number(x.amount_minor);
      const paidMinor = Number(x.paid_minor);
      const writtenOffMinor = Number(x.written_off_minor);
      const outstandingMinor = Number(x.outstanding);
      return {
        id: x.id,
        invoice: { id: x.invoice_id, number: x.invoice_number, status: x.invoice_status, serviceDate: x.service_date, finalizedOn: x.finalized_on, currency: x.currency, currencyDecimals: x.currency_decimals },
        payer: { id: x.payer_id, code: x.payer_code, name: x.payer_name },
        patient: { id: x.patient_id, mrn: x.mrn, displayName: displayName({ givenName: x.given_name, familyName: x.family_name, mrn: x.mrn }) },
        memberId: x.member_id,
        amountMinor,
        paidMinor,
        writtenOffMinor,
        outstandingMinor,
        submittedOn: x.submitted_on,
        submissionRef: x.submission_ref,
        createdAt: x.created_at,
        ageDays: Number(x.age_days ?? 0),
        status: x.status,
      };
    });
  }

  async list(q: z.infer<typeof ClaimListSchema>) {
    const { timezone } = await this.billing.load();
    const today = todayIn(timezone);
    return this.db.withTenant(async (tx) => {
      const conds = [sql`true`];
      if (q.payerId) conds.push(sql`cl.payer_id = ${q.payerId}::uuid`);
      if (q.outstandingOnly === 'true') conds.push(sql`cl.invoice_status = 'finalized' and cl.outstanding > 0`);
      if (q.status?.length) conds.push(sql`cl.status in (${sql.join(q.status.map((x) => sql`${x}`), sql`, `)})`);
      const rows = await this.rows(tx, timezone, today, sql.join(conds, sql` and `), q.limit);
      await logRead(this.audit, tx, 'claim.list_viewed', 'payer_claim', undefined, { results: rows.length, payerId: q.payerId });
      return { today, claims: rows };
    });
  }

  async get(id: string) {
    const { timezone } = await this.billing.load();
    const today = todayIn(timezone);
    return this.db.withTenant(async (tx) => {
      const [row] = await this.rows(tx, timezone, today, sql`cl.id = ${id}::uuid`, 1);
      if (!row) throw notFound('Claim');
      const [c] = await tx.select().from(payerClaim).where(eq(payerClaim.id, id)).limit(1);
      const pays = await tx.select({ p: payment, by: appUser.displayName }).from(payment).innerJoin(appUser, eq(appUser.id, payment.receivedBy)).where(sql`${payment.invoiceId} = ${row.invoice.id}::uuid and ${payment.party} = 'payer'`).orderBy(asc(payment.receivedAt));
      const [writer] = c!.writtenOffBy ? await tx.select({ name: appUser.displayName }).from(appUser).where(eq(appUser.id, c!.writtenOffBy)).limit(1) : [];
      await logRead(this.audit, tx, 'claim.viewed', 'payer_claim', id, { patientId: row.patient.id, invoiceId: row.invoice.id });
      return {
        ...row,
        plan: c!.plan,
        writeOffReason: c!.writeOffReason,
        writtenOffAt: c!.writtenOffAt,
        writtenOffByName: writer?.name ?? null,
        payments: pays.map((r) => ({ id: r.p.id, kind: r.p.kind, amountMinor: r.p.amountMinor, method: r.p.method, reference: r.p.reference, receiptNumber: r.p.receiptNumber, receivedAt: r.p.receivedAt, receivedByName: r.by, refundOf: r.p.refundOf })),
      };
    });
  }

  /** The claim went to the payer — on a date, with the payer's or the portal's reference. */
  async submit(id: string, dto: z.infer<typeof SubmitSchema>) {
    const p = this.ctx.requirePrincipal();
    const { timezone } = await this.billing.load();
    try {
      return await this.db.withTenant(async (tx) => {
        const [peek] = await tx.select({ invoiceId: payerClaim.invoiceId }).from(payerClaim).where(eq(payerClaim.id, id)).limit(1);
        if (!peek) throw notFound('Claim');
        // The invoice first, then the claim — the order payments and write-offs take them in.
        const [inv] = await tx.select({ status: invoice.status, finalizedAt: invoice.finalizedAt }).from(invoice).where(eq(invoice.id, peek.invoiceId)).for('update').limit(1);
        const [c] = await tx.select().from(payerClaim).where(eq(payerClaim.id, id)).for('update').limit(1);
        if (inv!.status !== 'finalized') throw new ConflictException({ code: 'CLAIM_LOCKED', message: 'The claim\'s invoice is void' });
        if (dto.submittedOn > todayIn(timezone) || (inv!.finalizedAt && dto.submittedOn < todayIn(timezone, inv!.finalizedAt))) {
          throw new BadRequestException({ code: 'CLAIM_SUBMISSION_DATE', message: 'A claim is submitted between its invoice\'s finalization and today' });
        }
        const [after] = await tx.update(payerClaim).set({ submittedOn: dto.submittedOn, submissionRef: dto.reference, submittedBy: p.userId }).where(eq(payerClaim.id, id)).returning();
        await this.audit.record(tx, { action: 'claim.submitted', category: 'change', resourceType: 'payer_claim', resourceId: id, oldValue: c!.submittedOn ? { submittedOn: c!.submittedOn, reference: c!.submissionRef } : null, newValue: { submittedOn: dto.submittedOn, reference: dto.reference }, metadata: { invoiceId: c!.invoiceId, payerId: c!.payerId } });
        return after!;
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  /**
   * What the payer will not pay is written off — exactly what it still owes, with a reason, by
   * someone allowed to authorize it. Should a payer refund later reopen part of the claim, that
   * part can be paid again or written off again.
   */
  async writeOff(id: string, reason: string) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [peek] = await tx.select({ invoiceId: payerClaim.invoiceId }).from(payerClaim).where(eq(payerClaim.id, id)).limit(1);
        if (!peek) throw notFound('Claim');
        // The invoice first — the lock its payments take — then the claim.
        const [inv] = await tx.select({ status: invoice.status, patientId: invoice.patientId }).from(invoice).where(eq(invoice.id, peek.invoiceId)).for('update').limit(1);
        const [c] = await tx.select().from(payerClaim).where(eq(payerClaim.id, id)).for('update').limit(1);
        if (inv!.status !== 'finalized') throw new ConflictException({ code: 'CLAIM_LOCKED', message: 'The claim\'s invoice is void' });
        const b = await balancesOf(tx, c!.invoiceId);
        if (b.payerBalanceMinor <= 0) throw new ConflictException({ code: 'NOTHING_TO_WRITE_OFF', message: 'The payer owes nothing on this claim' });
        const [after] = await tx.update(payerClaim).set({ writtenOffMinor: c!.writtenOffMinor + b.payerBalanceMinor, writeOffReason: reason, writtenOffBy: p.userId, writtenOffAt: new Date() }).where(eq(payerClaim.id, id)).returning();
        await this.audit.record(tx, { action: 'claim.written_off', category: 'change', resourceType: 'payer_claim', resourceId: id, oldValue: { outstandingMinor: b.payerBalanceMinor }, newValue: { writtenOffMinor: after!.writtenOffMinor, thisTimeMinor: b.payerBalanceMinor, reason }, metadata: { invoiceId: c!.invoiceId, payerId: c!.payerId, patientId: inv!.patientId } });
        return after!;
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e);
    }
  }

  /**
   * FR-BIL-015: the claim document pack — the payer's itemized bill, with the patient's part
   * shown apart, the diagnoses and a summary of the visit — to print or save as PDF. It carries
   * clinical content the payer needs for the claim, so every print is audited.
   */
  async pack(id: string) {
    return this.db.withTenant(async (tx) => {
      const [c] = await tx.select().from(payerClaim).where(eq(payerClaim.id, id)).limit(1);
      if (!c) throw notFound('Claim');
      const [inv] = await tx.select().from(invoice).where(eq(invoice.id, c.invoiceId)).limit(1);
      const [py] = await tx.select().from(payer).where(eq(payer.id, c.payerId)).limit(1);
      const [pt] = await tx.select().from(patient).where(eq(patient.id, inv!.patientId)).limit(1);
      const lines = await tx.select().from(invoiceLine).where(eq(invoiceLine.invoiceId, inv!.id)).orderBy(asc(invoiceLine.sort), asc(invoiceLine.createdAt));
      const [org] = await tx.select({ name: organization.name, legalName: organization.legalName, address: organization.address, phone: organization.phone, email: organization.email, facilityIdentifier: organization.facilityIdentifier, facilityIdentifierLabel: organization.facilityIdentifierLabel }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, inv!.siteId)).limit(1);
      let visit = null;
      let visitUnsigned = false;
      const [enc] = inv!.encounterId ? await tx.select().from(encounter).where(eq(encounter.id, inv!.encounterId)).limit(1) : [];
      // Only a signed visit's diagnoses go to a payer; an unsigned one is named as such.
      if (enc && !SIGNED.includes(enc.status)) visitUnsigned = true;
      else if (enc) {
        const [doc] = await tx.select({ name: appUser.displayName, licenseNumber: practitioner.licenseNumber, profession: practitioner.profession }).from(appUser).leftJoin(practitioner, eq(practitioner.userId, appUser.id)).where(eq(appUser.id, enc!.practitionerUserId)).limit(1);
        const diagnoses = await tx.select({ rank: encounterDiagnosis.rank, code: encounterDiagnosis.code, codeSystem: encounterDiagnosis.codeSystem, display: encounterDiagnosis.display, certainty: encounterDiagnosis.certainty }).from(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, enc!.id)).orderBy(sql`case ${encounterDiagnosis.rank} when 'primary' then 0 else 1 end`, asc(encounterDiagnosis.createdAt));
        const procedures = await tx.select({ code: encounterProcedure.code, codeSystem: encounterProcedure.codeSystem, display: encounterProcedure.display, performedAt: encounterProcedure.performedAt }).from(encounterProcedure).where(eq(encounterProcedure.encounterId, enc!.id)).orderBy(asc(encounterProcedure.performedAt));
        visit = { startedAt: enc!.startedAt, finalizedAt: enc!.finalizedAt, status: enc!.status, chiefComplaint: enc!.chiefComplaint, reasonForVisit: enc!.reasonForVisit, practitioner: doc ?? null, diagnoses, procedures };
      }
      const b = await balancesOf(tx, inv!.id);
      const shapeLine = (l: (typeof lines)[number]) => ({ id: l.id, code: l.code, description: l.description, quantity: Number(l.quantity), unitPriceMinor: l.unitPriceMinor, netMinor: l.netMinor, taxMinor: l.taxMinor, totalMinor: l.totalMinor, payer: l.payer, payerOverrideReason: l.payerOverrideReason });
      await logRead(this.audit, tx, 'claim.pack_printed', 'payer_claim', id, { patientId: inv!.patientId, invoiceId: inv!.id, payerId: c.payerId });
      return {
        clinic: org,
        site: s,
        siteId: inv!.siteId,
        payer: py ? { code: py.code, name: py.name, kind: py.kind, contactName: py.contactName, phone: py.phone, email: py.email, address: py.address } : null,
        claim: { id: c.id, memberId: c.memberId, plan: c.plan, amountMinor: c.amountMinor, submittedOn: c.submittedOn, submissionRef: c.submissionRef, createdAt: c.createdAt },
        patient: pt ? { mrn: pt.mrn, displayName: displayName(pt), sex: pt.sex, dateOfBirth: pt.dateOfBirth } : null,
        invoice: { id: inv!.id, number: inv!.number, status: inv!.status, serviceDate: inv!.serviceDate, finalizedAt: inv!.finalizedAt, currency: inv!.currency, currencyDecimals: inv!.currencyDecimals, totalMinor: inv!.totalMinor, taxMinor: inv!.taxMinor },
        payerLines: lines.filter((l) => l.payer === 'payer').map(shapeLine),
        patientLines: lines.filter((l) => l.payer === 'patient').map(shapeLine),
        payerPortionMinor: b.payerPortionMinor,
        patientPortionMinor: b.patientPortionMinor,
        visit,
        visitUnsigned,
      };
    });
  }

  /**
   * FR-BIL-017: who still owes what — per payer (claims) and per patient (their part of final
   * invoices) — with aging since the invoice was finalized.
   */
  async receivables(asOf?: string) {
    const { timezone, currency, currencyDecimals } = await this.billing.load();
    // Aged as of today, or as of a later day (how old it will be at month end); what is owed is
    // always what is owed now. Totals and buckets are summed in SQL over every open item.
    const today = asOf && asOf > todayIn(timezone) ? asOf : todayIn(timezone);
    return this.db.withTenant(async (tx) => {
      const pr = await tx.execute<AgingRow & { payer_id: string; code: string; name: string; claims: string; outstanding: string; submitted: string; oldest: number }>(sql`
        ${claimsCte(timezone, today)}
        select cl.payer_id, py.code, py.name, count(*)::text as claims, sum(cl.outstanding)::text as outstanding,
               coalesce(sum(cl.outstanding) filter (where cl.submitted_on is not null), 0)::text as submitted, max(cl.age_days) as oldest,
               ${agingSql(sql`cl.outstanding`)}
          from cl join payer py on py.id = cl.payer_id
         where cl.invoice_status = 'finalized' and cl.currency = ${currency} and cl.outstanding > 0
         group by cl.payer_id, py.code, py.name
         order by sum(cl.outstanding) desc`);
      const payers = pr.rows.map((x) => ({ payer: { id: x.payer_id, code: x.code, name: x.name }, claims: Number(x.claims), outstandingMinor: Number(x.outstanding), submittedMinor: Number(x.submitted), aging: aging(x), oldestDays: Number(x.oldest) }));
      const patientOpen = sql`
        with po as (
          select i.id, i.number, (i.finalized_at at time zone ${timezone})::date as finalized_on, i.patient_id, i.payer_id,
                 app.invoice_portion(i.id, 'patient') - app.invoice_party_paid(i.id, 'patient') as balance,
                 (${today}::date - (i.finalized_at at time zone ${timezone})::date) as age_days
            from invoice i where i.status = 'finalized' and i.currency = ${currency})`;
      const [pt] = (await tx.execute<AgingRow & { total: string }>(sql`${patientOpen} select coalesce(sum(balance), 0)::text as total, ${agingSql(sql`balance`)} from po where balance > 0`)).rows;
      const list = await tx.execute<{ id: string; number: string | null; finalized_on: string; patient_id: string; mrn: string; given_name: string | null; family_name: string | null; balance: string; age_days: number; payer_name: string | null }>(sql`
        ${patientOpen}
        select po.id, po.number, po.finalized_on::text as finalized_on, po.patient_id, p.mrn, p.given_name, p.family_name, po.balance::text as balance, po.age_days, py.name as payer_name
          from po join patient p on p.id = po.patient_id left join payer py on py.id = po.payer_id
         where po.balance > 0
         order by po.age_days desc, po.number
         limit 500`);
      const patients = list.rows.map((x) => ({ invoiceId: x.id, number: x.number, finalizedOn: x.finalized_on, patient: { id: x.patient_id, mrn: x.mrn, displayName: displayName({ givenName: x.given_name, familyName: x.family_name, mrn: x.mrn }) }, payerName: x.payer_name, balanceMinor: Number(x.balance), ageDays: Number(x.age_days) }));
      await logRead(this.audit, tx, 'billing.receivables_viewed', 'payer_claim', undefined, { payers: payers.length, patients: patients.length });
      return {
        today,
        currency,
        currencyDecimals,
        buckets: AGING.map((b) => b.key),
        payers,
        payerTotalMinor: payers.reduce((sum, x) => sum + x.outstandingMinor, 0),
        patients,
        /** The list shows the oldest 500; the totals and buckets cover every open invoice. */
        patientsShown: patients.length,
        patientAging: aging(pt!),
        patientTotalMinor: Number(pt!.total),
      };
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1/billing')
export class ClaimsController {
  constructor(@Inject(ClaimsService) private readonly svc: ClaimsService) {}

  @Get('claims')
  @RequirePermission('billing.invoice.read', 'reports.full')
  list(@Query(new ZodValidationPipe(ClaimListSchema)) q: z.infer<typeof ClaimListSchema>) {
    return this.svc.list(q);
  }

  @Get('receivables')
  @RequirePermission('billing.invoice.read', 'reports.full')
  receivables(@Query(new ZodValidationPipe(z.object({ asOf: CalendarDay.optional() }))) q: { asOf?: string }) {
    return this.svc.receivables(q.asOf);
  }

  @Get('claims/:id')
  @RequirePermission('billing.invoice.read', 'reports.full')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  // The pack carries the visit's diagnoses: only those who prepare claims print it, not every
  // reader of invoices (registration, the manager).
  @Get('claims/:id/pack')
  @RequirePermission('billing.invoice.create')
  pack(@Param('id', Id) id: string) {
    return this.svc.pack(id);
  }

  @Post('claims/:id/submit')
  @HttpCode(200)
  @RequirePermission('billing.invoice.create')
  submit(@Param('id', Id) id: string, @Body(new ZodValidationPipe(SubmitSchema)) dto: z.infer<typeof SubmitSchema>) {
    return this.svc.submit(id, dto);
  }

  @Post('claims/:id/write-off')
  @HttpCode(200)
  @RequirePermission('billing.void_refund.authorize')
  writeOff(@Param('id', Id) id: string, @Body(new ZodValidationPipe(WriteOffSchema)) dto: { reason: string }) {
    return this.svc.writeOff(id, dto.reason);
  }
}
