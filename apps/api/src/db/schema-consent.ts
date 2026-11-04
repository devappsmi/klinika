/**
 * Drizzle mirror of migration 0013 (consent forms, patient consent decisions, data import and
 * export logs). The SQL file is the source of truth: RLS, composite foreign keys, the
 * append-only and ordering guards live there only.
 */
import { integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const CONSENT_KINDS = ['treatment', 'data_processing', 'communication'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];
export const CONSENT_DECISIONS = ['granted', 'refused', 'withdrawn'] as const;
export const CONSENT_METHODS = ['signed_paper', 'electronic', 'verbal'] as const;
export const CONSENT_CHANNELS = ['sms', 'email', 'phone', 'whatsapp', 'post'] as const;

export const consentForm = pgTable('consent_form', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  kind: text('kind', { enum: CONSENT_KINDS }).notNull(),
  version: integer('version').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});
export type ConsentFormRow = typeof consentForm.$inferSelect;

export const patientConsent = pgTable('patient_consent', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  kind: text('kind', { enum: CONSENT_KINDS }).notNull(),
  formId: uuid('form_id').notNull(),
  decision: text('decision', { enum: CONSENT_DECISIONS }).notNull(),
  channels: text('channels').array().notNull().default([]),
  method: text('method', { enum: CONSENT_METHODS }).notNull(),
  signedBy: text('signed_by', { enum: ['patient', 'representative'] }).notNull(),
  representativeName: text('representative_name'),
  representativeRelationship: text('representative_relationship'),
  note: text('note'),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by').notNull(),
});
export type PatientConsentRow = typeof patientConsent.$inferSelect;

/** 0013: a master data import — what was loaded, by whom, with what result (FR-ADM-016). */
export const dataImport = pgTable('data_import', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  entity: text('entity').notNull(),
  fileName: text('file_name').notNull(),
  fileSha256: text('file_sha256').notNull(),
  rowCount: integer('row_count').notNull(),
  created: jsonb('created').$type<Record<string, number>>().notNull(),
  importedAt: ts('imported_at').notNull().defaultNow(),
  importedBy: uuid('imported_by').notNull(),
});
