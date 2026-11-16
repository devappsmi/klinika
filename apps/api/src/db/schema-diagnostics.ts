/**
 * Drizzle mirror of migration 0017 (orders and results of diagnostic tests). The SQL file is the source of truth:
 * RLS, the order status machine, the append-only result lines and reports, the flag-versus-range check and the
 * no-delete grants live there only. Reference ranges and values are numeric(18,6) — strings in JS, compared in SQL.
 */
import { boolean, customType, integer, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });
const dec = (name: string) => numeric(name, { precision: 18, scale: 6 });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const DIAGNOSTIC_CATEGORIES = ['laboratory', 'radiology'] as const;
export type DiagnosticCategory = (typeof DIAGNOSTIC_CATEGORIES)[number];
export const ORDER_STATUSES = ['ordered', 'in_progress', 'resulted', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const RESULT_FLAGS = ['low', 'high', 'abnormal', 'normal'] as const;
export type ResultFlag = (typeof RESULT_FLAGS)[number];

export const diagnosticTest = pgTable('diagnostic_test', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  category: text('category', { enum: DIAGNOSTIC_CATEGORIES }).notNull(),
  loincCode: text('loinc_code'),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type DiagnosticTestRow = typeof diagnosticTest.$inferSelect;

export const diagnosticTestAnalyte = pgTable('diagnostic_test_analyte', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  testId: uuid('test_id').notNull(),
  name: text('name').notNull(),
  loincCode: text('loinc_code'),
  unit: text('unit'),
  refLow: dec('ref_low'),
  refHigh: dec('ref_high'),
  refText: text('ref_text'),
  sort: integer('sort').notNull().default(0),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type DiagnosticAnalyteRow = typeof diagnosticTestAnalyte.$inferSelect;

export const partnerLab = pgTable('partner_lab', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  name: text('name').notNull(),
  contact: text('contact'),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type PartnerLabRow = typeof partnerLab.$inferSelect;

export const diagnosticOrder = pgTable('diagnostic_order', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  testId: uuid('test_id').notNull(),
  number: text('number').notNull(),
  category: text('category', { enum: DIAGNOSTIC_CATEGORIES }).notNull(),
  testCode: text('test_code').notNull(),
  testName: text('test_name').notNull(),
  testLoinc: text('test_loinc'),
  destination: text('destination', { enum: ['internal', 'partner'] }).notNull(),
  partnerLabId: uuid('partner_lab_id'),
  partnerLabName: text('partner_lab_name'),
  status: text('status', { enum: ORDER_STATUSES }).notNull().default('ordered'),
  note: text('note'),
  orderedBy: uuid('ordered_by').notNull(),
  orderedAt: ts('ordered_at').notNull().defaultNow(),
  inProgressAt: ts('in_progress_at'),
  inProgressBy: uuid('in_progress_by'),
  resultedAt: ts('resulted_at'),
  resultedBy: uuid('resulted_by'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
  acknowledgedAt: ts('acknowledged_at'),
  acknowledgedBy: uuid('acknowledged_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
});
export type DiagnosticOrderRow = typeof diagnosticOrder.$inferSelect;

export const diagnosticResult = pgTable('diagnostic_result', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  orderId: uuid('order_id').notNull(),
  analyteId: uuid('analyte_id'),
  name: text('name').notNull(),
  loincCode: text('loinc_code'),
  valueNumeric: dec('value_numeric'),
  valueText: text('value_text'),
  unit: text('unit'),
  refLow: dec('ref_low'),
  refHigh: dec('ref_high'),
  refText: text('ref_text'),
  flag: text('flag', { enum: RESULT_FLAGS }),
  sort: integer('sort').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type DiagnosticResultRow = typeof diagnosticResult.$inferSelect;

export const diagnosticAttachment = pgTable('diagnostic_attachment', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  orderId: uuid('order_id').notNull(),
  fileName: text('file_name').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  data: bytea('data').notNull(),
  uploadedBy: uuid('uploaded_by').notNull(),
  uploadedAt: ts('uploaded_at').notNull().defaultNow(),
});
export type DiagnosticAttachmentRow = typeof diagnosticAttachment.$inferSelect;
