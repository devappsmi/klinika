import { Body, Controller, Get, HttpCode, HttpException, Inject, Injectable, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { BillingContextService } from '../billing/billing-context.js';
import { nextCounter, notFound, resolveSite, rethrowDbGuard } from '../clinical/clinical-common.js';
import { CalendarDay } from '../common/calendar.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ConfigService } from '../configuration/config.service.js';
import { appUser, goodsReceipt, goodsReceiptLine, medication, stockAdjustment, stockAdjustmentLine, stockBatch } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { CountQuantity, OptText, PositiveQuantity, Reason, SignedQuantity, badRequest, docNumber, fromMilli, milli, onceByRequest, qn, reused, siteToday } from './pharmacy-common.js';

const SiteQuery = z.object({ siteId: z.string().uuid().optional() });

export const ReceiptSchema = z.object({
  /** Client-generated per submission: a retry or double click posts the receipt once. */
  requestId: z.string().uuid(),
  siteId: z.string().uuid().optional(),
  supplierName: z.string().trim().min(1).max(200),
  supplierRef: OptText(100),
  receivedOn: CalendarDay,
  note: OptText(1000),
  lines: z
    .array(
      z.object({
        medicationId: z.string().uuid(),
        batchNo: z.string().trim().min(1).max(60),
        expiryDate: CalendarDay,
        quantity: PositiveQuantity,
        totalCostMinor: z.number().int().min(0).max(1_000_000_000_000),
      }),
    )
    .min(1)
    .max(100),
});
type ReceiptInput = z.infer<typeof ReceiptSchema>;

const AdjustBase = { requestId: z.string().uuid(), siteId: z.string().uuid().optional(), reason: Reason };
export const AdjustmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('adjustment'), ...AdjustBase, lines: z.array(z.object({ batchId: z.string().uuid(), systemQuantity: CountQuantity, quantity: SignedQuantity })).min(1).max(200) }),
  z.object({ kind: z.literal('opname'), ...AdjustBase, lines: z.array(z.object({ batchId: z.string().uuid(), systemQuantity: CountQuantity, countedQuantity: CountQuantity })).min(1).max(500) }),
]);
type AdjustmentInput = z.infer<typeof AdjustmentSchema>;

const StockQuery = SiteQuery.extend({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'in_stock', 'low', 'near_expiry', 'expired']).default('all'),
});
const CardQuery = SiteQuery.extend({
  batchId: z.string().uuid().optional(),
  from: CalendarDay.optional(),
  to: CalendarDay.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});
const ListQuery = SiteQuery.extend({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const BatchQuery = SiteQuery.extend({ medicationId: z.string().uuid() });

const RECEIPT_REQUEST = 'goods_receipt_organization_id_request_id_key';
const ADJUSTMENT_REQUEST = 'stock_adjustment_organization_id_request_id_key';

/** A batch as the pharmacy screens show it, judged against the site's calendar. */
export interface BatchView {
  id: string;
  batchNo: string;
  expiryDate: string;
  onHand: number;
  expired: boolean;
  nearExpiry: boolean;
  daysToExpiry: number;
}

/**
 * The site's batches of an item, first-expiry-first (FR-PHM-007): usable ones by expiry date
 * then age, expired ones after (shown, never selectable for a patient).
 */
export async function batchesOf(tx: Tx, siteId: string, medicationIds: string[], today: string, nearDays: number, withEmpty = false): Promise<(BatchView & { medicationId: string })[]> {
  if (!medicationIds.length) return [];
  const r = await tx.execute<{ id: string; medication_id: string; batch_no: string; expiry_date: string; on_hand: string; days: number }>(sql`
    select b.id, b.medication_id, b.batch_no, b.expiry_date::text as expiry_date, b.on_hand::text as on_hand,
           (b.expiry_date - ${today}::date)::int as days
      from stock_batch b
     where b.site_id = ${siteId}::uuid
       and b.medication_id in (${sql.join(medicationIds.map((id) => sql`${id}::uuid`), sql`, `)})
       and (${withEmpty} or b.on_hand > 0)
     order by (b.expiry_date < ${today}::date), b.expiry_date, b.created_at, b.id`);
  return r.rows.map((x) => ({ id: x.id, medicationId: x.medication_id, batchNo: x.batch_no, expiryDate: x.expiry_date, onHand: Number(x.on_hand), expired: x.days < 0, nearExpiry: x.days >= 0 && x.days <= nearDays, daysToExpiry: x.days }));
}

/** Row-locks batches in id order — the one order every stock writer uses. */
export async function lockBatches(tx: Tx, ids: string[]): Promise<void> {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length) await tx.execute(sql`select id from stock_batch where id in (${sql.join(sorted.map((id) => sql`${id}::uuid`), sql`, `)}) order by id for update`);
}

/**
 * Stock (FR-PHM-002, 005, 006, 008, 009): goods receipts, adjustments and stock counts post
 * documents; the database writes the ledger from them and keeps every batch at zero or above.
 */
@Injectable()
export class StockService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
  ) {}

  private async site(requested?: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant((tx) => resolveSite(tx, p, requested));
  }

  private nearDays(siteId: string) {
    return this.config.get<number>('pharmacy.near_expiry_days', { siteId });
  }

  private async guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      rethrowDbGuard(e);
    }
  }

  /** What the pharmacy screens need to know about the site: its day, thresholds, money, charging. */
  async settings(siteQuery?: string) {
    const siteId = await this.site(siteQuery);
    const nearDays = await this.nearDays(siteId);
    const money = await this.billing.load(siteId);
    const { today, timezone } = await this.db.withTenant((tx) => siteToday(tx, siteId));
    return { siteId, today, timezone, nearExpiryDays: nearDays, currency: money.currency, currencyDecimals: money.currencyDecimals, chargesMode: money.prescriptionCharges };
  }

  // ---- overview & alerts ---------------------------------------------------------------------

  /** Every active item (and any inactive one still in stock) with its quantities at the site. */
  async overview(q: z.infer<typeof StockQuery>) {
    const siteId = await this.site(q.siteId);
    const nearDays = await this.nearDays(siteId);
    return this.db.withTenant(async (tx) => {
      const { today } = await siteToday(tx, siteId);
      const having = {
        all: sql`true`,
        in_stock: sql`coalesce(sum(b.on_hand), 0) > 0`,
        low: sql`m.min_stock is not null and coalesce(sum(b.on_hand) filter (where b.expiry_date >= ${today}::date), 0) <= m.min_stock`,
        near_expiry: sql`bool_or(b.on_hand > 0 and b.expiry_date >= ${today}::date and b.expiry_date <= ${today}::date + ${nearDays}::int)`,
        expired: sql`coalesce(sum(b.on_hand) filter (where b.expiry_date < ${today}::date), 0) > 0`,
      }[q.filter];
      const search = q.q ? `%${q.q.toLowerCase()}%` : null;
      const r = await tx.execute<{ id: string; name: string; generic_name: string | null; strength: string | null; form: string | null; dispense_unit: string | null; item_type: string; active: boolean; min_stock: string | null; on_hand: string; usable: string; expired: string; nearest_expiry: string | null; batches: number; near_expiry: boolean; low: boolean }>(sql`
        select m.id, m.name, m.generic_name, m.strength, m.form, m.dispense_unit, m.item_type, m.active, m.min_stock::text as min_stock,
               coalesce(sum(b.on_hand), 0)::text as on_hand,
               coalesce(sum(b.on_hand) filter (where b.expiry_date >= ${today}::date), 0)::text as usable,
               coalesce(sum(b.on_hand) filter (where b.expiry_date < ${today}::date), 0)::text as expired,
               (min(b.expiry_date) filter (where b.on_hand > 0 and b.expiry_date >= ${today}::date))::text as nearest_expiry,
               (count(b.id) filter (where b.on_hand > 0))::int as batches,
               coalesce(bool_or(b.on_hand > 0 and b.expiry_date >= ${today}::date and b.expiry_date <= ${today}::date + ${nearDays}::int), false) as near_expiry,
               coalesce(m.min_stock is not null and coalesce(sum(b.on_hand) filter (where b.expiry_date >= ${today}::date), 0) <= m.min_stock, false) as low
          from medication m
          left join stock_batch b on b.medication_id = m.id and b.site_id = ${siteId}::uuid
         where (${search}::text is null or m.name_search like ${search}::text)
         group by m.id
        having (m.active or coalesce(sum(b.on_hand), 0) > 0) and ${having}
         order by lower(m.name), m.strength
         limit 500`);
      return {
        siteId,
        today,
        nearExpiryDays: nearDays,
        items: r.rows.map((x) => ({
          medicationId: x.id, name: x.name, genericName: x.generic_name, strength: x.strength, form: x.form, dispenseUnit: x.dispense_unit, itemType: x.item_type, active: x.active,
          minStock: qn(x.min_stock), onHand: Number(x.on_hand), usable: Number(x.usable), expired: Number(x.expired), nearestExpiry: x.nearest_expiry, batches: x.batches, low: x.low, nearExpiry: x.near_expiry,
        })),
      };
    });
  }

  /** FR-PHM-008: what needs attention — low usable stock, batches near expiry, expired stock. */
  async alerts(siteQuery?: string) {
    const siteId = await this.site(siteQuery);
    const nearDays = await this.nearDays(siteId);
    return this.db.withTenant(async (tx) => {
      const { today } = await siteToday(tx, siteId);
      const low = await tx.execute<{ id: string; name: string; strength: string | null; dispense_unit: string | null; min_stock: string; usable: string }>(sql`
        select m.id, m.name, m.strength, m.dispense_unit, m.min_stock::text as min_stock,
               coalesce(sum(b.on_hand) filter (where b.expiry_date >= ${today}::date), 0)::text as usable
          from medication m left join stock_batch b on b.medication_id = m.id and b.site_id = ${siteId}::uuid
         where m.active and m.min_stock is not null
         group by m.id
        having coalesce(sum(b.on_hand) filter (where b.expiry_date >= ${today}::date), 0) <= m.min_stock
         order by lower(m.name)`);
      const batches = await tx.execute<{ id: string; medication_id: string; name: string; strength: string | null; batch_no: string; expiry_date: string; on_hand: string; days: number }>(sql`
        select b.id, b.medication_id, m.name, m.strength, b.batch_no, b.expiry_date::text as expiry_date, b.on_hand::text as on_hand,
               (b.expiry_date - ${today}::date)::int as days
          from stock_batch b join medication m on m.id = b.medication_id
         where b.site_id = ${siteId}::uuid and b.on_hand > 0 and b.expiry_date <= ${today}::date + ${nearDays}::int
         order by b.expiry_date, lower(m.name)`);
      const batch = (x: (typeof batches.rows)[number]) => ({ batchId: x.id, medicationId: x.medication_id, name: x.name, strength: x.strength, batchNo: x.batch_no, expiryDate: x.expiry_date, onHand: Number(x.on_hand), daysToExpiry: x.days });
      return {
        siteId,
        today,
        nearExpiryDays: nearDays,
        low: low.rows.map((x) => ({ medicationId: x.id, name: x.name, strength: x.strength, dispenseUnit: x.dispense_unit, minStock: Number(x.min_stock), usable: Number(x.usable) })),
        nearExpiry: batches.rows.filter((x) => x.days >= 0).map(batch),
        expired: batches.rows.filter((x) => x.days < 0).map(batch),
      };
    });
  }

  /** Batches of one item at the site (for choosing what to hand out or to count). */
  async batches(q: z.infer<typeof BatchQuery>) {
    const siteId = await this.site(q.siteId);
    const nearDays = await this.nearDays(siteId);
    return this.db.withTenant(async (tx) => {
      const [m] = await tx.select({ id: medication.id }).from(medication).where(eq(medication.id, q.medicationId)).limit(1);
      if (!m) throw notFound('Medication');
      const { today } = await siteToday(tx, siteId);
      return { siteId, today, nearExpiryDays: nearDays, batches: (await batchesOf(tx, siteId, [q.medicationId], today, nearDays)).map(({ medicationId: _m, ...b }) => b) };
    });
  }

  /** FR-PHM-006: the stock card — every movement of an item (optionally one batch), newest first. */
  async card(medicationId: string, q: z.infer<typeof CardQuery>) {
    const siteId = await this.site(q.siteId);
    const nearDays = await this.nearDays(siteId);
    return this.db.withTenant(async (tx) => {
      const [m] = await tx.select().from(medication).where(eq(medication.id, medicationId)).limit(1);
      if (!m) throw notFound('Medication');
      const { today, timezone } = await siteToday(tx, siteId);
      const batches = (await batchesOf(tx, siteId, [medicationId], today, nearDays, true)).map(({ medicationId: _m, ...b }) => b);
      if (q.batchId && !batches.some((b) => b.id === q.batchId)) throw notFound('Batch');
      const r = await tx.execute<{ seq: number; created_at: string | Date; kind: string; quantity: string; balance_after: string; item_balance: string; batch_id: string; batch_no: string; expiry_date: string; actor_name: string | null; receipt_id: string | null; receipt_number: string | null; supplier_name: string | null; dispense_id: string | null; dispense_number: string | null; prescription_id: string | null; prescription_number: string | null; adjustment_id: string | null; adjustment_number: string | null; adjustment_reason: string | null }>(sql`
        with mv as (
          select x.*, sum(x.quantity) over (order by x.seq) as item_balance
            from stock_movement x where x.site_id = ${siteId}::uuid and x.medication_id = ${medicationId}::uuid
        )
        select mv.seq, mv.created_at, mv.kind, mv.quantity::text as quantity, mv.balance_after::text as balance_after, mv.item_balance::text as item_balance,
               mv.batch_id, b.batch_no, b.expiry_date::text as expiry_date, u.display_name as actor_name,
               gr.id as receipt_id, gr.number as receipt_number, gr.supplier_name,
               d.id as dispense_id, d.number as dispense_number, rx.id as prescription_id, rx.number as prescription_number,
               a.id as adjustment_id, a.number as adjustment_number, a.reason as adjustment_reason
          from mv
          join stock_batch b on b.id = mv.batch_id
          left join app_user u on u.id = mv.created_by
          left join goods_receipt_line grl on grl.id = mv.receipt_line_id
          left join goods_receipt gr on gr.id = grl.receipt_id
          left join dispense_line dl on dl.id = mv.dispense_line_id
          left join dispense d on d.id = dl.dispense_id
          left join prescription rx on rx.id = d.prescription_id
          left join stock_adjustment_line al on al.id = mv.adjustment_line_id
          left join stock_adjustment a on a.id = al.adjustment_id
         where (${q.batchId ?? null}::uuid is null or mv.batch_id = ${q.batchId ?? null}::uuid)
           and (${q.from ?? null}::date is null or (mv.created_at at time zone ${timezone})::date >= ${q.from ?? null}::date)
           and (${q.to ?? null}::date is null or (mv.created_at at time zone ${timezone})::date <= ${q.to ?? null}::date)
         order by mv.seq desc
         limit ${q.limit}`);
      return {
        siteId,
        today,
        timezone,
        nearExpiryDays: nearDays,
        medication: { id: m.id, name: m.name, genericName: m.genericName, strength: m.strength, form: m.form, dispenseUnit: m.dispenseUnit, itemType: m.itemType, minStock: qn(m.minStock), active: m.active },
        onHand: Number(fromMilli(batches.reduce((s, b) => s + milli(String(b.onHand)), 0n))),
        batches,
        movements: r.rows.map((x) => ({
          seq: Number(x.seq),
          at: new Date(x.created_at).toISOString(),
          kind: x.kind,
          quantity: Number(x.quantity),
          batchId: x.batch_id,
          batchNo: x.batch_no,
          expiryDate: x.expiry_date,
          batchBalance: Number(x.balance_after),
          itemBalance: Number(x.item_balance),
          actorName: x.actor_name,
          reference: x.receipt_id
            ? { type: 'receipt' as const, id: x.receipt_id, number: x.receipt_number, detail: x.supplier_name }
            : x.dispense_id
              ? { type: 'dispense' as const, id: x.dispense_id, number: x.dispense_number, detail: x.prescription_number, prescriptionId: x.prescription_id }
              : { type: 'adjustment' as const, id: x.adjustment_id, number: x.adjustment_number, detail: x.adjustment_reason },
        })),
      };
    });
  }

  // ---- goods receipt -----------------------------------------------------------------------

  private async receiptView(tx: Tx, id: string) {
    const [r] = await tx.select({ r: goodsReceipt, byName: appUser.displayName }).from(goodsReceipt).innerJoin(appUser, eq(appUser.id, goodsReceipt.createdBy)).where(eq(goodsReceipt.id, id)).limit(1);
    if (!r) throw notFound('Receipt');
    const lines = await tx
      .select({ l: goodsReceiptLine, batchNo: stockBatch.batchNo, expiryDate: stockBatch.expiryDate, name: medication.name, strength: medication.strength, dispenseUnit: medication.dispenseUnit })
      .from(goodsReceiptLine)
      .innerJoin(stockBatch, eq(stockBatch.id, goodsReceiptLine.batchId))
      .innerJoin(medication, eq(medication.id, goodsReceiptLine.medicationId))
      .where(eq(goodsReceiptLine.receiptId, id))
      .orderBy(asc(goodsReceiptLine.sort));
    return {
      ...r.r,
      createdByName: r.byName,
      totalCostMinor: lines.reduce((s, x) => s + x.l.totalCostMinor, 0),
      lines: lines.map((x) => ({ id: x.l.id, medicationId: x.l.medicationId, name: x.name, strength: x.strength, dispenseUnit: x.dispenseUnit, batchId: x.l.batchId, batchNo: x.batchNo, expiryDate: x.expiryDate, quantity: Number(x.l.quantity), totalCostMinor: x.l.totalCostMinor })),
    };
  }

  /** Replay of a request id: the same receipt answers, a different one is refused. */
  private async replayReceipt(tx: Tx, dto: ReceiptInput, siteId: string) {
    const [prior] = await tx.select({ id: goodsReceipt.id }).from(goodsReceipt).where(eq(goodsReceipt.requestId, dto.requestId)).limit(1);
    if (!prior) return undefined;
    const v = await this.receiptView(tx, prior.id);
    const key = (l: { medicationId: string; batchNo: string; expiryDate: string; quantity: string | number; totalCostMinor: number }) => `${l.medicationId}|${l.batchNo.toUpperCase()}|${l.expiryDate}|${milli(String(l.quantity))}|${l.totalCostMinor}`;
    const same = v.siteId === siteId && v.supplierName === dto.supplierName && v.receivedOn === dto.receivedOn && v.supplierRef === dto.supplierRef && v.note === dto.note
      && JSON.stringify(v.lines.map(key).sort()) === JSON.stringify(dto.lines.map(key).sort());
    if (!same) throw reused();
    return v;
  }

  async receive(dto: ReceiptInput) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const siteId = await this.site(dto.siteId);
    const money = await this.billing.load(siteId);
    const run = () =>
      this.db.withTenant(async (tx) => {
        const replay = await this.replayReceipt(tx, dto, siteId);
        if (replay) return replay;
        const { today } = await siteToday(tx, siteId);
        if (dto.receivedOn > today) throw badRequest('RECEIPT_DATE_FUTURE', 'Goods are received today or earlier');
        const medIds = [...new Set(dto.lines.map((l) => l.medicationId))];
        const meds = await tx.select({ id: medication.id, active: medication.active }).from(medication).where(inArray(medication.id, medIds));
        const missing = medIds.filter((id) => !meds.some((m) => m.id === id && m.active));
        if (missing.length) throw new NotFoundException({ code: 'MEDICATION_NOT_FOUND', message: 'An item is not in the active catalog', medicationIds: missing });
        const expired = dto.lines.filter((l) => l.expiryDate < today);
        if (expired.length) throw badRequest('BATCH_EXPIRED', 'An expired batch is not received into stock', { batchNos: expired.map((l) => l.batchNo) });

        const number = docNumber('GRN', await nextCounter(tx, tenantId, 'goods_receipt'));
        const [r] = await tx
          .insert(goodsReceipt)
          .values({ organizationId: tenantId, siteId, number, supplierName: dto.supplierName, supplierRef: dto.supplierRef, receivedOn: dto.receivedOn, currency: money.currency, currencyDecimals: money.currencyDecimals, note: dto.note, requestId: dto.requestId, createdBy: p.userId })
          .returning();
        // 1) Find or create every batch without locking existing ones (stable order for new rows);
        // 2) lock them in id order — the order every stock writer uses — so a receipt, a
        //    dispensing and a count sharing batches queue up instead of deadlocking.
        const ordered = [...dto.lines.entries()].sort(([, a], [, b]) => (a.medicationId + a.batchNo.toUpperCase()).localeCompare(b.medicationId + b.batchNo.toUpperCase()));
        const found: (typeof stockBatch.$inferSelect)[] = [];
        for (const [, l] of ordered) {
          await tx.execute(sql`
            insert into stock_batch (organization_id, site_id, medication_id, batch_no, expiry_date, created_by)
            values (${tenantId}::uuid, ${siteId}::uuid, ${l.medicationId}::uuid, ${l.batchNo}, ${l.expiryDate}::date, ${p.userId}::uuid)
            on conflict (organization_id, site_id, medication_id, upper(batch_no)) do nothing`);
          const [b] = await tx.select().from(stockBatch).where(and(eq(stockBatch.siteId, siteId), eq(stockBatch.medicationId, l.medicationId), sql`upper(${stockBatch.batchNo}) = upper(${l.batchNo})`)).limit(1);
          found.push(b!);
        }
        await lockBatches(tx, found.map((b) => b.id));
        for (const [k, [n, l]] of ordered.entries()) {
          const b = found[k];
          if (b!.expiryDate !== l.expiryDate) {
            throw badRequest('BATCH_EXPIRY_MISMATCH', `Batch ${b!.batchNo} of this item is recorded with expiry ${b!.expiryDate}`, { batchNo: b!.batchNo, expiryDate: b!.expiryDate });
          }
          await tx.insert(goodsReceiptLine).values({ organizationId: tenantId, receiptId: r!.id, batchId: b!.id, medicationId: l.medicationId, quantity: l.quantity, totalCostMinor: l.totalCostMinor, sort: n });
        }
        const view = await this.receiptView(tx, r!.id);
        await this.audit.record(tx, {
          action: 'pharmacy.goods_received',
          category: 'change',
          resourceType: 'goods_receipt',
          resourceId: r!.id,
          newValue: { number, supplierName: dto.supplierName, supplierRef: dto.supplierRef, receivedOn: dto.receivedOn, lines: view.lines.map((x) => ({ medicationId: x.medicationId, batchNo: x.batchNo, expiryDate: x.expiryDate, quantity: x.quantity, totalCostMinor: x.totalCostMinor })) },
          metadata: { siteId },
        });
        return view;
      });
    return this.guarded(() => onceByRequest(run, () => this.db.withTenant((tx) => this.replayReceipt(tx, dto, siteId)), RECEIPT_REQUEST));
  }

  async receipts(q: z.infer<typeof ListQuery>) {
    const siteId = await this.site(q.siteId);
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .select({
          r: goodsReceipt,
          byName: appUser.displayName,
          lines: sql<number>`(select count(*) from goods_receipt_line l where l.receipt_id = "goods_receipt"."id")::int`,
          totalCostMinor: sql<number>`(select coalesce(sum(l.total_cost_minor), 0) from goods_receipt_line l where l.receipt_id = "goods_receipt"."id")`.mapWith(Number),
        })
        .from(goodsReceipt)
        .innerJoin(appUser, eq(appUser.id, goodsReceipt.createdBy))
        .where(eq(goodsReceipt.siteId, siteId))
        .orderBy(desc(goodsReceipt.createdAt))
        .limit(q.limit);
      return rows.map((x) => ({ ...x.r, createdByName: x.byName, lineCount: x.lines, totalCostMinor: x.totalCostMinor }));
    });
  }

  async receipt(id: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const v = await this.receiptView(tx, id);
      await resolveSite(tx, p, v.siteId);
      return v;
    });
  }

  // ---- adjustments & stock counts --------------------------------------------------------------

  private async adjustmentView(tx: Tx, id: string) {
    const [a] = await tx.select({ a: stockAdjustment, byName: appUser.displayName }).from(stockAdjustment).innerJoin(appUser, eq(appUser.id, stockAdjustment.createdBy)).where(eq(stockAdjustment.id, id)).limit(1);
    if (!a) throw notFound('Adjustment');
    const lines = await tx
      .select({ l: stockAdjustmentLine, batchNo: stockBatch.batchNo, expiryDate: stockBatch.expiryDate, medicationId: stockBatch.medicationId, name: medication.name, strength: medication.strength, dispenseUnit: medication.dispenseUnit })
      .from(stockAdjustmentLine)
      .innerJoin(stockBatch, eq(stockBatch.id, stockAdjustmentLine.batchId))
      .innerJoin(medication, eq(medication.id, stockBatch.medicationId))
      .where(eq(stockAdjustmentLine.adjustmentId, id))
      .orderBy(asc(stockAdjustmentLine.sort));
    return {
      ...a.a,
      createdByName: a.byName,
      lines: lines.map((x) => ({ id: x.l.id, batchId: x.l.batchId, batchNo: x.batchNo, expiryDate: x.expiryDate, medicationId: x.medicationId, name: x.name, strength: x.strength, dispenseUnit: x.dispenseUnit, systemQuantity: Number(x.l.systemQuantity), countedQuantity: qn(x.l.countedQuantity), quantity: Number(x.l.quantity) })),
    };
  }

  private async replayAdjustment(tx: Tx, dto: AdjustmentInput, siteId: string) {
    const [prior] = await tx.select({ id: stockAdjustment.id }).from(stockAdjustment).where(eq(stockAdjustment.requestId, dto.requestId)).limit(1);
    if (!prior) return undefined;
    const v = await this.adjustmentView(tx, prior.id);
    const wanted = dto.lines.map((l) => `${l.batchId}|${milli(l.systemQuantity)}|${'countedQuantity' in l ? milli(l.countedQuantity) : milli(l.quantity)}`).sort();
    const stored = v.lines.map((l) => `${l.batchId}|${milli(String(l.systemQuantity))}|${v.kind === 'opname' ? milli(String(l.countedQuantity)) : milli(String(l.quantity))}`).sort();
    if (v.kind !== dto.kind || v.siteId !== siteId || v.reason !== dto.reason || JSON.stringify(wanted) !== JSON.stringify(stored)) throw reused();
    return v;
  }

  async adjust(dto: AdjustmentInput) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const siteId = await this.site(dto.siteId);
    const run = () =>
      this.db.withTenant(async (tx) => {
        const replay = await this.replayAdjustment(tx, dto, siteId);
        if (replay) return replay;
        const ids = dto.lines.map((l) => l.batchId);
        if (new Set(ids).size !== ids.length) throw badRequest('DUPLICATE_BATCH', 'A batch appears twice; give one line per batch');
        const batches = await tx.select({ id: stockBatch.id, siteId: stockBatch.siteId }).from(stockBatch).where(inArray(stockBatch.id, ids));
        const missing = ids.filter((id) => !batches.some((b) => b.id === id));
        if (missing.length) throw new NotFoundException({ code: 'BATCH_NOT_FOUND', message: 'Batch not found', batchIds: missing });
        if (batches.some((b) => b.siteId !== siteId)) throw badRequest('ADJUSTMENT_INVALID', 'Every batch belongs to the adjustment\'s site');
        await lockBatches(tx, ids);

        const number = docNumber(dto.kind === 'opname' ? 'OPN' : 'ADJ', await nextCounter(tx, tenantId, dto.kind === 'opname' ? 'stock_count' : 'stock_adjustment'));
        const [a] = await tx.insert(stockAdjustment).values({ organizationId: tenantId, siteId, number, kind: dto.kind, reason: dto.reason, requestId: dto.requestId, createdBy: p.userId }).returning();
        for (const [n, l] of dto.lines.entries()) {
          const counted = 'countedQuantity' in l ? l.countedQuantity : null;
          const quantity = counted !== null ? fromMilli(milli(counted) - milli(l.systemQuantity)) : (l as { quantity: string }).quantity;
          await tx.insert(stockAdjustmentLine).values({ organizationId: tenantId, adjustmentId: a!.id, batchId: l.batchId, systemQuantity: l.systemQuantity, countedQuantity: counted, quantity, sort: n });
        }
        const view = await this.adjustmentView(tx, a!.id);
        await this.audit.record(tx, {
          action: dto.kind === 'opname' ? 'pharmacy.stock_counted' : 'pharmacy.stock_adjusted',
          category: 'change',
          resourceType: 'stock_adjustment',
          resourceId: a!.id,
          newValue: { number, kind: dto.kind, lines: view.lines.map((x) => ({ batchId: x.batchId, medicationId: x.medicationId, batchNo: x.batchNo, systemQuantity: x.systemQuantity, countedQuantity: x.countedQuantity, quantity: x.quantity })) },
          metadata: { siteId, reason: dto.reason },
        });
        return view;
      });
    return this.guarded(() => onceByRequest(run, () => this.db.withTenant((tx) => this.replayAdjustment(tx, dto, siteId)), ADJUSTMENT_REQUEST));
  }

  async adjustments(q: z.infer<typeof ListQuery>) {
    const siteId = await this.site(q.siteId);
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .select({ a: stockAdjustment, byName: appUser.displayName, lines: sql<number>`(select count(*) from stock_adjustment_line l where l.adjustment_id = "stock_adjustment"."id")::int` })
        .from(stockAdjustment)
        .innerJoin(appUser, eq(appUser.id, stockAdjustment.createdBy))
        .where(eq(stockAdjustment.siteId, siteId))
        .orderBy(desc(stockAdjustment.createdAt))
        .limit(q.limit);
      return rows.map((x) => ({ ...x.a, createdByName: x.byName, lineCount: x.lines }));
    });
  }

  async adjustment(id: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const v = await this.adjustmentView(tx, id);
      await resolveSite(tx, p, v.siteId);
      return v;
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1/pharmacy')
export class StockController {
  constructor(@Inject(StockService) private readonly svc: StockService) {}

  @Get('settings')
  @RequirePermission('pharmacy.read')
  settings(@Query(new ZodValidationPipe(SiteQuery)) q: z.infer<typeof SiteQuery>) {
    return this.svc.settings(q.siteId);
  }

  @Get('stock')
  @RequirePermission('pharmacy.read')
  overview(@Query(new ZodValidationPipe(StockQuery)) q: z.infer<typeof StockQuery>) {
    return this.svc.overview(q);
  }

  @Get('alerts')
  @RequirePermission('pharmacy.read')
  alerts(@Query(new ZodValidationPipe(SiteQuery)) q: z.infer<typeof SiteQuery>) {
    return this.svc.alerts(q.siteId);
  }

  @Get('batches')
  @RequirePermission('pharmacy.read')
  batches(@Query(new ZodValidationPipe(BatchQuery)) q: z.infer<typeof BatchQuery>) {
    return this.svc.batches(q);
  }

  @Get('stock/:medicationId')
  @RequirePermission('pharmacy.read')
  card(@Param('medicationId', Id) id: string, @Query(new ZodValidationPipe(CardQuery)) q: z.infer<typeof CardQuery>) {
    return this.svc.card(id, q);
  }

  @Post('receipts')
  @HttpCode(201)
  @RequirePermission('pharmacy.stock')
  receive(@Body(new ZodValidationPipe(ReceiptSchema)) dto: ReceiptInput) {
    return this.svc.receive(dto);
  }

  @Get('receipts')
  @RequirePermission('pharmacy.read')
  receipts(@Query(new ZodValidationPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.svc.receipts(q);
  }

  @Get('receipts/:id')
  @RequirePermission('pharmacy.read')
  receipt(@Param('id', Id) id: string) {
    return this.svc.receipt(id);
  }

  @Post('adjustments')
  @HttpCode(201)
  @RequirePermission('pharmacy.stock')
  adjust(@Body(new ZodValidationPipe(AdjustmentSchema)) dto: AdjustmentInput) {
    return this.svc.adjust(dto);
  }

  @Get('adjustments')
  @RequirePermission('pharmacy.read')
  adjustments(@Query(new ZodValidationPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.svc.adjustments(q);
  }

  @Get('adjustments/:id')
  @RequirePermission('pharmacy.read')
  adjustment(@Param('id', Id) id: string) {
    return this.svc.adjustment(id);
  }
}
