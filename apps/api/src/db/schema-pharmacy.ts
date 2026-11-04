/**
 * Drizzle mirror of migration 0009 (pharmacy & stock). The SQL file is the source of truth:
 * RLS, the never-negative and expiry guards, the ledger triggers and the append-only grants
 * live there only. Quantities are numeric(12,3) — strings in JS, compared and summed in SQL.
 */
import { bigint, boolean, date, integer, numeric, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });
const qty = (name: string) => numeric(name, { precision: 12, scale: 3 });

export const stockBatch = pgTable('stock_batch', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  medicationId: uuid('medication_id').notNull(),
  batchNo: text('batch_no').notNull(),
  expiryDate: date('expiry_date').notNull(),
  onHand: qty('on_hand').notNull().default('0'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type StockBatchRow = typeof stockBatch.$inferSelect;

export const goodsReceipt = pgTable('goods_receipt', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  number: text('number').notNull(),
  supplierName: text('supplier_name').notNull(),
  supplierRef: text('supplier_ref'),
  receivedOn: date('received_on').notNull(),
  currency: text('currency').notNull(),
  currencyDecimals: smallint('currency_decimals').notNull(),
  note: text('note'),
  requestId: uuid('request_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});
export type GoodsReceiptRow = typeof goodsReceipt.$inferSelect;

export const goodsReceiptLine = pgTable('goods_receipt_line', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  receiptId: uuid('receipt_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  medicationId: uuid('medication_id').notNull(),
  quantity: qty('quantity').notNull(),
  totalCostMinor: bigint('total_cost_minor', { mode: 'number' }).notNull(),
  sort: integer('sort').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const dispense = pgTable('dispense', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  number: text('number').notNull(),
  prescriptionId: uuid('prescription_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  closesRemainder: boolean('closes_remainder').notNull().default(false),
  closeReason: text('close_reason'),
  note: text('note'),
  allergyOverrideReason: text('allergy_override_reason'),
  requestId: uuid('request_id').notNull(),
  dispensedBy: uuid('dispensed_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type DispenseRow = typeof dispense.$inferSelect;

export const dispenseLine = pgTable('dispense_line', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  dispenseId: uuid('dispense_id').notNull(),
  prescriptionItemId: uuid('prescription_item_id').notNull(),
  medicationId: uuid('medication_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  quantity: qty('quantity').notNull(),
  substitution: boolean('substitution').notNull().default(false),
  substitutionReason: text('substitution_reason'),
  substitutionApprovedBy: uuid('substitution_approved_by'),
  sort: integer('sort').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type DispenseLineRow = typeof dispenseLine.$inferSelect;

export const ADJUSTMENT_KINDS = ['adjustment', 'opname'] as const;
export const stockAdjustment = pgTable('stock_adjustment', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  number: text('number').notNull(),
  kind: text('kind', { enum: ADJUSTMENT_KINDS }).notNull(),
  reason: text('reason').notNull(),
  requestId: uuid('request_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});
export type StockAdjustmentRow = typeof stockAdjustment.$inferSelect;

export const stockAdjustmentLine = pgTable('stock_adjustment_line', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  adjustmentId: uuid('adjustment_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  systemQuantity: qty('system_quantity').notNull(),
  countedQuantity: qty('counted_quantity'),
  quantity: qty('quantity').notNull(),
  sort: integer('sort').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const MOVEMENT_KINDS = ['receipt', 'dispense', 'adjustment', 'opname'] as const;
export const stockMovement = pgTable('stock_movement', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  siteId: uuid('site_id').notNull(),
  medicationId: uuid('medication_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  kind: text('kind', { enum: MOVEMENT_KINDS }).notNull(),
  quantity: qty('quantity').notNull(),
  balanceAfter: qty('balance_after').notNull(),
  receiptLineId: uuid('receipt_line_id'),
  dispenseLineId: uuid('dispense_line_id'),
  adjustmentLineId: uuid('adjustment_line_id'),
  createdAt: ts('created_at').notNull(),
  createdBy: uuid('created_by'),
});
export type StockMovementRow = typeof stockMovement.$inferSelect;

