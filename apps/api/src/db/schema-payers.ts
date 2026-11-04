/**
 * Drizzle mirror of migration 0011 (payers, enrolments, claims). The SQL file is the source of
 * truth: RLS, composite foreign keys, the contract/enrolment/claim guards and the no-delete
 * grants live there only.
 */
import { bigint, boolean, date, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });
const money = (name: string) => bigint(name, { mode: 'number' });

export const PAYER_KINDS = ['insurer', 'tpa', 'corporate', 'other'] as const;
/** What a contract can cover: the service categories, and medications. */
export const COVERAGE_CATEGORIES = ['consultation', 'procedure', 'laboratory', 'imaging', 'supply', 'administrative', 'other', 'medication'] as const;
export type CoverageCategory = (typeof COVERAGE_CATEGORIES)[number];

export const payer = pgTable('payer', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind', { enum: PAYER_KINDS }).notNull(),
  priceList: text('price_list').notNull().default('self_pay'),
  contactName: text('contact_name'),
  phone: text('phone'),
  email: text('email'),
  address: text('address'),
  note: text('note'),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type PayerRow = typeof payer.$inferSelect;

export const payerContract = pgTable('payer_contract', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  payerId: uuid('payer_id').notNull(),
  contractNumber: text('contract_number'),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  covered: text('covered').array().$type<CoverageCategory[]>().notNull(),
  note: text('note'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type PayerContractRow = typeof payerContract.$inferSelect;

export const patientPayer = pgTable('patient_payer', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  payerId: uuid('payer_id').notNull(),
  memberId: text('member_id').notNull(),
  plan: text('plan'),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  active: boolean('active').notNull().default(true),
  note: text('note'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type PatientPayerRow = typeof patientPayer.$inferSelect;

export const payerClaim = pgTable('payer_claim', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  invoiceId: uuid('invoice_id').notNull(),
  payerId: uuid('payer_id').notNull(),
  patientPayerId: uuid('patient_payer_id').notNull(),
  memberId: text('member_id').notNull(),
  /** The plan as enrolled when the invoice was finalized. */
  plan: text('plan'),
  amountMinor: money('amount_minor').notNull(),
  submittedOn: date('submitted_on', { mode: 'string' }),
  submissionRef: text('submission_ref'),
  submittedBy: uuid('submitted_by'),
  writtenOffMinor: money('written_off_minor').notNull().default(0),
  writeOffReason: text('write_off_reason'),
  writtenOffBy: uuid('written_off_by'),
  writtenOffAt: ts('written_off_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type PayerClaimRow = typeof payerClaim.$inferSelect;
