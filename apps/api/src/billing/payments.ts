import { DocumentTemplatesService } from '../configuration/document-templates.js';
import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { displayName, logRead, nextCounter, notFound, pgConstraint, resolveSite, rethrowDbGuard, todayIn, userHolds } from '../clinical/clinical-common.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { pgCode } from '../db/pg-errors.js';
import { appUser, cashierClosing, invoice, organization, patient, payer, payerClaim, payment, rolePermission, site, userRole, type PaymentRow } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { balancesOf } from './balances.js';
import { BillingContextService, documentNumber, type BillingContext } from './billing-context.js';

const IdempotencyKey = z.string().trim().min(8).max(100);
const PaySchema = z.object({
  amountMinor: z.number().int().positive().max(1_000_000_000_000),
  method: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  reference: z.string().trim().max(100).optional().nullable().transform((v) => (v ? v : null)),
  /** The same key for a retried request (double click, flaky network) → the same payment (UAT-012). */
  idempotencyKey: IdempotencyKey,
  /** FR-BIL-014: the patient, or the invoice's guarantor settling its claim. */
  party: z.enum(['patient', 'payer']).default('patient'),
});
const RefundSchema = z.object({
  amountMinor: z.number().int().positive().max(1_000_000_000_000),
  reason: z.string().trim().min(3).max(500),
  method: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/).optional(),
  reference: z.string().trim().max(100).optional().nullable().transform((v) => (v ? v : null)),
  idempotencyKey: IdempotencyKey,
  /** The cashier who hands the money back — the refund reduces their closing. Default: whoever records it. */
  paidOutBy: z.string().uuid().optional(),
});

/** Everything a retried request must repeat to be the same payment. */
interface Expected {
  invoiceId: string;
  kind: 'payment' | 'refund';
  party: 'patient' | 'payer';
  amountMinor: number;
  method: string;
  reference: string | null;
  refundOf: string | null;
  receivedBy: string;
  authorizedBy: string | null;
}
const CloseSchema = z.object({
  /** What the cashier counted / confirmed, per payment method, in minor units. */
  declared: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,30}$/), z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000)),
  note: z.string().trim().max(1000).optional().nullable().transform((v) => (v ? v : null)),
});

/**
 * Payments, deposits, refunds and cashier closing (FR-BIL-006…010, 012; BR-011, BR-018).
 * Manual methods: a recorded payment IS the validated payment (BR-011) — gateways, which need
 * a pending state, come later. Every amount is reconcilable from these rows alone.
 */
@Injectable()
export class PaymentsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
    @Inject(DocumentTemplatesService) private readonly templates: DocumentTemplatesService,
  ) {}

  private method(ctx: BillingContext, key: string, reference: string | null) {
    const m = ctx.methods.find((x) => x.key === key && x.active);
    if (!m) throw new BadRequestException({ code: 'PAYMENT_METHOD_UNKNOWN', message: 'Choose one of the clinic\'s payment methods' });
    if (m.requiresReference && !reference) throw new BadRequestException({ code: 'PAYMENT_REFERENCE_REQUIRED', message: `${m.label} needs a reference (slip or transaction number)` });
    return m;
  }

  private async siteOfInvoice(id: string) {
    return this.db.withTenant(async (tx) => (await tx.select({ siteId: invoice.siteId }).from(invoice).where(eq(invoice.id, id)).limit(1))[0]?.siteId);
  }

  /**
   * A retried request (double click, flaky network — UAT-012) returns the payment it already
   * made, in the same shape; the key reused for anything else is refused. Called with the
   * invoice row locked, so a retry waits for the first request instead of racing it.
   */
  private async replay(tx: Tx, key: string, e: Expected) {
    const [prev] = await tx.select().from(payment).where(eq(payment.idempotencyKey, key)).limit(1);
    if (!prev) return undefined;
    const same = prev.invoiceId === e.invoiceId && prev.kind === e.kind && prev.party === e.party && prev.amountMinor === e.amountMinor && prev.method === e.method
      && (prev.reference ?? null) === e.reference && (prev.refundOf ?? null) === e.refundOf && prev.receivedBy === e.receivedBy && (prev.authorizedBy ?? null) === e.authorizedBy;
    if (!same) throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT', message: 'This request key was already used for a different payment' });
    return this.shaped(tx, prev, true);
  }

  /**
   * The response for a payment or refund: the row, whether it was a deposit, the balance now —
   * of the invoice (both parties) and of the party that paid.
   */
  private async shaped(tx: Tx, row: PaymentRow, replayed: boolean) {
    const [inv] = await tx.select({ finalizedAt: invoice.finalizedAt }).from(invoice).where(eq(invoice.id, row.invoiceId)).limit(1);
    const b = await balancesOf(tx, row.invoiceId);
    const deposit = row.kind === 'payment' && (!inv!.finalizedAt || row.receivedAt < inv!.finalizedAt);
    return { ...row, replayed, deposit, balanceMinor: b.balanceMinor, partyBalanceMinor: row.party === 'payer' ? b.payerBalanceMinor : b.patientBalanceMinor };
  }

  private async lockInvoice(tx: Tx, invoiceId: string) {
    const [inv] = await tx.select().from(invoice).where(eq(invoice.id, invoiceId)).for('update').limit(1);
    if (!inv) throw notFound('Invoice');
    return inv;
  }

  async pay(invoiceId: string, dto: z.infer<typeof PaySchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const ctx = await this.billing.load(await this.siteOfInvoice(invoiceId));
    this.method(ctx, dto.method, dto.reference);
    const expected: Expected = { invoiceId, kind: 'payment', party: dto.party, amountMinor: dto.amountMinor, method: dto.method, reference: dto.reference, refundOf: null, receivedBy: p.userId, authorizedBy: null };
    const run = () =>
      this.db.withTenant(async (tx) => {
        const inv = await this.lockInvoice(tx, invoiceId);
        const again = await this.replay(tx, dto.idempotencyKey, expected);
        if (again) return again;
        if (inv.status === 'void') throw new ConflictException({ code: 'INVOICE_LOCKED', message: 'This invoice is void' });
        const before = await balancesOf(tx, invoiceId);
        if (dto.party === 'payer') {
          // A payer pays its claim — which exists once the invoice is final (FR-BIL-014).
          const [claim] = await tx.select({ id: payerClaim.id }).from(payerClaim).where(eq(payerClaim.invoiceId, invoiceId)).limit(1);
          if (inv.status !== 'finalized' || !claim) throw new ConflictException({ code: 'CLAIM_REQUIRED', message: 'A payer pays the claim of a finalized invoice' });
          if (dto.amountMinor > before.payerBalanceMinor) throw new ConflictException({ code: 'OVERPAYMENT', message: 'The payment is more than the payer still owes', balanceMinor: before.payerBalanceMinor });
        } else if (inv.status === 'finalized' && dto.amountMinor > before.patientBalanceMinor) {
          throw new ConflictException({ code: 'OVERPAYMENT', message: 'The payment is more than the balance', balanceMinor: before.patientBalanceMinor });
        }
        const year = todayIn(ctx.timezone).slice(0, 4);
        const receiptNumber = documentNumber(ctx.receiptPrefix, year, await nextCounter(tx, tenantId, 'receipt', year));
        const [row] = await tx
          .insert(payment)
          .values({ organizationId: tenantId, siteId: inv.siteId, invoiceId, patientId: inv.patientId, kind: 'payment', party: dto.party, amountMinor: dto.amountMinor, currency: inv.currency, method: dto.method, reference: dto.reference, receiptNumber, idempotencyKey: dto.idempotencyKey, receivedBy: p.userId })
          .returning();
        const deposit = inv.status === 'draft';
        await this.audit.record(tx, { action: dto.party === 'payer' ? 'payment.payer_recorded' : deposit ? 'payment.deposit_recorded' : 'payment.recorded', category: 'change', resourceType: 'payment', resourceId: row!.id, newValue: { amountMinor: dto.amountMinor, currency: inv.currency, method: dto.method, receiptNumber, party: dto.party }, metadata: { invoiceId, patientId: inv.patientId, payerId: dto.party === 'payer' ? inv.payerId : undefined } });
        return { ...row!, replayed: false, deposit, balanceMinor: before.balanceMinor - dto.amountMinor, partyBalanceMinor: (dto.party === 'payer' ? before.payerBalanceMinor : before.patientBalanceMinor) - dto.amountMinor };
      });
    return this.retryingDuplicates(run, dto.idempotencyKey, expected);
  }

  /**
   * FR-BIL-009: a refund is authorized by someone allowed to, and paid out by a cashier — the
   * money leaves that cashier's drawer, so the refund is part of their closing (expected =
   * payments − refunds). The authorizer may name the cashier, or pay out themselves if they
   * also close a drawer.
   */
  async refund(paymentId: string, dto: z.infer<typeof RefundSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const [orig0] = await this.db.withTenant((tx) => tx.select({ invoiceId: payment.invoiceId, method: payment.method, party: payment.party }).from(payment).where(eq(payment.id, paymentId)).limit(1));
    if (!orig0) throw notFound('Payment');
    const invoiceId = orig0.invoiceId;
    const ctx = await this.billing.load(await this.siteOfInvoice(invoiceId));
    const method = dto.method ?? orig0.method;
    const paidOutBy = dto.paidOutBy ?? p.userId;
    const expected: Expected = { invoiceId, kind: 'refund', party: orig0.party, amountMinor: dto.amountMinor, method, reference: dto.reference ?? null, refundOf: paymentId, receivedBy: paidOutBy, authorizedBy: p.userId };
    const run = () =>
      this.db.withTenant(async (tx) => {
        const inv = await this.lockInvoice(tx, invoiceId);
        const again = await this.replay(tx, dto.idempotencyKey, expected);
        if (again) return again;
        const [orig] = await tx.select().from(payment).where(eq(payment.id, paymentId)).limit(1);
        if (!orig || orig.kind !== 'payment') throw new ConflictException({ code: 'REFUND_INVALID', message: 'Only a payment can be refunded' });
        if (inv.status === 'void') throw new ConflictException({ code: 'INVOICE_LOCKED', message: 'This invoice is void' });
        if (!(await userHolds(tx, paidOutBy, 'billing.closing'))) {
          throw new BadRequestException({ code: 'REFUND_CASHIER_REQUIRED', message: 'Choose the cashier who pays the money back; the refund belongs to their closing' });
        }
        const [{ refunded }] = (await tx.select({ refunded: sql<number>`coalesce(sum(${payment.amountMinor}), 0)`.mapWith(Number) }).from(payment).where(eq(payment.refundOf, paymentId))) as [{ refunded: number }];
        if (refunded + dto.amountMinor > orig.amountMinor) throw new ConflictException({ code: 'REFUND_TOO_LARGE', message: 'More than what is left of this payment', refundableMinor: orig.amountMinor - refunded });
        this.method(ctx, method, method === orig.method ? (dto.reference ?? orig.reference) : dto.reference);
        const year = todayIn(ctx.timezone).slice(0, 4);
        const receiptNumber = documentNumber(ctx.receiptPrefix, year, await nextCounter(tx, tenantId, 'receipt', year));
        const [row] = await tx
          .insert(payment)
          .values({ organizationId: tenantId, siteId: inv.siteId, invoiceId, patientId: inv.patientId, kind: 'refund', party: orig.party, amountMinor: dto.amountMinor, currency: inv.currency, method, reference: dto.reference ?? null, refundOf: paymentId, reason: dto.reason, receiptNumber, idempotencyKey: dto.idempotencyKey, receivedBy: paidOutBy, authorizedBy: p.userId })
          .returning();
        await this.audit.record(tx, { action: 'payment.refunded', category: 'change', resourceType: 'payment', resourceId: row!.id, oldValue: { paymentId, receiptNumber: orig.receiptNumber, amountMinor: orig.amountMinor, refundedBefore: refunded }, newValue: { amountMinor: dto.amountMinor, method, receiptNumber, reason: dto.reason, paidOutBy }, metadata: { invoiceId, patientId: inv.patientId } });
        return this.shaped(tx, row!, false);
      });
    return this.retryingDuplicates(run, dto.idempotencyKey, expected);
  }

  /**
   * The same key used twice at the same instant on different invoices can still meet at the
   * unique index; the loser answers with the winner's row — only if it is the same request.
   */
  private async retryingDuplicates<T>(run: () => Promise<T>, key: string, expected: Expected) {
    try {
      return await run();
    } catch (e) {
      if (pgCode(e) === '23505' && pgConstraint(e) === 'payment_organization_id_idempotency_key_key') {
        const prev = await this.db.withTenant((tx) => this.replay(tx, key, expected));
        if (prev) return prev;
      }
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  /** FR-BIL-008: receipt with its own unique number, the invoice and the balance after it. */
  async receipt(paymentId: string) {
    const siteId = await this.db.withTenant(async (tx) => (await tx.select({ siteId: payment.siteId }).from(payment).where(eq(payment.id, paymentId)).limit(1))[0]?.siteId);
    if (!siteId) throw notFound('Payment');
    // FR-ADM-011: the letterhead and the receipt's options for the site that took the payment.
    const tpl = await this.templates.forSite(siteId);
    return this.db.withTenant(async (tx) => {
      const [row] = await tx.select({ p: payment, by: appUser.displayName }).from(payment).innerJoin(appUser, eq(appUser.id, payment.receivedBy)).where(eq(payment.id, paymentId)).limit(1);
      if (!row) throw notFound('Payment');
      const [inv] = await tx.select().from(invoice).where(eq(invoice.id, row.p.invoiceId)).limit(1);
      const [pt] = await tx.select().from(patient).where(eq(patient.id, row.p.patientId)).limit(1);
      const [org] = await tx.select({ name: organization.name, legalName: organization.legalName, address: organization.address, phone: organization.phone, email: organization.email, taxIdentifier: organization.facilityIdentifier, taxIdentifierLabel: organization.facilityIdentifierLabel }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, row.p.siteId)).limit(1);
      const [orig] = row.p.refundOf ? await tx.select({ receiptNumber: payment.receiptNumber }).from(payment).where(eq(payment.id, row.p.refundOf)).limit(1) : [];
      const [authorizer] = row.p.authorizedBy ? await tx.select({ name: appUser.displayName }).from(appUser).where(eq(appUser.id, row.p.authorizedBy)).limit(1) : [];
      // Paid by this receipt's party up to and including it (compared in SQL: a JS Date drops
      // microseconds), against that party's part of the invoice.
      const [{ paidAfter }] = (await tx
        .select({ paidAfter: sql<number>`coalesce(sum(case when ${payment.kind} = 'payment' then ${payment.amountMinor} else -${payment.amountMinor} end), 0)`.mapWith(Number) })
        .from(payment)
        .where(and(eq(payment.invoiceId, row.p.invoiceId), eq(payment.party, row.p.party), sql`(${payment.receivedAt}, ${payment.id}) <= (select r.received_at, r.id from payment r where r.id = ${paymentId}::uuid)`))) as [{ paidAfter: number }];
      const portion = Number((await tx.execute<{ v: string }>(sql`select app.invoice_portion(${row.p.invoiceId}::uuid, ${row.p.party}) as v`)).rows[0]!.v);
      const [py] = row.p.party === 'payer' && inv!.payerId ? await tx.select({ name: payer.name, code: payer.code }).from(payer).where(eq(payer.id, inv!.payerId)).limit(1) : [];
      await logRead(this.audit, tx, 'payment.receipt_viewed', 'payment', paymentId, { patientId: row.p.patientId, invoiceId: row.p.invoiceId });
      return {
        payment: { ...row.p, receivedByName: row.by, authorizedByName: authorizer?.name ?? null },
        refundOfReceipt: orig?.receiptNumber ?? null,
        invoice: { id: inv!.id, number: inv!.number, status: inv!.status, totalMinor: inv!.totalMinor, taxMinor: inv!.taxMinor, currency: inv!.currency, currencyDecimals: inv!.currencyDecimals, serviceDate: inv!.serviceDate },
        paidAfterMinor: paidAfter,
        /** The party's part of the invoice and what is left of it after this receipt. */
        portionMinor: portion,
        balanceAfterMinor: inv!.status === 'draft' ? null : portion - paidAfter,
        payer: py ?? null,
        patient: pt ? { mrn: pt.mrn, displayName: displayName(pt) } : null,
        template: { header: tpl.header, document: tpl.receipt },
        clinic: org,
        site: s,
      };
    });
  }

  // ---- cashier closing (FR-BIL-010) ----------------------------------------------------------

  private async openPayments(tx: Tx, userId: string, lock: boolean) {
    const q = tx.select().from(payment).where(and(eq(payment.receivedBy, userId), isNull(payment.closingId))).orderBy(asc(payment.receivedAt));
    return lock ? q.for('update') : q;
  }

  /** A closing is in the currency its payments were taken in (one currency per closing). */
  private async closingMoney(tx: Tx, rows: PaymentRow[], ctx: BillingContext) {
    const currencies = [...new Set(rows.map((r) => r.currency))];
    if (currencies.length > 1) throw new ConflictException({ code: 'CLOSING_CURRENCY_MIXED', message: 'Payments in more than one currency cannot be closed together' });
    if (!rows.length) return { currency: ctx.currency, currencyDecimals: ctx.currencyDecimals };
    const [inv] = await tx.select({ currency: invoice.currency, currencyDecimals: invoice.currencyDecimals }).from(invoice).where(eq(invoice.id, rows[0]!.invoiceId)).limit(1);
    return inv!;
  }

  private summarize(rows: PaymentRow[]) {
    const expected: Record<string, number> = {};
    let payments = 0;
    let refunds = 0;
    for (const r of rows) {
      const signed = r.kind === 'payment' ? r.amountMinor : -r.amountMinor;
      expected[r.method] = (expected[r.method] ?? 0) + signed;
      if (r.kind === 'payment') payments += r.amountMinor;
      else refunds += r.amountMinor;
    }
    return { expected, payments, refunds, count: rows.length };
  }

  /** What my closing would contain now. */
  async preview() {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load();
    return this.db.withTenant(async (tx) => {
      const rows = await this.openPayments(tx, p.userId, false);
      const sum = this.summarize(rows);
      const money = await this.closingMoney(tx, rows, ctx);
      const [last] = await tx.select({ closedAt: cashierClosing.closedAt }).from(cashierClosing).where(eq(cashierClosing.cashierUserId, p.userId)).orderBy(desc(cashierClosing.closedAt)).limit(1);
      return {
        ...money,
        periodStart: rows[0]?.receivedAt ?? last?.closedAt ?? null,
        lastClosedAt: last?.closedAt ?? null,
        ...sum,
        methods: ctx.methods.map((m) => ({ key: m.key, label: m.label, countedInDrawer: m.countedInDrawer, active: m.active })),
        payments: rows.map((r) => ({ id: r.id, kind: r.kind, amountMinor: r.amountMinor, method: r.method, receiptNumber: r.receiptNumber, receivedAt: r.receivedAt, authorizedBy: r.authorizedBy })),
      };
    });
  }

  async close(dto: z.infer<typeof CloseSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const ctx = await this.billing.load();
    try {
      return await this.db.withTenant(async (tx) => {
        // One closing at a time per cashier.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`closing:${p.userId}`}))`);
        const rows = await this.openPayments(tx, p.userId, true);
        if (!rows.length) throw new ConflictException({ code: 'NOTHING_TO_CLOSE', message: 'No payments since your last closing' });
        const sum = this.summarize(rows);
        const money = await this.closingMoney(tx, rows, ctx);
        const missing = Object.keys(sum.expected).filter((m) => dto.declared[m] === undefined);
        if (missing.length) throw new BadRequestException({ code: 'CLOSING_INCOMPLETE', message: 'Confirm the amount for every method used', missing });
        const declared = Object.fromEntries(Object.keys(sum.expected).map((m) => [m, dto.declared[m]!]));
        const difference = Object.fromEntries(Object.keys(sum.expected).map((m) => [m, declared[m]! - sum.expected[m]!]));
        const siteId = await resolveSite(tx, p, undefined);
        const year = todayIn(ctx.timezone).slice(0, 4);
        const number = documentNumber('CLS', year, await nextCounter(tx, tenantId, 'closing', year));
        const [closing] = await tx
          .insert(cashierClosing)
          // The period ends after the last payment it claims (the database checks each is inside).
          .values({ organizationId: tenantId, siteId, cashierUserId: p.userId, number, currency: money.currency, currencyDecimals: money.currencyDecimals, periodStart: rows[0]!.receivedAt, periodEnd: sql`clock_timestamp()`, paymentCount: sum.count, paymentsMinor: sum.payments, refundsMinor: sum.refunds, expected: sum.expected, declared, difference, note: dto.note })
          .returning();
        const ids = rows.map((r) => r.id);
        await tx.update(payment).set({ closingId: closing!.id }).where(and(isNull(payment.closingId), eq(payment.receivedBy, p.userId), inArray(payment.id, ids)));
        const hasDifference = Object.values(difference).some((d) => d !== 0);
        await this.audit.record(tx, { action: 'billing.cashier_closed', category: 'change', resourceType: 'cashier_closing', resourceId: closing!.id, newValue: { number, count: sum.count, expected: sum.expected, declared, difference }, metadata: { hasDifference } });
        return closing!;
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  async closings(limit: number) {
    const p = this.ctx.requirePrincipal();
    const everyone = p.permissions.has('reports.full');
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .select({ c: cashierClosing, cashierName: appUser.displayName })
        .from(cashierClosing)
        .innerJoin(appUser, eq(appUser.id, cashierClosing.cashierUserId))
        .where(everyone ? undefined : eq(cashierClosing.cashierUserId, p.userId))
        .orderBy(desc(cashierClosing.closedAt))
        .limit(limit);
      return rows.map((r) => ({ ...r.c, cashierName: r.cashierName }));
    });
  }

  async closing(id: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [row] = await tx.select({ c: cashierClosing, cashierName: appUser.displayName }).from(cashierClosing).innerJoin(appUser, eq(appUser.id, cashierClosing.cashierUserId)).where(eq(cashierClosing.id, id)).limit(1);
      if (!row || (row.c.cashierUserId !== p.userId && !p.permissions.has('reports.full'))) throw notFound('Closing');
      const pays = await tx.select().from(payment).where(eq(payment.closingId, id)).orderBy(asc(payment.receivedAt));
      const [org] = await tx.select({ name: organization.name, legalName: organization.legalName, address: organization.address, phone: organization.phone, email: organization.email, facilityIdentifier: organization.facilityIdentifier, facilityIdentifierLabel: organization.facilityIdentifierLabel }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, row.c.siteId)).limit(1);
      return { ...row.c, cashierName: row.cashierName, clinic: org, site: s ?? null, payments: pays.map((x) => ({ id: x.id, kind: x.kind, amountMinor: x.amountMinor, method: x.method, receiptNumber: x.receiptNumber, receivedAt: x.receivedAt })) };
    });
  }

  /** What the cashier screen needs from configuration (no config permission required). */
  async options() {
    const p = this.ctx.requirePrincipal();
    const ctx = await this.billing.load();
    // Who can pay out a refund — offered to those who authorize refunds.
    const cashiers = p.permissions.has('billing.void_refund.authorize')
      ? await this.db.withTenant((tx) =>
          tx
            .select({ id: appUser.id, displayName: appUser.displayName })
            .from(appUser)
            .where(and(eq(appUser.status, 'active'), sql`exists (select 1 from ${userRole} ur join ${rolePermission} rp on rp.role_id = ur.role_id where ur.user_id = "app_user"."id" and rp.permission = 'billing.closing')`))
            .orderBy(asc(appUser.displayName)),
        )
      : [];
    return {
      cashiers,
      currency: ctx.currency,
      currencyDecimals: ctx.currencyDecimals,
      methods: ctx.methods.filter((m) => m.active),
      taxes: ctx.taxes.filter((t) => t.active).map((t) => ({ key: t.key, label: t.label, ratePercent: t.ratePercent, inclusive: t.inclusive })),
      prescriptionCharges: ctx.prescriptionCharges,
    };
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly svc: PaymentsService) {}

  @Get('billing/options')
  @RequirePermission('billing.invoice.read', 'billing.payment.record', 'config.manage')
  options() {
    return this.svc.options();
  }

  @Post('invoices/:id/payments')
  @HttpCode(201)
  @RequirePermission('billing.payment.record')
  pay(@Param('id', Id) id: string, @Body(new ZodValidationPipe(PaySchema)) dto: z.infer<typeof PaySchema>) {
    return this.svc.pay(id, dto);
  }

  @Post('payments/:id/refund')
  @HttpCode(201)
  @RequirePermission('billing.void_refund.authorize')
  refund(@Param('id', Id) id: string, @Body(new ZodValidationPipe(RefundSchema)) dto: z.infer<typeof RefundSchema>) {
    return this.svc.refund(id, dto);
  }

  @Get('payments/:id/receipt')
  @RequirePermission('billing.invoice.read', 'billing.payment.record')
  receipt(@Param('id', Id) id: string) {
    return this.svc.receipt(id);
  }

  @Get('billing/closing/preview')
  @RequirePermission('billing.closing')
  preview() {
    return this.svc.preview();
  }

  @Post('billing/closings')
  @HttpCode(201)
  @RequirePermission('billing.closing')
  close(@Body(new ZodValidationPipe(CloseSchema)) dto: z.infer<typeof CloseSchema>) {
    return this.svc.close(dto);
  }

  @Get('billing/closings')
  @RequirePermission('billing.closing', 'reports.full')
  closings(@Query(new ZodValidationPipe(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }))) q: { limit: number }) {
    return this.svc.closings(q.limit);
  }

  @Get('billing/closings/:id')
  @RequirePermission('billing.closing', 'reports.full')
  closingDetail(@Param('id', Id) id: string) {
    return this.svc.closing(id);
  }
}
