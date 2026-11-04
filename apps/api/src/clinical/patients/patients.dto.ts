import { z } from 'zod';
import { ALLERGY_CATEGORIES, ALLERGY_SEVERITIES, HISTORY_KINDS, SEXES } from '../../db/schema.js';

const Text = (max: number) => z.string().trim().min(1).max(max);
const OptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'not a date');

export const IdentifierInput = z.object({
  type: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  value: Text(100),
});

const AddressSchema = z
  .object({ line1: OptText(200), line2: OptText(200), city: OptText(100), region: OptText(100), postalCode: OptText(20), country: OptText(2) })
  .partial()
  .default({});

const Demographics = {
  givenName: OptText(200),
  familyName: OptText(200),
  sex: z.enum(SEXES).default('unknown'),
  dateOfBirth: IsoDate.optional().nullable(),
  birthDateEstimated: z.boolean().default(false),
  phone: OptText(40),
  email: z.string().trim().max(254).email().optional().nullable().or(z.literal('').transform(() => null)),
  address: AddressSchema,
};

export const CreatePatientSchema = z.object({
  ...Demographics,
  identifiers: z.array(IdentifierInput).max(20).default([]),
  /** FR-PAT-012: urgent/unidentified — no required fields, flagged until completed. */
  identityIncomplete: z.boolean().default(false),
  /** BR-004: set after the user reviewed the duplicate candidates the API returned. */
  duplicatesReviewed: z.boolean().default(false),
  siteId: z.string().uuid().optional(),
});
export type CreatePatientDto = z.infer<typeof CreatePatientSchema>;

export const UpdatePatientSchema = z
  .object({
    givenName: Demographics.givenName,
    familyName: Demographics.familyName,
    sex: z.enum(SEXES),
    dateOfBirth: IsoDate.nullable(),
    birthDateEstimated: z.boolean(),
    phone: Demographics.phone,
    email: Demographics.email,
    address: AddressSchema,
    identityIncomplete: z.boolean(),
    status: z.enum(['active', 'inactive', 'deceased']),
  })
  .partial()
  .extend({ rowVersion: z.number().int().positive() });
export type UpdatePatientDto = z.infer<typeof UpdatePatientSchema>;

export const ReplaceIdentifiersSchema = z.object({ identifiers: z.array(IdentifierInput).max(20), rowVersion: z.number().int().positive() });

export const DuplicateCheckSchema = z.object({
  givenName: OptText(200),
  familyName: OptText(200),
  dateOfBirth: IsoDate.optional().nullable(),
  phone: OptText(40),
  identifiers: z.array(IdentifierInput).max(20).default([]),
  excludePatientId: z.string().uuid().optional(),
});
export type DuplicateCheckDto = z.infer<typeof DuplicateCheckSchema>;

export const SearchSchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const AllergySchema = z.object({
  category: z.enum(ALLERGY_CATEGORIES),
  substance: Text(200),
  reaction: OptText(500),
  severity: z.enum(ALLERGY_SEVERITIES).default('unknown'),
  source: z.enum(['patient', 'family', 'record', 'clinician', 'other']).default('patient'),
  notedOn: IsoDate.optional().nullable(),
});
export const UpdateAllergySchema = AllergySchema.partial().extend({ status: z.enum(['active', 'inactive', 'entered_in_error']).optional() });

export const AllergyStatusSchema = z.object({ status: z.literal('no_known') });

export const HistorySchema = z.object({
  kind: z.enum(HISTORY_KINDS),
  description: Text(1000),
  onset: OptText(100),
});
export const UpdateHistorySchema = HistorySchema.partial().extend({ status: z.enum(['active', 'resolved', 'entered_in_error']).optional() });
