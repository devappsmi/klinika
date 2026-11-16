/**
 * Drizzle mirror of migration 0006 (core clinical flow). The SQL file is the source of truth:
 * RLS, composite foreign keys, lock triggers and the no-delete grants live there only.
 */
import { boolean, date, integer, jsonb, numeric, pgTable, text, timestamp, uuid, bigint } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const orgCounter = pgTable('org_counter', {
  organizationId: uuid('organization_id').notNull(),
  scope: text('scope').notNull(),
  period: text('period').notNull(),
  value: bigint('value', { mode: 'number' }).notNull(),
});

export const PROFESSIONS = ['physician', 'nurse', 'midwife', 'dentist', 'pharmacist', 'clinical_officer', 'other'] as const;
export const practitioner = pgTable('practitioner', {
  organizationId: uuid('organization_id').notNull(),
  userId: uuid('user_id').notNull(),
  profession: text('profession', { enum: PROFESSIONS }).notNull(),
  licenseNumber: text('license_number'),
  licenseIssuer: text('license_issuer'),
  licenseExpiresOn: date('license_expires_on', { mode: 'string' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});

export const SEXES = ['female', 'male', 'other', 'unknown'] as const;
export const ALLERGY_STATUSES = ['unknown', 'no_known', 'recorded'] as const;
export const patient = pgTable('patient', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  mrn: text('mrn').notNull(),
  givenName: text('given_name'),
  familyName: text('family_name'),
  sex: text('sex', { enum: SEXES }).notNull(),
  dateOfBirth: date('date_of_birth', { mode: 'string' }),
  birthDateEstimated: boolean('birth_date_estimated').notNull(),
  phone: text('phone'),
  email: text('email'),
  address: jsonb('address').$type<Record<string, string>>().notNull(),
  identityIncomplete: boolean('identity_incomplete').notNull(),
  allergyStatus: text('allergy_status', { enum: ALLERGY_STATUSES }).notNull(),
  status: text('status', { enum: ['active', 'inactive', 'deceased'] }).notNull(),
  nameSearch: text('name_search'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  rowVersion: integer('row_version').notNull(),
});
export type PatientRow = typeof patient.$inferSelect;

export const patientIdentifier = pgTable('patient_identifier', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  typeKey: text('type_key').notNull(),
  value: text('value').notNull(),
  normalizedValue: text('normalized_value').notNull(),
  enforceUnique: boolean('enforce_unique').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const ALLERGY_CATEGORIES = ['medication', 'food', 'environment', 'other'] as const;
export const ALLERGY_SEVERITIES = ['mild', 'moderate', 'severe', 'unknown'] as const;
export const allergy = pgTable('allergy', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  category: text('category', { enum: ALLERGY_CATEGORIES }).notNull(),
  substance: text('substance').notNull(),
  reaction: text('reaction'),
  severity: text('severity', { enum: ALLERGY_SEVERITIES }).notNull(),
  status: text('status', { enum: ['active', 'inactive', 'entered_in_error'] }).notNull(),
  source: text('source', { enum: ['patient', 'family', 'record', 'clinician', 'other'] }).notNull(),
  notedOn: date('noted_on', { mode: 'string' }),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type AllergyRow = typeof allergy.$inferSelect;

export const HISTORY_KINDS = ['condition', 'medication', 'surgery', 'family', 'social', 'other'] as const;
export const patientHistory = pgTable('patient_history', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  kind: text('kind', { enum: HISTORY_KINDS }).notNull(),
  description: text('description').notNull(),
  onset: text('onset'),
  status: text('status', { enum: ['active', 'resolved', 'entered_in_error'] }).notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});

export const codeSystem = pgTable('code_system', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  kind: text('kind', { enum: ['diagnosis', 'procedure'] }).notNull(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  version: text('version').notNull(),
  active: boolean('active').notNull(),
  codeCount: integer('code_count').notNull(),
  importedAt: ts('imported_at').notNull().defaultNow(),
  importedBy: uuid('imported_by'),
});

export const code = pgTable('code', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  codeSystemId: uuid('code_system_id').notNull(),
  code: text('code').notNull(),
  display: text('display').notNull(),
  search: text('search'),
});

export const codeFavourite = pgTable('code_favourite', {
  organizationId: uuid('organization_id').notNull(),
  userId: uuid('user_id').notNull(),
  codeId: uuid('code_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const medication = pgTable('medication', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  name: text('name').notNull(),
  genericName: text('generic_name'),
  form: text('form'),
  strength: text('strength'),
  dispenseUnit: text('dispense_unit'),
  defaultRoute: text('default_route'),
  externalCode: text('external_code'),
  externalSystem: text('external_system'),
  /** Added by 0007 (billing): the tax rate key this item is billed with. */
  taxKey: text('tax_key'),
  /** Added by 0009 (pharmacy): drug or consumable (FR-PHM-001), minimum usable stock per site (FR-PHM-008). */
  itemType: text('item_type', { enum: ['drug', 'consumable'] }).notNull().default('drug'),
  minStock: numeric('min_stock', { precision: 12, scale: 3 }),
  active: boolean('active').notNull(),
  nameSearch: text('name_search'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type MedicationRow = typeof medication.$inferSelect;

export const QUEUE_STATUSES = ['waiting', 'called', 'in_consultation', 'completed', 'cancelled', 'no_show'] as const;
export const queueTicket = pgTable('queue_ticket', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  serviceDate: date('service_date', { mode: 'string' }).notNull(),
  number: integer('number').notNull(),
  label: text('label').notNull(),
  patientId: uuid('patient_id').notNull(),
  practitionerUserId: uuid('practitioner_user_id'),
  kind: text('kind', { enum: ['walk_in', 'appointment'] }).notNull(),
  priority: text('priority', { enum: ['normal', 'urgent'] }).notNull(),
  reason: text('reason'),
  status: text('status', { enum: QUEUE_STATUSES }).notNull(),
  arrivedAt: ts('arrived_at').notNull().defaultNow(),
  calledAt: ts('called_at'),
  calledBy: uuid('called_by'),
  completedAt: ts('completed_at'),
  cancelReason: text('cancel_reason'),
  encounterId: uuid('encounter_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type QueueTicketRow = typeof queueTicket.$inferSelect;

export const ENCOUNTER_STATUSES = ['draft', 'in_progress', 'finalized', 'amended', 'closed', 'cancelled'] as const;
export type EncounterStatus = (typeof ENCOUNTER_STATUSES)[number];
export interface EncounterNote {
  subjective?: string | null;
  objective?: string | null;
  assessment?: string | null;
  plan?: string | null;
  education?: string | null;
  followUp?: { when?: string | null; instructions?: string | null };
}
export const encounter = pgTable('encounter', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  practitionerUserId: uuid('practitioner_user_id').notNull(),
  queueTicketId: uuid('queue_ticket_id'),
  status: text('status', { enum: ENCOUNTER_STATUSES }).notNull(),
  chiefComplaint: text('chief_complaint'),
  reasonForVisit: text('reason_for_visit'),
  note: jsonb('note').$type<EncounterNote>().notNull(),
  allergiesReviewedAt: ts('allergies_reviewed_at'),
  allergiesReviewedBy: uuid('allergies_reviewed_by'),
  startedAt: ts('started_at').notNull().defaultNow(),
  finalizedAt: ts('finalized_at'),
  finalizedBy: uuid('finalized_by'),
  version: integer('version').notNull(),
  closedAt: ts('closed_at'),
  cancelledAt: ts('cancelled_at'),
  cancelReason: text('cancel_reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  rowVersion: integer('row_version').notNull(),
});
export type EncounterRow = typeof encounter.$inferSelect;

export const encounterDiagnosis = pgTable('encounter_diagnosis', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  codeId: uuid('code_id'),
  /** Added by 0014: a code of a set bundled with UCMS (system_code). */
  systemCodeId: uuid('system_code_id'),
  codeSystem: text('code_system'),
  code: text('code'),
  display: text('display').notNull(),
  rank: text('rank', { enum: ['primary', 'secondary'] }).notNull(),
  certainty: text('certainty', { enum: ['confirmed', 'provisional', 'differential'] }).notNull(),
  note: text('note'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const encounterProcedure = pgTable('encounter_procedure', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  codeId: uuid('code_id'),
  codeSystem: text('code_system'),
  code: text('code'),
  display: text('display').notNull(),
  performerUserId: uuid('performer_user_id'),
  performedAt: ts('performed_at').notNull().defaultNow(),
  note: text('note'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const VITAL_KINDS = ['bp_systolic', 'bp_diastolic', 'heart_rate', 'respiratory_rate', 'temperature', 'spo2', 'weight', 'height', 'pain_score', 'blood_glucose'] as const;
export type VitalKind = (typeof VITAL_KINDS)[number];
export const vitalSign = pgTable('vital_sign', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id'),
  panelId: uuid('panel_id').notNull(),
  kind: text('kind', { enum: VITAL_KINDS }).notNull(),
  value: numeric('value', { precision: 10, scale: 3 }).notNull(),
  unit: text('unit').notNull(),
  measuredAt: ts('measured_at').notNull(),
  status: text('status', { enum: ['final', 'entered_in_error'] }).notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
});

export const encounterVersion = pgTable('encounter_version', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  version: integer('version').notNull(),
  kind: text('kind', { enum: ['final', 'correction'] }).notNull(),
  reason: text('reason'),
  content: jsonb('content').notNull(),
  signedBy: uuid('signed_by').notNull(),
  signedAt: ts('signed_at').notNull().defaultNow(),
});

export const encounterAddendum = pgTable('encounter_addendum', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  text: text('text').notNull(),
  authorUserId: uuid('author_user_id').notNull(),
  /** Set when the addendum announces a supplementary prescription written after sign-off (0016). */
  prescriptionId: uuid('prescription_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const prescription = pgTable('prescription', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  siteId: uuid('site_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  prescriberUserId: uuid('prescriber_user_id').notNull(),
  number: text('number').notNull(),
  status: text('status', { enum: ['draft', 'finalized', 'cancelled'] }).notNull(),
  note: text('note'),
  allergyReview: jsonb('allergy_review').$type<AllergyReview | null>(),
  finalizedAt: ts('finalized_at'),
  finalizedBy: uuid('finalized_by'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
  /** Written on a signed visit after sign-off, with a reason (0016); fixed at birth. */
  supplementary: boolean('supplementary').notNull().default(false),
  supplementaryReason: text('supplementary_reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull(),
});
export type PrescriptionRow = typeof prescription.$inferSelect;
export interface AllergyReview {
  reviewedAt: string;
  allergyStatus: string;
  activeAllergies: { id: string; substance: string; severity: string }[];
  matches: { allergyId: string; substance: string; item: string }[];
  overrideReason: string | null;
}

export const prescriptionItem = pgTable('prescription_item', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  prescriptionId: uuid('prescription_id').notNull(),
  medicationId: uuid('medication_id'),
  medicationName: text('medication_name').notNull(),
  form: text('form'),
  strength: text('strength'),
  dose: numeric('dose', { precision: 12, scale: 3 }),
  doseUnit: text('dose_unit'),
  frequency: text('frequency'),
  route: text('route'),
  duration: numeric('duration', { precision: 8, scale: 2 }),
  durationUnit: text('duration_unit', { enum: ['day', 'week', 'month'] }),
  quantity: numeric('quantity', { precision: 12, scale: 3 }),
  quantityUnit: text('quantity_unit'),
  asNeeded: boolean('as_needed').notNull(),
  instructions: text('instructions'),
  sort: integer('sort').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type PrescriptionItemRow = typeof prescriptionItem.$inferSelect;
