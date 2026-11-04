import { DocumentTemplatesService } from '../configuration/document-templates.js';
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, Inject, Injectable, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { displayName, logRead, nextCounter, notFound, resolveSite, rethrowDbGuard, staleIf, todayIn } from '../clinical/clinical-common.js';
import { CalendarDay } from '../common/calendar.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  appUser,
  billingService,
  encounter,
  encounterProcedure,
  invoice,
  invoiceLine,
  medication,
  organization,
  patient,
  payer,
  payerClaim,
  payment,
  site,
  type InvoiceLineRow,
  type InvoiceRow,
  type PayerClaimRow,
} from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { BillingContextService, documentNumber, taxFor, type BillingContext } from './billing-context.js';
import { tariffAt } from './catalog.js';
import { MAX_QUANTITY, quantityMilli, safeLineAmounts } from './money.js';
import { pendingDispenseCount } from '../pharmacy/pharmacy-common.js';
import { balancesOf, balanceSql } from './balances.js';
import { categoriesOf, contractParty, coverageOf, coverages, defaultGuarantor, expectedAllocation, type Coverage } from './coverage.js';

const Quantity = z.union([z.number(), z.string()]).transform((v, c) => {
  try {
    quantityMilli(v);
    return typeof v === 'number' ? v.toString() : v.trim();
  } catch {
    c.addIssue({ code: 'custom', message: `a positive quantity up to ${MAX_QUANTITY} with at most 3 decimals` });
    return z.NEVER;
  }
});
const CreateSchema = z.object({ encounterId: z.string().uuid().optional(), patientId: z.string().uuid().optional(), siteId: z.string().uuid().optional() }).refine((d) => d.encounterId || d.patientId, 'an encounter or a patient');
const AddLineSchema = z.object({
  serviceId: z.string().uuid().optional(),
  medicationId: z.string().uuid().optional(),
  quantity: Quantity.default('1'),
}).refine((d) => !!d.serviceId !== !!d.medicationId, 'a service or a medication');
const Reason = z.string().trim().min(3).max(500);
/** Lowering or removing a charge the visit generated is a discount: it needs a reason (FR-BIL-016). */
const UpdateLineSchema = z.object({ quantity: Quantity.optional(), serviceId: z.string().uuid().optional(), reason: Reason.optional(), rowVersion: z.number().int().positive() });
const RemoveLineQuery = z.object({ rowVersion: z.coerce.number().int().positive(), reason: Reason.optional() });
const ExceptionSchema = z.object({ unitPriceMinor: z.number().int().min(0).max(1_000_000_000_000), reason: z.string().trim().min(3).max(500), rowVersion: z.number().int().positive() });
const FinalizeSchema = z.object({ rowVersion: z.number().int().positive() });
const VoidSchema = z.object({ reason: z.string().trim().min(3).max(500) });
/** The visit's guarantor: one of the patient's enrolments, or none (self-pay). */
const PayerSchema = z.object({ patientPayerId: z.string().uuid().nullable(), rowVersion: z.number().int().positive() });
/** Bill one line to the other party than the contract says — with a reason (or back to the contract). */
const LinePayerSchema = z.object({ payer: z.enum(['patient', 'payer']), reason: Reason.optional(), rowVersion: z.number().int().positive() });
const ListSchema = z.object({
  status: z.string().max(60).optional(),
  patientId: z.string().uuid().optional(),
  openOnly: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const SIGNED = ['finalized', 'amended', 'closed'] as const;
const ONE_PER_ENCOUNTER = { invoice_one_per_encounter: { code: 'INVOICE_EXISTS', message: 'This visit already has an invoice' } };

type DraftLine = Omit<typeof invoiceLine.$inferInsert, 'organizationId' | 'invoiceId' | 'sort'>;
type Pricing = Pick<DraftLine, 'unitPriceMinor' | 'priceSource' | 'tariffId' | 'taxKey' | 'taxRateBp' | 'taxInclusive' | 'netMinor' | 'taxMinor' | 'totalMinor' | 'priceList'>;
/** What prices a line: the invoice's currency, decimals and pricing instant. */
type PricedInvoice = Pick<InvoiceRow, 'currency' | 'currencyDecimals' | 'priceAsOf'>;
/** What allocates its lines: the guarantor and the service date. */
type AllocatedInvoice = PricedInvoice & Pick<InvoiceRow, 'id' | 'payerId' | 'patientPayerId' | 'serviceDate'>;

const tooLarge = () => new BadRequestException({ code: 'AMOUNT_TOO_LARGE', message: 'Quantity × price is too large for one line' });
const reasonRequired = () => new BadRequestException({ code: 'REASON_REQUIRED', message: 'Lowering or removing a charge from the visit needs a reason' });
/** The visit charge a line stands for, so re-reading the visit does not bill it twice. */
const chargeKey = (l: Pick<DraftLine, 'source' | 'sourceId' | 'serviceId'>) =>
  l.source === 'manual' ? null : l.source === 'encounter_default' ? `default|${l.serviceId}` : `${l.source}|${l.sourceId}`;

/**
 * Serializes everything that turns a visit into invoice lines — creating or re-reading the
 * visit's invoice, and pharmacy dispensing charging onto it — so a dispensed line is billed once.
 */
export async function lockVisitBilling(tx: Tx, encounterId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`billing-encounter:${encounterId}`}))`);
}

/** The same for a patient's follow-up bills at a site (taken after a visit's lock, never before). */
export async function lockFollowUpBilling(tx: Tx, patientId: string, siteId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`billing-followup:${patientId}:${siteId}`}))`);
}

/**
 * Invoices (FR-BIL-003…005, 009; BR-010, BR-018, BR-023).
 *   draft — charges generated from the visit, reviewed and edited by the cashier;
 *   finalized — numbered, never edited (the database refuses); payments settle it;
 *   void — with a reason, only when nothing is paid.
 * A missing price blocks finalization until someone authorized sets an exception price.
 */
@Injectable()
export class InvoicesService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
    @Inject(DocumentTemplatesService) private readonly templates: DocumentTemplatesService,
  ) {}

  // ---- pricing ---------------------------------------------------------------------------------

  /**
   * Price as of the invoice's pricing instant (BR-009); an item that had no price then takes
   * its price now. A price in another currency or at other decimals is not a price for this
   * invoice. Tax always follows the current configuration. `strict` (a person typed it):
   * an oversized line is refused; otherwise (generated from the visit) it is kept and flagged.
   */
  private async priced(tx: Tx, ctx: BillingContext, inv: PricedInvoice, base: { itemKind: 'service' | 'medication' | 'other'; serviceId?: string | null; medicationId?: string | null; taxKey?: string | null; quantity: string }, strict = false, priceList = 'self_pay'): Promise<Pricing> {
    const tax = taxFor(ctx, base.taxKey);
    const itemId = base.serviceId ?? base.medicationId;
    // FR-BIL-002: a payer's line is priced from the payer's list; where that list has no price
    // for the item, the self-pay price applies.
    const lists = priceList === 'self_pay' ? ['self_pay'] : [priceList, 'self_pay'];
    // A price in another currency or at other decimals is no price for this invoice: the next one is tried.
    let t: Awaited<ReturnType<typeof tariffAt>>;
    if (base.itemKind !== 'other' && itemId) {
      search: for (const at of [inv.priceAsOf, new Date()]) {
        for (const list of lists) {
          const c = await tariffAt(tx, base.itemKind, itemId, at, list);
          if (c && c.currency === inv.currency && c.currencyDecimals === inv.currencyDecimals) {
            t = c;
            break search;
          }
        }
      }
    }
    const taxed = { taxKey: tax.taxKey, taxRateBp: tax.rateBp, taxInclusive: tax.inclusive, priceList };
    if (!t) return { unitPriceMinor: null, priceSource: 'none', tariffId: null, ...taxed, netMinor: 0, taxMinor: 0, totalMinor: 0 };
    const amounts = safeLineAmounts(base.quantity, t.priceMinor, tax.rateBp, tax.inclusive);
    if (!amounts && strict) throw tooLarge();
    return { unitPriceMinor: t.priceMinor, priceSource: 'tariff', tariffId: t.id, ...taxed, ...(amounts ?? { netMinor: 0, taxMinor: 0, totalMinor: 0 }) };
  }

  /** A line's amounts again with the current tax: prices of kept lines stay, taxes follow configuration. */
  private async repriced(tx: Tx, ctx: BillingContext, inv: PricedInvoice, l: InvoiceLineRow, quantity = l.quantity, strict = false, priceList = l.priceList): Promise<Pricing> {
    if (l.priceSource !== 'exception') return this.priced(tx, ctx, inv, { itemKind: l.itemKind, serviceId: l.serviceId, medicationId: l.medicationId, taxKey: l.taxKey, quantity }, strict, priceList);
    const tax = taxFor(ctx, l.taxKey);
    const amounts = safeLineAmounts(quantity, l.unitPriceMinor!, tax.rateBp, tax.inclusive);
    if (!amounts && strict) throw tooLarge();
    return { unitPriceMinor: l.unitPriceMinor, priceSource: 'exception', tariffId: null, taxKey: tax.taxKey, taxRateBp: tax.rateBp, taxInclusive: tax.inclusive, priceList, ...(amounts ?? { netMinor: 0, taxMinor: 0, totalMinor: 0 }) };
  }

  /**
   * FR-BIL-014 / UC-05: every line to the party the guarantor's contract says — covered kinds of
   * charges to the payer at the payer's prices, the rest to the patient at self-pay prices —
   * except a line the cashier billed otherwise with a reason. A guarantor that does not cover
   * the service date covers nothing: its lines go to the patient (the invoice then says so and
   * cannot be finalized until the guarantor is changed or removed). Only lines that move are
   * re-priced. Called with the invoice row locked.
   */
  private async allocate(tx: Tx, ctx: BillingContext, inv: AllocatedInvoice, opts: { clearOverrides?: boolean; audit?: boolean } = {}): Promise<{ moved: number; moves: { id: string; description: string; from: string; to: string }[]; coverage: Coverage | null }> {
    const cov = inv.patientPayerId ? ((await coverageOf(tx, inv.patientPayerId, inv.serviceDate)) ?? null) : null;
    const lines = await tx.select().from(invoiceLine).where(eq(invoiceLine.invoiceId, inv.id));
    const cats = await categoriesOf(tx, lines);
    const moves: { id: string; description: string; from: string; to: string }[] = [];
    for (const l of lines) {
      const want = expectedAllocation(opts.clearOverrides ? { ...l, payerOverrideReason: null, payerOverrideBy: null } : l, cov, cats);
      if (l.payer === want.payer && l.priceList === want.priceList && l.payerOverrideReason === want.overrideReason && l.payerOverrideBy === want.overrideBy) continue;
      const pricing = await this.pricedFor(tx, ctx, inv, l, want.payer, want.priceList, false);
      await tx.update(invoiceLine).set({ payer: want.payer, payerOverrideReason: want.overrideReason, payerOverrideBy: want.overrideBy, ...pricing }).where(eq(invoiceLine.id, l.id));
      if (l.payer !== want.payer) moves.push({ id: l.id, description: l.description, from: l.payer, to: want.payer });
    }
    // Lines that changed party as a side effect of another change are recorded too.
    if (moves.length && opts.audit !== false) {
      await this.audit.record(tx, { action: 'invoice.allocated', category: 'change', resourceType: 'invoice', resourceId: inv.id, newValue: { moves, payerId: inv.payerId } });
    }
    return { moved: moves.length, moves, coverage: cov };
  }

  /**
   * The price of a line for the party and price list it goes to. A line moving to the other
   * party leaves an exception price behind (it was authorized for one party, BR-009) and is
   * priced from the new party's list — an authorizer sets a new exception if one is needed.
   */
  private async pricedFor(tx: Tx, ctx: BillingContext, inv: PricedInvoice, l: InvoiceLineRow, party: 'patient' | 'payer', list: string, strict: boolean): Promise<Partial<typeof invoiceLine.$inferInsert>> {
    if (l.priceSource === 'exception' && party !== l.payer) {
      return { ...(await this.priced(tx, ctx, inv, { itemKind: l.itemKind, serviceId: l.serviceId, medicationId: l.medicationId, taxKey: l.taxKey, quantity: l.quantity }, strict, list)), priceExceptionReason: null, priceExceptionBy: null };
    }
    return l.priceList === list ? {} : this.repriced(tx, ctx, inv, l, l.quantity, strict, list);
  }

  /** The guarantor a new invoice of the patient starts with (the only enrolment valid that day). */
  private async startingGuarantor(tx: Tx, patientId: string, serviceDate: string): Promise<{ payerId: string | null; patientPayerId: string | null }> {
    const g = defaultGuarantor(await coverages(tx, { patientId }, serviceDate));
    return { payerId: g?.payerId ?? null, patientPayerId: g?.patientPayerId ?? null };
  }

  /** Any refusal the database raises becomes the API's error; nothing escapes as a 500. */
  private async guarded<T>(fn: () => Promise<T>, uniques?: Parameters<typeof rethrowDbGuard>[1]): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      rethrowDbGuard(e, uniques);
    }
  }

  /**
   * Dispensed pharmacy lines not yet billed (FR-PHM-003): of a visit, or — for a follow-up bill —
   * of the patient's visits at the site whose invoice is already final. Left out: lines on a
   * live invoice (other than `inv`, unless `notOnSelf`), and lines whose prescription line is
   * charged as prescribed — a prescription line is charged one way (BR-018).
   */
  private async dispensedCandidates(tx: Tx, scope: { encounterId: string } | { lineIds: string[] } | { patientId: string; siteId: string }, inv: { id: string } | null, notOnSelf: boolean) {
    if ('lineIds' in scope && !scope.lineIds.length) return [];
    // Follow-up material: dispensed after the visit's invoice was finalized — never a line the
    // cashier deliberately took off the visit's draft.
    const filter = 'encounterId' in scope
      ? sql`d.encounter_id = ${scope.encounterId}::uuid`
      : 'lineIds' in scope
        ? sql`l.id in (${sql.join(scope.lineIds.map((id) => sql`${id}::uuid`), sql`, `)})`
        : sql`d.patient_id = ${scope.patientId}::uuid and d.site_id = ${scope.siteId}::uuid
              and exists (select 1 from invoice vi where vi.encounter_id = d.encounter_id and vi.status = 'finalized' and d.created_at > vi.finalized_at)`;
    const self = inv && !notOnSelf ? sql`and i.id <> ${inv.id}::uuid` : sql``;
    const r = await tx.execute<{ id: string; medication_id: string; quantity: string; name: string; strength: string | null; tax_key: string | null }>(sql`
      select l.id, l.medication_id, l.quantity::text as quantity, m.name, m.strength, m.tax_key
        from dispense_line l
        join dispense d on d.id = l.dispense_id
        join medication m on m.id = l.medication_id
       where ${filter}
         and not exists (select 1 from invoice_line il join invoice i on i.id = il.invoice_id
                          where il.source = 'dispense' and il.source_id = l.id and i.status <> 'void' ${self})
         and not exists (select 1 from invoice_line pl join invoice pi on pi.id = pl.invoice_id
                          where pl.source = 'prescription' and pl.source_id = l.prescription_item_id and pi.status <> 'void')
       order by d.created_at, d.id, l.sort`);
    return r.rows;
  }

  private async priceDispensed(tx: Tx, ctx: BillingContext, inv: PricedInvoice, rows: Awaited<ReturnType<InvoicesService['dispensedCandidates']>>): Promise<DraftLine[]> {
    const lines: DraftLine[] = [];
    for (const x of rows) {
      const quantity = String(Number(x.quantity));
      lines.push({ source: 'dispense', sourceId: x.id, itemKind: 'medication', medicationId: x.medication_id, description: [x.name, x.strength].filter(Boolean).join(' '), quantity, payer: 'patient', ...(await this.priced(tx, ctx, inv, { itemKind: 'medication', medicationId: x.medication_id, taxKey: x.tax_key, quantity })) });
    }
    return lines;
  }

  /**
   * FR-PHM-003 when medications are charged as dispensed: the lines just dispensed go onto the
   * visit's draft invoice; when that invoice is already final, onto the patient's open draft
   * invoice without a visit at that site (a follow-up bill, created when there is something to
   * put on it) — together with any earlier follow-up line whose bill was voided. With no invoice
   * yet nothing is added now: invoicing the visit picks the dispensed lines up.
   */
  async chargeDispensed(tx: Tx, ctx: BillingContext, a: { encounterId: string; patientId: string; siteId: string; dispenseLineIds: string[] }): Promise<{ invoiceId: string | null; followUp: boolean; added: number }> {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    await lockVisitBilling(tx, a.encounterId);
    const [live] = await tx.select().from(invoice).where(and(eq(invoice.encounterId, a.encounterId), sql`${invoice.status} <> 'void'`)).for('update').limit(1);
    if (!live) return { invoiceId: null, followUp: false, added: 0 };
    let target: InvoiceRow = live;
    let followUp = false;
    let rows: Awaited<ReturnType<InvoicesService['dispensedCandidates']>>;
    if (live.status === 'draft') {
      rows = await this.dispensedCandidates(tx, { lineIds: a.dispenseLineIds }, live, true);
    } else {
      followUp = true;
      await lockFollowUpBilling(tx, a.patientId, a.siteId);
      const [open] = await tx
        .select()
        .from(invoice)
        .where(and(eq(invoice.patientId, a.patientId), eq(invoice.siteId, a.siteId), sql`${invoice.encounterId} is null`, eq(invoice.status, 'draft'), eq(invoice.currency, ctx.currency), eq(invoice.currencyDecimals, ctx.currencyDecimals)))
        .orderBy(desc(invoice.createdAt))
        .for('update')
        .limit(1);
      rows = await this.dispensedCandidates(tx, { patientId: a.patientId, siteId: a.siteId }, open ?? null, true);
      if (!rows.length) return { invoiceId: open?.id ?? null, followUp, added: 0 };
      if (open) target = open;
      else {
        const asOf = new Date();
        const serviceDate = todayIn(ctx.timezone, asOf);
        const [created] = await tx
          .insert(invoice)
          .values({ organizationId: tenantId, siteId: a.siteId, patientId: a.patientId, encounterId: null, status: 'draft', currency: ctx.currency, currencyDecimals: ctx.currencyDecimals, serviceDate, priceAsOf: asOf, note: live.number ? `Dispensed after invoice ${live.number}` : null, ...(await this.startingGuarantor(tx, a.patientId, serviceDate)), createdBy: p.userId, updatedBy: p.userId, rowVersion: 1 })
          .returning();
        target = created!;
        await this.audit.record(tx, { action: 'invoice.created', category: 'change', resourceType: 'invoice', resourceId: target.id, newValue: { totalMinor: 0, currency: target.currency }, metadata: { patientId: a.patientId, origin: 'dispense', after: live.id } });
      }
    }
    const lines = await this.priceDispensed(tx, ctx, target, rows);
    if (!lines.length) return { invoiceId: target.id, followUp, added: 0 };
    const [{ next }] = (await tx.select({ next: sql<number>`coalesce(max(${invoiceLine.sort}), -1) + 1`.mapWith(Number) }).from(invoiceLine).where(eq(invoiceLine.invoiceId, target.id))) as [{ next: number }];
    await this.insertLines(tx, tenantId, target.id, p.userId, lines, next);
    await this.allocate(tx, ctx, target);
    const row = await this.recalc(tx, target.id, p.userId);
    await this.audit.record(tx, { action: 'invoice.dispense_charged', category: 'change', resourceType: 'invoice', resourceId: target.id, newValue: { totalMinor: row.totalMinor, lines: lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })) }, metadata: { patientId: a.patientId, encounterId: a.encounterId, followUp } });
    return { invoiceId: target.id, followUp, added: lines.length };
  }

  /** FR-BIL-003: the visit's charges — default services, coded procedures, medications (prescribed or dispensed). */
  private async chargesFor(tx: Tx, ctx: BillingContext, enc: { id: string }, asOf: PricedInvoice & { id: string }): Promise<DraftLine[]> {
    const lines: DraftLine[] = [];
    const defaults = await tx.select().from(billingService).where(and(eq(billingService.active, true), eq(billingService.addToEveryEncounter, true))).orderBy(asc(billingService.code));
    for (const s of defaults) {
      lines.push({ source: 'encounter_default', sourceId: null, itemKind: 'service', serviceId: s.id, code: s.code, description: s.name, quantity: '1', payer: 'patient', ...(await this.priced(tx, ctx, asOf, { itemKind: 'service', serviceId: s.id, taxKey: s.taxKey, quantity: '1' })) });
    }
    const procs = await tx.select().from(encounterProcedure).where(eq(encounterProcedure.encounterId, enc.id)).orderBy(asc(encounterProcedure.performedAt));
    for (const pr of procs) {
      const system = pr.codeSystem?.split('@')[0] ?? null;
      const [s] = system && pr.code
        ? await tx.select().from(billingService).where(and(eq(billingService.active, true), sql`lower(${billingService.procedureSystem}) = lower(${system})`, sql`lower(${billingService.procedureCode}) = lower(${pr.code})`)).limit(1)
        : [];
      if (s) lines.push({ source: 'procedure', sourceId: pr.id, itemKind: 'service', serviceId: s.id, code: s.code, description: s.name, quantity: '1', payer: 'patient', ...(await this.priced(tx, ctx, asOf, { itemKind: 'service', serviceId: s.id, taxKey: s.taxKey, quantity: '1' })) });
      else lines.push({ source: 'procedure', sourceId: pr.id, itemKind: 'other', code: pr.code, description: pr.display, quantity: '1', payer: 'patient', ...(await this.priced(tx, ctx, asOf, { itemKind: 'other', quantity: '1' })) });
    }
    if (ctx.prescriptionCharges === 'prescribed') {
      // The prescription as signed — except that what the pharmacy closed, or the prescriber
      // cancelled after part was handed out, is charged as far as it was dispensed. A line
      // already charged as dispensed (the setting changed) is not charged again.
      const r = await tx.execute<{ id: string; medication_id: string | null; medication_name: string; strength: string | null; quantity: string | null; tax_key: string | null; dispensed: string; partial: boolean }>(sql`
        select i.id, i.medication_id, i.medication_name, i.strength, i.quantity::text as quantity, m.tax_key,
               coalesce((select sum(l.quantity) from dispense_line l where l.prescription_item_id = i.id), 0)::text as dispensed,
               (rx.status = 'cancelled' or exists (select 1 from dispense d where d.prescription_id = rx.id and d.closes_remainder)) as partial
          from prescription_item i
          join prescription rx on rx.id = i.prescription_id
          left join medication m on m.id = i.medication_id
         where rx.encounter_id = ${enc.id}::uuid and rx.status in ('finalized', 'cancelled')
           and not exists (select 1 from invoice_line il join invoice iv on iv.id = il.invoice_id join dispense_line dl on dl.id = il.source_id
                            where il.source = 'dispense' and dl.prescription_item_id = i.id and iv.status <> 'void')
         order by rx.created_at, i.sort`);
      for (const i of r.rows) {
        const quantity = i.partial ? String(Number(i.dispensed)) : i.quantity ? String(Number(i.quantity)) : '1';
        if (Number(quantity) <= 0) continue;
        const description = [i.medication_name, i.strength].filter(Boolean).join(' ');
        if (i.medication_id) lines.push({ source: 'prescription', sourceId: i.id, itemKind: 'medication', medicationId: i.medication_id, description, quantity, payer: 'patient', ...(await this.priced(tx, ctx, asOf, { itemKind: 'medication', medicationId: i.medication_id, taxKey: i.tax_key, quantity })) });
        else lines.push({ source: 'prescription', sourceId: i.id, itemKind: 'other', description, quantity, payer: 'patient', ...(await this.priced(tx, ctx, asOf, { itemKind: 'other', quantity })) });
      }
    }
    if (ctx.prescriptionCharges === 'dispensed') lines.push(...(await this.priceDispensed(tx, ctx, asOf, await this.dispensedCandidates(tx, { encounterId: enc.id }, asOf, false))));
    return lines;
  }

  /** Stored totals = the sum of the lines; every change bumps the row version. */
  private async recalc(tx: Tx, invoiceId: string, userId: string): Promise<InvoiceRow> {
    const [sums] = (await tx
      .select({ net: sql<number>`coalesce(sum(${invoiceLine.netMinor}), 0)`.mapWith(Number), tax: sql<number>`coalesce(sum(${invoiceLine.taxMinor}), 0)`.mapWith(Number), total: sql<number>`coalesce(sum(${invoiceLine.totalMinor}), 0)`.mapWith(Number) })
      .from(invoiceLine)
      .where(eq(invoiceLine.invoiceId, invoiceId))) as [{ net: number; tax: number; total: number }];
    const [row] = await tx.update(invoice).set({ subtotalMinor: sums.net, taxMinor: sums.tax, totalMinor: sums.total, updatedBy: userId, rowVersion: sql`${invoice.rowVersion} + 1` }).where(eq(invoice.id, invoiceId)).returning();
    return row!;
  }

  private async lockDraft(tx: Tx, id: string, rowVersion?: number) {
    const [inv] = await tx.select().from(invoice).where(eq(invoice.id, id)).for('update').limit(1);
    if (!inv) throw notFound('Invoice');
    if (inv.status !== 'draft') throw new ConflictException({ code: 'INVOICE_LOCKED', message: `This invoice is ${inv.status}; a finalized invoice is voided, never edited` });
    if (rowVersion !== undefined) staleIf(inv.rowVersion !== rowVersion);
    return inv;
  }

  private async insertLines(tx: Tx, tenantId: string, invoiceId: string, userId: string, lines: DraftLine[], startSort = 0) {
    if (!lines.length) return;
    await tx.insert(invoiceLine).values(lines.map((l, n) => ({ ...l, organizationId: tenantId, invoiceId, sort: startSort + n, createdBy: userId })));
  }

  // ---- create / regenerate ----------------------------------------------------------------------

  async create(dto: z.infer<typeof CreateSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const siteForCtx = dto.encounterId ? await this.db.withTenant(async (tx) => (await tx.select({ siteId: encounter.siteId }).from(encounter).where(eq(encounter.id, dto.encounterId!)).limit(1))[0]?.siteId) : dto.siteId;
    const ctx = await this.billing.load(siteForCtx);
    try {
      return await this.db.withTenant(async (tx) => {
        let enc: typeof encounter.$inferSelect | undefined;
        if (dto.encounterId) {
          // The encounter row lock orders invoicing after any in-flight signature or prescription.
          [enc] = await tx.select().from(encounter).where(eq(encounter.id, dto.encounterId)).for('share').limit(1);
          if (!enc) throw notFound('Encounter');
          if (enc.status === 'cancelled') throw new ConflictException({ code: 'ENCOUNTER_CANCELLED', message: 'A cancelled visit is not billed' });
          if (dto.patientId && dto.patientId !== enc.patientId) throw new BadRequestException({ code: 'INVOICE_INVALID', message: 'The patient is the visit\'s patient' });
          await lockVisitBilling(tx, enc.id);
        }
        const patientId = enc?.patientId ?? dto.patientId!;
        const [pt] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
        if (!pt) throw notFound('Patient');
        const siteId = enc?.siteId ?? (await resolveSite(tx, p, dto.siteId));
        // Prices apply as of the billing transaction — when the invoice is drafted (BR-009). The
        // instant is stored, so regenerating charges later re-prices at the same moment.
        const asOf = new Date();
        const serviceDate = todayIn(ctx.timezone, enc?.startedAt ?? asOf);
        // UC-05: the patient's guarantor valid on the service date, when there is exactly one.
        const [inv] = await tx
          .insert(invoice)
          .values({ organizationId: tenantId, siteId, patientId, encounterId: enc?.id ?? null, status: 'draft', currency: ctx.currency, currencyDecimals: ctx.currencyDecimals, serviceDate, priceAsOf: asOf, ...(await this.startingGuarantor(tx, patientId, serviceDate)), createdBy: p.userId, updatedBy: p.userId, rowVersion: 1 })
          .returning();
        if (enc) await this.insertLines(tx, tenantId, inv!.id, p.userId, await this.chargesFor(tx, ctx, enc, inv!));
        else if (ctx.prescriptionCharges === 'dispensed') {
          // A bill without a visit collects follow-up pharmacy lines nobody has billed yet.
          await lockFollowUpBilling(tx, patientId, siteId);
          await this.insertLines(tx, tenantId, inv!.id, p.userId, await this.priceDispensed(tx, ctx, inv!, await this.dispensedCandidates(tx, { patientId, siteId }, inv!, true)));
        }
        await this.allocate(tx, ctx, inv!);
        const row = await this.recalc(tx, inv!.id, p.userId);
        await this.audit.record(tx, { action: 'invoice.created', category: 'change', resourceType: 'invoice', resourceId: inv!.id, newValue: { totalMinor: row.totalMinor, currency: row.currency, payerId: row.payerId }, metadata: { patientId, encounterId: enc?.id ?? null } });
        return { id: inv!.id, status: row.status, rowVersion: row.rowVersion };
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, ONE_PER_ENCOUNTER);
    }
  }

  /**
   * Re-read the visit's charges and bring every line to the current tax configuration. Kept:
   * the cashier's own lines and any line with an authorized exception price (re-taxed, never
   * re-priced); every other line is generated again from the visit.
   */
  async regenerate(id: string, rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        // The visit's billing lock comes before the invoice's row lock — the order dispensing takes them in.
        const [peek] = await tx.select({ encounterId: invoice.encounterId, patientId: invoice.patientId, siteId: invoice.siteId }).from(invoice).where(eq(invoice.id, id)).limit(1);
        if (peek?.encounterId) await lockVisitBilling(tx, peek.encounterId);
        else if (peek) await lockFollowUpBilling(tx, peek.patientId, peek.siteId);
        const inv = await this.lockDraft(tx, id, rowVersion);
        const enc = inv.encounterId ? (await tx.select().from(encounter).where(eq(encounter.id, inv.encounterId)).for('share').limit(1))[0] : undefined;
        const before = await tx.select().from(invoiceLine).where(eq(invoiceLine.invoiceId, id)).orderBy(asc(invoiceLine.sort));
        // Without a visit there is nothing to generate lines from: every line stays (re-taxed).
        const kept = enc ? before.filter((l) => l.source === 'manual' || l.priceSource === 'exception') : before;
        const keptIds = kept.map((l) => l.id);
        await tx.delete(invoiceLine).where(and(eq(invoiceLine.invoiceId, id), keptIds.length ? notInArray(invoiceLine.id, keptIds) : undefined));
        for (const l of kept) await tx.update(invoiceLine).set(await this.repriced(tx, ctx, inv, l)).where(eq(invoiceLine.id, l.id));
        const covered = new Set(kept.map(chargeKey).filter(Boolean));
        // The cashier's "bill this to the other party" stays with the visit charge it was given for.
        const choices = new Map(before.filter((l) => l.payerOverrideReason && chargeKey(l)).map((l) => [chargeKey(l)!, { payer: l.payer, payerOverrideReason: l.payerOverrideReason, payerOverrideBy: l.payerOverrideBy }]));
        const carry = (l: DraftLine): DraftLine => {
          const c = inv.payerId ? choices.get(chargeKey(l) ?? '') : undefined;
          return c ? { ...l, ...c } : l;
        };
        const fresh = enc
          ? (await this.chargesFor(tx, ctx, enc, inv)).filter((l) => !covered.has(chargeKey(l))).map(carry)
          : ctx.prescriptionCharges === 'dispensed'
            ? await this.priceDispensed(tx, ctx, inv, await this.dispensedCandidates(tx, { patientId: inv.patientId, siteId: inv.siteId }, inv, true))
            : [];
        await this.insertLines(tx, tenantId, id, p.userId, fresh, kept.length ? Math.max(...kept.map((l) => l.sort)) + 1 : 0);
        await this.allocate(tx, ctx, inv);
        const row = await this.recalc(tx, id, p.userId);
        await this.audit.record(tx, { action: 'invoice.charges_regenerated', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: { totalMinor: inv.totalMinor, lines: before.map(lineAudit) }, newValue: { totalMinor: row.totalMinor, kept: kept.length, generated: fresh.length } });
        return { id, rowVersion: row.rowVersion };
      }),
    );
  }

  private async siteOf(id: string): Promise<string | undefined> {
    return this.db.withTenant(async (tx) => (await tx.select({ siteId: invoice.siteId }).from(invoice).where(eq(invoice.id, id)).limit(1))[0]?.siteId);
  }

  // ---- lines -----------------------------------------------------------------------------------

  async addLine(id: string, dto: z.infer<typeof AddLineSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const inv = await this.lockDraft(tx, id);
        let line: DraftLine;
        if (dto.serviceId) {
          const [s] = await tx.select().from(billingService).where(eq(billingService.id, dto.serviceId)).limit(1);
          if (!s || !s.active) throw notFound('Service');
          line = { source: 'manual', itemKind: 'service', serviceId: s.id, code: s.code, description: s.name, quantity: dto.quantity, payer: 'patient', ...(await this.priced(tx, ctx, inv, { itemKind: 'service', serviceId: s.id, taxKey: s.taxKey, quantity: dto.quantity }, true)) };
        } else {
          const [m] = await tx.select().from(medication).where(eq(medication.id, dto.medicationId!)).limit(1);
          if (!m || !m.active) throw notFound('Medication');
          line = { source: 'manual', itemKind: 'medication', medicationId: m.id, description: [m.name, m.strength].filter(Boolean).join(' '), quantity: dto.quantity, payer: 'patient', ...(await this.priced(tx, ctx, inv, { itemKind: 'medication', medicationId: m.id, taxKey: m.taxKey, quantity: dto.quantity }, true)) };
        }
        const [{ next }] = (await tx.select({ next: sql<number>`coalesce(max(${invoiceLine.sort}), -1) + 1`.mapWith(Number) }).from(invoiceLine).where(eq(invoiceLine.invoiceId, id))) as [{ next: number }];
        await this.insertLines(tx, tenantId, id, p.userId, [line], next);
        await this.allocate(tx, ctx, inv);
        const row = await this.recalc(tx, id, p.userId);
        await this.audit.record(tx, { action: 'invoice.line_added', category: 'change', resourceType: 'invoice', resourceId: id, newValue: { description: line.description, quantity: line.quantity, unitPriceMinor: line.unitPriceMinor } });
        return { id, rowVersion: row.rowVersion };
      }),
    );
  }

  /** Change the quantity, or replace an unpriced charge (e.g. an uncoded procedure) by a catalog service. */
  async updateLine(id: string, lineId: string, dto: z.infer<typeof UpdateLineSchema>) {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const inv = await this.lockDraft(tx, id, dto.rowVersion);
        const [before] = await tx.select().from(invoiceLine).where(and(eq(invoiceLine.id, lineId), eq(invoiceLine.invoiceId, id))).limit(1);
        if (!before) throw notFound('Invoice line');
        const quantity = dto.quantity ?? before.quantity;
        if (before.source !== 'manual' && quantityMilli(quantity) < quantityMilli(before.quantity) && !dto.reason) throw reasonRequired();
        let set: Partial<typeof invoiceLine.$inferInsert>;
        if (dto.serviceId) {
          const [s] = await tx.select().from(billingService).where(eq(billingService.id, dto.serviceId)).limit(1);
          if (!s || !s.active) throw notFound('Service');
          // Another item: a choice made for the old one (who pays it, and why) does not carry over.
          set = { itemKind: 'service', serviceId: s.id, medicationId: null, code: s.code, description: s.name, quantity, priceExceptionReason: null, priceExceptionBy: null, payer: 'patient', payerOverrideReason: null, payerOverrideBy: null, ...(await this.priced(tx, ctx, inv, { itemKind: 'service', serviceId: s.id, taxKey: s.taxKey, quantity }, true)) };
        } else {
          set = { quantity, ...(await this.repriced(tx, ctx, inv, before, quantity, true)) };
        }
        await tx.update(invoiceLine).set(set).where(eq(invoiceLine.id, lineId));
        // Another service may be another kind of charge for the contract.
        await this.allocate(tx, ctx, inv);
        const [after] = await tx.select().from(invoiceLine).where(eq(invoiceLine.id, lineId)).limit(1);
        const row = await this.recalc(tx, id, p.userId);
        await this.audit.record(tx, { action: 'invoice.line_changed', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: lineAudit(before), newValue: lineAudit(after!), metadata: dto.reason ? { reason: dto.reason } : undefined });
        return { id, rowVersion: row.rowVersion };
      }),
    );
  }

  async removeLine(id: string, lineId: string, q: z.infer<typeof RemoveLineQuery>) {
    const p = this.ctx.requirePrincipal();
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        await this.lockDraft(tx, id, q.rowVersion);
        const [before] = await tx.select().from(invoiceLine).where(and(eq(invoiceLine.id, lineId), eq(invoiceLine.invoiceId, id))).limit(1);
        if (!before) throw notFound('Invoice line');
        if (before.source !== 'manual' && !q.reason) throw reasonRequired();
        await tx.delete(invoiceLine).where(eq(invoiceLine.id, lineId));
        const row = await this.recalc(tx, id, p.userId);
        await this.audit.record(tx, { action: 'invoice.line_removed', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: lineAudit(before), metadata: q.reason ? { reason: q.reason } : undefined });
        return { id, rowVersion: row.rowVersion };
      }),
    );
  }

  /** "Missing tariff: invoice not finalized until resolved or an authorized exception is applied" (UC-05). */
  async priceException(id: string, lineId: string, dto: z.infer<typeof ExceptionSchema>) {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        await this.lockDraft(tx, id, dto.rowVersion);
        const [before] = await tx.select().from(invoiceLine).where(and(eq(invoiceLine.id, lineId), eq(invoiceLine.invoiceId, id))).limit(1);
        if (!before) throw notFound('Invoice line');
        const tax = taxFor(ctx, before.taxKey);
        const amounts = safeLineAmounts(before.quantity, dto.unitPriceMinor, tax.rateBp, tax.inclusive);
        if (!amounts) throw tooLarge();
        const [after] = await tx
          .update(invoiceLine)
          .set({ unitPriceMinor: dto.unitPriceMinor, priceSource: 'exception', tariffId: null, priceExceptionReason: dto.reason, priceExceptionBy: p.userId, taxRateBp: tax.rateBp, taxInclusive: tax.inclusive, ...amounts })
          .where(eq(invoiceLine.id, lineId))
          .returning();
        const row = await this.recalc(tx, id, p.userId);
        await this.audit.record(tx, { action: 'invoice.price_exception', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: lineAudit(before), newValue: lineAudit(after!), metadata: { reason: dto.reason } });
        return { id, rowVersion: row.rowVersion };
      }),
    );
  }

  // ---- guarantor and split (FR-BIL-014, UC-05) --------------------------------------------------

  /**
   * Choose the visit's guarantor (one of the patient's enrolments) or none — self-pay. The lines
   * are allocated again from the contract; a choice made line by line for the previous guarantor
   * does not carry over. A guarantor that does not cover the service date is refused with why.
   */
  async setPayer(id: string, dto: z.infer<typeof PayerSchema>) {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const inv = await this.lockDraft(tx, id, dto.rowVersion);
        let cov: Coverage | undefined;
        if (dto.patientPayerId) {
          cov = await coverageOf(tx, dto.patientPayerId, inv.serviceDate);
          if (!cov || cov.patientId !== inv.patientId) throw notFound('Enrolment');
          if (!cov.valid) throw new ConflictException({ code: 'PAYER_COVERAGE_INVALID', message: 'This guarantor does not cover the service date', problem: cov.problem });
        }
        const next = { ...inv, payerId: cov?.payerId ?? null, patientPayerId: cov?.patientPayerId ?? null };
        const changed = next.patientPayerId !== inv.patientPayerId;
        let result: Awaited<ReturnType<InvoicesService['allocate']>>;
        if (!next.patientPayerId) {
          // Self-pay: every line back to the patient first — the database refuses payer lines
          // without a guarantor — then the guarantor goes.
          result = await this.allocate(tx, ctx, next, { audit: false });
          if (changed) await tx.update(invoice).set({ payerId: null, patientPayerId: null, updatedBy: p.userId }).where(eq(invoice.id, id));
        } else {
          if (changed) await tx.update(invoice).set({ payerId: next.payerId, patientPayerId: next.patientPayerId, updatedBy: p.userId }).where(eq(invoice.id, id));
          // A choice made line by line for the previous guarantor does not carry over.
          result = await this.allocate(tx, ctx, next, { clearOverrides: changed, audit: false });
        }
        const row = await this.recalc(tx, id, p.userId);
        await this.audit.record(tx, { action: 'invoice.payer_set', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: { payerId: inv.payerId, patientPayerId: inv.patientPayerId }, newValue: { payerId: next.payerId, patientPayerId: next.patientPayerId, memberId: cov?.memberId ?? null, moves: result.moves }, metadata: { patientId: inv.patientId } });
        return { id, rowVersion: row.rowVersion, moved: result.moved };
      }),
    );
  }

  /** Allocate again from the contract (after the contract, the enrolment or a category changed). */
  async reallocate(id: string, rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const inv = await this.lockDraft(tx, id, rowVersion);
        const { moved, moves } = await this.allocate(tx, ctx, inv, { audit: false });
        const row = await this.recalc(tx, id, p.userId);
        if (moved) await this.audit.record(tx, { action: 'invoice.reallocated', category: 'change', resourceType: 'invoice', resourceId: id, newValue: { moves, totalMinor: row.totalMinor }, metadata: { patientId: inv.patientId } });
        return { id, rowVersion: row.rowVersion, moved };
      }),
    );
  }

  /**
   * Bill one line to the other party than the contract says (the payer declined it, or agreed
   * to cover it exceptionally) — with a reason; choosing the contract's party again clears it.
   * The line is priced from the list of the party that now pays it.
   */
  async setLinePayer(id: string, lineId: string, dto: z.infer<typeof LinePayerSchema>) {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.guarded(() =>
      this.db.withTenant(async (tx) => {
        const inv = await this.lockDraft(tx, id, dto.rowVersion);
        if (!inv.patientPayerId) throw new ConflictException({ code: 'PAYER_REQUIRED', message: 'Choose the visit\'s guarantor first' });
        const [before] = await tx.select().from(invoiceLine).where(and(eq(invoiceLine.id, lineId), eq(invoiceLine.invoiceId, id))).limit(1);
        if (!before) throw notFound('Invoice line');
        const cov = (await coverageOf(tx, inv.patientPayerId, inv.serviceDate))!;
        if (dto.payer === 'payer' && !cov.valid) throw new ConflictException({ code: 'PAYER_COVERAGE_INVALID', message: 'This guarantor does not cover the service date', problem: cov.problem });
        const contract = contractParty(before, cov, await categoriesOf(tx, [before]));
        if (dto.payer !== contract && !dto.reason) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Billing a line against the contract needs a reason' });
        // Sending the payer a charge its contract does not cover is an authorized decision
        // (like a price exception); declining a covered charge to the patient is the cashier's.
        if (dto.payer === 'payer' && contract === 'patient' && !p.permissions.has('billing.void_refund.authorize')) {
          throw new ForbiddenException({ code: 'AUTHORIZATION_REQUIRED', message: 'Billing an uncovered charge to the payer needs someone who authorizes exceptions' });
        }
        const reason = dto.payer === contract ? null : dto.reason!;
        const list = dto.payer === 'payer' ? cov.priceList : 'self_pay';
        const pricing = await this.pricedFor(tx, ctx, inv, before, dto.payer, list, true);
        const [after] = await tx.update(invoiceLine).set({ payer: dto.payer, payerOverrideReason: reason, payerOverrideBy: reason ? p.userId : null, ...pricing }).where(eq(invoiceLine.id, lineId)).returning();
        const row = await this.recalc(tx, id, p.userId);
        await this.audit.record(tx, { action: 'invoice.line_payer_set', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: { ...lineAudit(before), payer: before.payer }, newValue: { ...lineAudit(after!), payer: after!.payer }, metadata: reason ? { reason, contract } : { contract } });
        return { id, rowVersion: row.rowVersion };
      }),
    );
  }

  // ---- finalize / void ---------------------------------------------------------------------------

  async finalize(id: string, rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const ctx = await this.billing.load(await this.siteOf(id));
    try {
      return await this.db.withTenant(async (tx) => {
        const inv = await this.lockDraft(tx, id, rowVersion);
        const lines = await tx.select().from(invoiceLine).where(eq(invoiceLine.invoiceId, id));
        const { problems } = await this.problems(tx, ctx, inv, lines);
        if (problems.length) throw new BadRequestException({ code: 'INVOICE_INCOMPLETE', message: 'Some lines need attention before the invoice is final', problems });
        const year = todayIn(ctx.timezone).slice(0, 4);
        const number = documentNumber(ctx.invoicePrefix, year, await nextCounter(tx, tenantId, 'invoice', year));
        const [after] = await tx.update(invoice).set({ status: 'finalized', number, finalizedAt: new Date(), finalizedBy: p.userId, updatedBy: p.userId, rowVersion: inv.rowVersion + 1 }).where(eq(invoice.id, id)).returning();
        // The payer's part became a claim (a receivable) as the invoice was finalized (0011).
        const [claim] = await tx.select({ id: payerClaim.id, amountMinor: payerClaim.amountMinor }).from(payerClaim).where(eq(payerClaim.invoiceId, id)).limit(1);
        await this.audit.record(tx, { action: 'invoice.finalized', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: { status: 'draft' }, newValue: { status: 'finalized', number, totalMinor: after!.totalMinor, taxMinor: after!.taxMinor, claimMinor: claim?.amountMinor ?? 0 }, metadata: { patientId: inv.patientId, payerId: inv.payerId, claimId: claim?.id ?? null } });
        return { id, status: after!.status, number, rowVersion: after!.rowVersion, claimId: claim?.id ?? null };
      });
    } catch (e) {
      if (e instanceof BadRequestException || e instanceof ConflictException) throw e;
      rethrowDbGuard(e);
    }
  }

  /**
   * What blocks finalization, line by line. A line taxed at a rate that is no longer the
   * configured one (the rate changed, or was added, after the line was priced) is never
   * finalized silently: re-reading the charges applies the current rate.
   */
  private async problems(tx: Tx, ctx: BillingContext, inv: AllocatedInvoice, lines: InvoiceLineRow[]): Promise<{ problems: { lineId: string | null; code: string }[]; coverage: Coverage | null }> {
    const out: { lineId: string | null; code: string }[] = [];
    if (!lines.length) out.push({ lineId: null, code: 'INVOICE_EMPTY' });
    // UC-05: the guarantor must cover the service date, and each line must sit where the
    // contract (or the cashier's recorded choice) puts it, at that party's prices.
    const coverage = inv.patientPayerId ? ((await coverageOf(tx, inv.patientPayerId, inv.serviceDate)) ?? null) : null;
    if (coverage && !coverage.valid) out.push({ lineId: null, code: 'PAYER_COVERAGE_INVALID' });
    // The patient's deposits may not exceed the patient's part once the invoice is final (BR-018).
    const patientPart = lines.filter((l) => l.payer === 'patient').reduce((sum, l) => sum + l.totalMinor, 0);
    const deposits = Number((await tx.execute<{ v: string }>(sql`select app.invoice_party_paid(${inv.id}::uuid, 'patient')::text as v`)).rows[0]!.v);
    if (deposits > patientPart) out.push({ lineId: null, code: 'DEPOSIT_EXCEEDS_PATIENT_PART' });
    const cats = await categoriesOf(tx, lines);
    for (const l of lines) {
      if (l.unitPriceMinor === null) out.push({ lineId: l.id, code: 'PRICE_MISSING' });
      else if (!safeLineAmounts(l.quantity, l.unitPriceMinor, l.taxRateBp, l.taxInclusive)) out.push({ lineId: l.id, code: 'AMOUNT_TOO_LARGE' });
      if (l.taxKey) {
        const now = taxFor(ctx, l.taxKey);
        if (now.problem) out.push({ lineId: l.id, code: 'TAX_RATE_UNKNOWN' });
        else if (now.rateBp !== l.taxRateBp || now.inclusive !== l.taxInclusive) out.push({ lineId: l.id, code: 'TAX_RATE_CHANGED' });
      }
      const want = expectedAllocation(l, coverage, cats);
      if (want.payer !== l.payer || want.priceList !== l.priceList) out.push({ lineId: l.id, code: 'PAYER_ALLOCATION' });
    }
    return { problems: out, coverage };
  }

  async void(id: string, reason: string) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [inv] = await tx.select().from(invoice).where(eq(invoice.id, id)).for('update').limit(1);
        if (!inv) throw notFound('Invoice');
        if (inv.status === 'void') throw new ConflictException({ code: 'INVOICE_STATE', message: 'This invoice is already void' });
        const [after] = await tx.update(invoice).set({ status: 'void', voidAt: new Date(), voidBy: p.userId, voidReason: reason, updatedBy: p.userId, rowVersion: inv.rowVersion + 1 }).where(eq(invoice.id, id)).returning();
        await this.audit.record(tx, { action: 'invoice.voided', category: 'change', resourceType: 'invoice', resourceId: id, oldValue: { status: inv.status, number: inv.number, totalMinor: inv.totalMinor }, newValue: { status: 'void', reason }, metadata: { patientId: inv.patientId } });
        return { id, status: after!.status };
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e);
    }
  }

  // ---- read ----------------------------------------------------------------------------------------

  async get(id: string) {
    const ctx = await this.billing.load(await this.siteOf(id));
    return this.db.withTenant(async (tx) => {
      const view = await this.view(tx, id, ctx);
      await logRead(this.audit, tx, 'invoice.viewed', 'invoice', id, { patientId: view.invoice.patientId });
      return view;
    });
  }

  private async view(tx: Tx, id: string, ctx: BillingContext) {
    const [inv] = await tx.select().from(invoice).where(eq(invoice.id, id)).limit(1);
    if (!inv) throw notFound('Invoice');
    const lines = await tx.select().from(invoiceLine).where(eq(invoiceLine.invoiceId, id)).orderBy(asc(invoiceLine.sort), asc(invoiceLine.createdAt));
    const pays = await tx.select({ p: payment, by: appUser.displayName }).from(payment).innerJoin(appUser, eq(appUser.id, payment.receivedBy)).where(eq(payment.invoiceId, id)).orderBy(asc(payment.receivedAt));
    const [pt] = await tx.select().from(patient).where(eq(patient.id, inv.patientId)).limit(1);
    const paid = pays.reduce((s, r) => s + (r.p.kind === 'payment' ? r.p.amountMinor : -r.p.amountMinor), 0);
    const balances = await balancesOf(tx, id);
    const draft = inv.status === 'draft';
    const checked = draft ? await this.problems(tx, ctx, inv, lines) : { problems: [], coverage: inv.patientPayerId ? ((await coverageOf(tx, inv.patientPayerId, inv.serviceDate)) ?? null) : null };
    const [claim] = await tx.select().from(payerClaim).where(eq(payerClaim.invoiceId, id)).limit(1);
    const refunded = new Map<string, number>();
    for (const r of pays) if (r.p.refundOf) refunded.set(r.p.refundOf, (refunded.get(r.p.refundOf) ?? 0) + r.p.amountMinor);
    const taxSummary = [...lines.reduce((m, l) => {
      if (!l.taxRateBp) return m;
      const k = `${l.taxKey}|${l.taxRateBp}|${l.taxInclusive}`;
      const cur = m.get(k) ?? { taxKey: l.taxKey, rateBp: l.taxRateBp, inclusive: l.taxInclusive, baseMinor: 0, taxMinor: 0, label: ctx.taxes.find((t) => t.key === l.taxKey)?.label ?? l.taxKey };
      cur.baseMinor += l.netMinor;
      cur.taxMinor += l.taxMinor;
      return m.set(k, cur);
    }, new Map<string, { taxKey: string | null; rateBp: number; inclusive: boolean; baseMinor: number; taxMinor: number; label: string | null }>()).values()];
    return {
      invoice: inv,
      patient: pt ? { id: pt.id, mrn: pt.mrn, displayName: displayName(pt), sex: pt.sex, dateOfBirth: pt.dateOfBirth, phone: pt.phone } : null,
      lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity) })),
      payments: pays.map((r) => ({ ...r.p, receivedByName: r.by, refundedMinor: refunded.get(r.p.id) ?? 0 })),
      paidMinor: paid,
      ...balances,
      taxSummary,
      problems: checked.problems,
      /** The visit's guarantor as judged on the service date (null: self-pay). */
      guarantor: checked.coverage,
      /** The patient's enrolments, to choose the guarantor from (drafts only). */
      enrolments: draft ? await coverages(tx, { patientId: inv.patientId }, inv.serviceDate) : [],
      claim: claim ? claimView(claim, inv.status, balances) : null,
      /** Medications are charged as dispensed and the pharmacy has not dispensed all of the visit's prescriptions yet. */
      pendingDispense: inv.status === 'draft' && inv.encounterId && ctx.prescriptionCharges === 'dispensed' ? await pendingDispenseCount(tx, inv.encounterId) : 0,
    };
  }

  /** FR-BIL-004/008: the printable invoice with the clinic's identity. */
  async print(id: string) {
    const siteId = await this.siteOf(id);
    const ctx = await this.billing.load(siteId);
    // FR-ADM-011: the letterhead and the invoice's options; the patient's address only when printed.
    const tpl = await this.templates.forSite(siteId ?? null);
    return this.db.withTenant(async (tx) => {
      const v = await this.view(tx, id, ctx);
      const [org] = await tx.select({ name: organization.name, legalName: organization.legalName, address: organization.address, phone: organization.phone, email: organization.email, taxIdentifier: organization.facilityIdentifier, taxIdentifierLabel: organization.facilityIdentifierLabel }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, v.invoice.siteId)).limit(1);
      const [pt] = tpl.invoice.showPatientAddress ? await tx.select({ address: patient.address }).from(patient).where(eq(patient.id, v.invoice.patientId)).limit(1) : [];
      await logRead(this.audit, tx, 'invoice.printed', 'invoice', id, { patientId: v.invoice.patientId });
      return { ...v, template: { header: tpl.header, document: tpl.invoice }, patientAddress: pt?.address ?? null, clinic: org, site: s };
    });
  }

  async list(q: z.infer<typeof ListSchema>) {
    return this.db.withTenant(async (tx) => {
      const where = [];
      const statuses = q.status?.split(',').filter((s): s is InvoiceRow['status'] => ['draft', 'finalized', 'void'].includes(s));
      if (statuses?.length) where.push(inArray(invoice.status, statuses));
      if (q.patientId) where.push(eq(invoice.patientId, q.patientId));
      const paid = sql<number>`app.invoice_paid_minor(${invoice.id})`.mapWith(Number);
      const balance = balanceSql();
      // Open at the desk: drafts, and final invoices the patient has not settled (what a payer
      // still owes is followed under receivables).
      if (q.openOnly === 'true') where.push(sql`${invoice.status} <> 'void' and (${invoice.status} = 'draft' or app.invoice_portion(${invoice.id}, 'patient') > app.invoice_party_paid(${invoice.id}, 'patient'))`);
      const rows = await tx
        .select({ inv: invoice, paid, balance, patientBalance: sql<number>`(case when ${invoice.status} = 'void' then 0 else app.invoice_portion(${invoice.id}, 'patient') - app.invoice_party_paid(${invoice.id}, 'patient') end)`.mapWith(Number), payerName: payer.name, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName })
        .from(invoice)
        .innerJoin(patient, eq(patient.id, invoice.patientId))
        .leftJoin(payer, eq(payer.id, invoice.payerId))
        .where(where.length ? and(...where) : undefined)
        .orderBy(desc(invoice.createdAt))
        .limit(q.limit);
      await logRead(this.audit, tx, 'invoice.list_viewed', 'invoice', undefined, { results: rows.length });
      return rows.map((r) => ({ ...r.inv, paidMinor: r.paid, balanceMinor: r.balance, patientBalanceMinor: r.patientBalance, payerName: r.payerName, patient: { id: r.inv.patientId, mrn: r.mrn, displayName: displayName(r) } }));
    });
  }

  /** Cashier worklist: signed visits of the day without a live invoice. */
  async worklist(date?: string) {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load();
    return this.db.withTenant(async (tx) => {
      const siteId = await resolveSite(tx, p, undefined);
      const day = date ?? todayIn(ctx.timezone);
      const startedDay = sql`(${encounter.startedAt} at time zone ${ctx.timezone})::date`;
      const rows = await tx
        .select({ id: encounter.id, status: encounter.status, startedAt: encounter.startedAt, finalizedAt: encounter.finalizedAt, patientId: patient.id, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName, practitionerName: appUser.displayName })
        .from(encounter)
        .innerJoin(patient, eq(patient.id, encounter.patientId))
        .innerJoin(appUser, eq(appUser.id, encounter.practitionerUserId))
        .where(and(eq(encounter.siteId, siteId), inArray(encounter.status, [...SIGNED]), sql`${startedDay} = ${day}::date`, sql`not exists (select 1 from invoice i where i.encounter_id = ${encounter.id} and i.status <> 'void')`))
        .orderBy(asc(encounter.finalizedAt));
      await logRead(this.audit, tx, 'billing.worklist_viewed', 'encounter', undefined, { results: rows.length, date: day });
      return { date: day, toBill: rows.map((r) => ({ ...r, patientName: displayName(r) })) };
    });
  }
}

const lineAudit = (l: InvoiceLineRow) => ({ id: l.id, description: l.description, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, priceSource: l.priceSource, totalMinor: l.totalMinor, payer: l.payer, payerOverrideReason: l.payerOverrideReason });

export type ClaimStatus = 'open' | 'submitted' | 'partially_paid' | 'paid' | 'written_off' | 'void';
/** A claim's state follows from its invoice, submission, payments and write-off. */
export function claimStatus(c: Pick<PayerClaimRow, 'submittedOn' | 'writtenOffMinor'>, invoiceStatus: string, paidMinor: number, outstandingMinor: number): ClaimStatus {
  if (invoiceStatus === 'void') return 'void';
  if (outstandingMinor <= 0) return c.writtenOffMinor > 0 ? 'written_off' : 'paid';
  if (paidMinor > 0) return 'partially_paid';
  return c.submittedOn ? 'submitted' : 'open';
}
function claimView(c: PayerClaimRow, invoiceStatus: string, b: { payerPaidMinor: number; payerBalanceMinor: number }) {
  return { ...c, paidMinor: b.payerPaidMinor, outstandingMinor: b.payerBalanceMinor, status: claimStatus(c, invoiceStatus, b.payerPaidMinor, b.payerBalanceMinor) };
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class InvoicesController {
  constructor(@Inject(InvoicesService) private readonly svc: InvoicesService) {}

  @Get('billing/worklist')
  @RequirePermission('billing.invoice.create')
  worklist(@Query(new ZodValidationPipe(z.object({ date: CalendarDay.optional() }))) q: { date?: string }) {
    return this.svc.worklist(q.date);
  }

  @Get('invoices')
  @RequirePermission('billing.invoice.read')
  list(@Query(new ZodValidationPipe(ListSchema)) q: z.infer<typeof ListSchema>) {
    return this.svc.list(q);
  }

  @Post('invoices')
  @HttpCode(201)
  @RequirePermission('billing.invoice.create')
  create(@Body(new ZodValidationPipe(CreateSchema)) dto: z.infer<typeof CreateSchema>) {
    return this.svc.create(dto);
  }

  @Get('invoices/:id')
  @RequirePermission('billing.invoice.read')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  @Get('invoices/:id/print')
  @RequirePermission('billing.invoice.read')
  print(@Param('id', Id) id: string) {
    return this.svc.print(id);
  }

  @Post('invoices/:id/regenerate')
  @HttpCode(200)
  @RequirePermission('billing.invoice.create')
  regenerate(@Param('id', Id) id: string, @Body(new ZodValidationPipe(FinalizeSchema)) dto: { rowVersion: number }) {
    return this.svc.regenerate(id, dto.rowVersion);
  }

  @Post('invoices/:id/lines')
  @HttpCode(201)
  @RequirePermission('billing.invoice.create')
  addLine(@Param('id', Id) id: string, @Body(new ZodValidationPipe(AddLineSchema)) dto: z.infer<typeof AddLineSchema>) {
    return this.svc.addLine(id, dto);
  }

  @Patch('invoices/:id/lines/:lineId')
  @RequirePermission('billing.invoice.create')
  updateLine(@Param('id', Id) id: string, @Param('lineId', Id) lineId: string, @Body(new ZodValidationPipe(UpdateLineSchema)) dto: z.infer<typeof UpdateLineSchema>) {
    return this.svc.updateLine(id, lineId, dto);
  }

  @Delete('invoices/:id/lines/:lineId')
  @RequirePermission('billing.invoice.create')
  removeLine(@Param('id', Id) id: string, @Param('lineId', Id) lineId: string, @Query(new ZodValidationPipe(RemoveLineQuery)) q: z.infer<typeof RemoveLineQuery>) {
    return this.svc.removeLine(id, lineId, q);
  }

  @Post('invoices/:id/lines/:lineId/price-exception')
  @HttpCode(200)
  @RequirePermission('billing.void_refund.authorize')
  priceException(@Param('id', Id) id: string, @Param('lineId', Id) lineId: string, @Body(new ZodValidationPipe(ExceptionSchema)) dto: z.infer<typeof ExceptionSchema>) {
    return this.svc.priceException(id, lineId, dto);
  }

  @Put('invoices/:id/payer')
  @RequirePermission('billing.invoice.create')
  setPayer(@Param('id', Id) id: string, @Body(new ZodValidationPipe(PayerSchema)) dto: z.infer<typeof PayerSchema>) {
    return this.svc.setPayer(id, dto);
  }

  @Post('invoices/:id/allocate')
  @HttpCode(200)
  @RequirePermission('billing.invoice.create')
  reallocate(@Param('id', Id) id: string, @Body(new ZodValidationPipe(FinalizeSchema)) dto: { rowVersion: number }) {
    return this.svc.reallocate(id, dto.rowVersion);
  }

  @Put('invoices/:id/lines/:lineId/payer')
  @RequirePermission('billing.invoice.create')
  setLinePayer(@Param('id', Id) id: string, @Param('lineId', Id) lineId: string, @Body(new ZodValidationPipe(LinePayerSchema)) dto: z.infer<typeof LinePayerSchema>) {
    return this.svc.setLinePayer(id, lineId, dto);
  }

  @Post('invoices/:id/finalize')
  @HttpCode(200)
  @RequirePermission('billing.invoice.create')
  finalize(@Param('id', Id) id: string, @Body(new ZodValidationPipe(FinalizeSchema)) dto: { rowVersion: number }) {
    return this.svc.finalize(id, dto.rowVersion);
  }

  @Post('invoices/:id/void')
  @HttpCode(200)
  @RequirePermission('billing.void_refund.authorize')
  void(@Param('id', Id) id: string, @Body(new ZodValidationPipe(VoidSchema)) dto: { reason: string }) {
    return this.svc.void(id, dto.reason);
  }
}

