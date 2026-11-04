/**
 * Drizzle mirror of migration 0007 (billing). The SQL file is the source of truth: RLS,
 * composite foreign keys, the invoice/payment guards and the no-delete grants live there only.
 * Money columns are integer minor units (`bigint` in number mode: < 2^53 by the SQL checks).
 */
import { bigint, boolean, date, integer, jsonb, numeric, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });
const money = (name: string) => bigint(name, { mode: 'number' });

export const SERVICE_CATEGORIES = ['consultation', 'procedure', 'laboratory', 'imaging', 'supply', 'administrative', 'other'] as const;
export const billingService = pgTable('billing_service', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  category: text('category', { enum: SERVICE_CATEGORIES }).notNull().default('other'),
  unit: text('unit'),
  taxKey: text('tax_key'),
  procedureSystem: text('procedure_system'),
  procedureCode: text('procedure_code'),
  addToEveryEncounter: boolean('add_to_every_encounter').notNull().default(false),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type BillingServiceRow = typeof billingService.$inferSelect;

export const tariff = pgTable('tariff', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  itemKind: text('item_kind', { enum: ['service', 'medication'] }).notNull(),
  serviceId: uuid('service_id'),
  medicationId: uuid('medication_id'),
  payerType: text('payer_type').notNull().default('self_pay'),
  priceMinor: money('price_minor').notNull(),
  currency: text('currency').notNull(),
  currencyDecimals: smallint('currency_decimals').notNull(),
  effectiveFrom: ts('effective_from').notNull(),
  effectiveTo: ts('effective_to'),
  note: text('note'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type TariffRow = typeof tariff.$inferSelect;

export const INVOICE_STATUSES = ['draft', 'finalized', 'void'] as const;
export const invoice = pgTable('invoice', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id'),
  number: text('number'),
  status: text('status', { enum: INVOICE_STATUSES }).notNull().default('draft'),
  currency: text('currency').notNull(),
  currencyDecimals: smallint('currency_decimals').notNull(),
  serviceDate: date('service_date', { mode: 'string' }).notNull(),
  priceAsOf: ts('price_as_of').notNull(),
  subtotalMinor: money('subtotal_minor').notNull().default(0),
  taxMinor: money('tax_minor').notNull().default(0),
  totalMinor: money('total_minor').notNull().default(0),
  note: text('note'),
  finalizedAt: ts('finalized_at'),
  finalizedBy: uuid('finalized_by'),
  voidAt: ts('void_at'),
  voidBy: uuid('void_by'),
  voidReason: text('void_reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  rowVersion: integer('row_version').notNull().default(1),
  /** 0011: the visit's guarantor — a payer and the patient's enrolment with it (both or neither). */
  payerId: uuid('payer_id'),
  patientPayerId: uuid('patient_payer_id'),
});
export type InvoiceRow = typeof invoice.$inferSelect;

export const LINE_PAYERS = ['patient', 'payer'] as const;
/** 'dispense' (0009): a dispensed pharmacy line, when medications are charged as dispensed. */
export const LINE_SOURCES = ['encounter_default', 'procedure', 'prescription', 'dispense', 'manual'] as const;
export const invoiceLine = pgTable('invoice_line', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  invoiceId: uuid('invoice_id').notNull(),
  sort: integer('sort').notNull().default(0),
  source: text('source', { enum: LINE_SOURCES }).notNull(),
  sourceId: uuid('source_id'),
  itemKind: text('item_kind', { enum: ['service', 'medication', 'other'] }).notNull(),
  serviceId: uuid('service_id'),
  medicationId: uuid('medication_id'),
  code: text('code'),
  description: text('description').notNull(),
  quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
  unitPriceMinor: money('unit_price_minor'),
  priceSource: text('price_source', { enum: ['tariff', 'exception', 'none'] }).notNull(),
  tariffId: uuid('tariff_id'),
  priceExceptionReason: text('price_exception_reason'),
  priceExceptionBy: uuid('price_exception_by'),
  taxKey: text('tax_key'),
  taxRateBp: integer('tax_rate_bp').notNull().default(0),
  taxInclusive: boolean('tax_inclusive').notNull().default(false),
  netMinor: money('net_minor').notNull().default(0),
  taxMinor: money('tax_minor').notNull().default(0),
  totalMinor: money('total_minor').notNull().default(0),
  /** BR-023 (0011): billed to the patient or to the invoice's guarantor. */
  payer: text('payer', { enum: LINE_PAYERS }).notNull().default('patient'),
  /** Billed to the other party than the contract says, and why. */
  payerOverrideReason: text('payer_override_reason'),
  payerOverrideBy: uuid('payer_override_by'),
  /** The price list it was priced from (FR-BIL-002). */
  priceList: text('price_list').notNull().default('self_pay'),
  /** 0012: the category the line was billed under (service category, 'medication' or 'other'), written by the DB. */
  category: text('category').notNull().default('other'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type InvoiceLineRow = typeof invoiceLine.$inferSelect;

export const payment = pgTable('payment', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  invoiceId: uuid('invoice_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  kind: text('kind', { enum: ['payment', 'refund'] }).notNull(),
  amountMinor: money('amount_minor').notNull(),
  currency: text('currency').notNull(),
  method: text('method').notNull(),
  reference: text('reference'),
  refundOf: uuid('refund_of'),
  reason: text('reason'),
  receiptNumber: text('receipt_number').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
  receivedBy: uuid('received_by').notNull(),
  authorizedBy: uuid('authorized_by'),
  closingId: uuid('closing_id'),
  /** 0011: who pays — the patient, or the invoice's guarantor settling its claim. */
  party: text('party', { enum: LINE_PAYERS }).notNull().default('patient'),
});
export type PaymentRow = typeof payment.$inferSelect;

export const cashierClosing = pgTable('cashier_closing', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  cashierUserId: uuid('cashier_user_id').notNull(),
  number: text('number').notNull(),
  currency: text('currency').notNull(),
  currencyDecimals: smallint('currency_decimals').notNull(),
  periodStart: ts('period_start').notNull(),
  periodEnd: ts('period_end').notNull(),
  paymentCount: integer('payment_count').notNull(),
  paymentsMinor: money('payments_minor').notNull(),
  refundsMinor: money('refunds_minor').notNull(),
  expected: jsonb('expected').$type<Record<string, number>>().notNull(),
  declared: jsonb('declared').$type<Record<string, number>>().notNull(),
  difference: jsonb('difference').$type<Record<string, number>>().notNull(),
  note: text('note'),
  closedAt: ts('closed_at').notNull().defaultNow(),
});
export type CashierClosingRow = typeof cashierClosing.$inferSelect;
