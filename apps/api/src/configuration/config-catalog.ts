import { z } from 'zod';
import { isIanaTimezone } from '../common/timezone.js';
import { BUNDLED_CODE_SET_KEYS } from '../db/codesets.js';
import {
  DEFAULT_HEADER,
  DEFAULT_INVOICE,
  DEFAULT_PRESCRIPTION,
  DEFAULT_RECEIPT,
  DEFAULT_VISIT_SUMMARY,
  DocumentHeaderSchema,
  InvoiceTemplateSchema,
  PrescriptionTemplateSchema,
  ReceiptTemplateSchema,
  VisitSummaryTemplateSchema,
} from './document-template-schemas.js';

/**
 * Configuration catalog (FR-ADM-006, FR-LOC-002/003/005). The single source of truth for
 * which keys exist, their shape, their scope and — most importantly — their DEFAULTS.
 *
 * Defaults are conservative on purpose (Phase 1 plan §4 WS-3, ticket hpa): an organization
 * that never touches configuration gets correction window 0 h, unlimited retention and no
 * licence enforcement. Loosening a control is a conscious, audited, effective-dated act.
 *
 * `loosensWhen` tells the UI which direction of change deserves a warning (ticket hpg AC-5).
 */
export type ConfigGroup = 'localization' | 'regulatory' | 'identifiers' | 'billing' | 'appointments' | 'pharmacy' | 'patients' | 'documents' | 'clinical';
export type ConfigScope = 'organization' | 'site';

export interface ConfigKeyDef<T = unknown> {
  key: string;
  group: ConfigGroup;
  /** 'site' keys may be overridden per site; 'organization' keys may not. */
  scope: ConfigScope;
  schema: z.ZodType<T>;
  default: T;
  /** Returns true when `next` is more permissive than `prev` — the UI warns, the audit flags it. */
  loosensWhen?: (prev: T, next: T) => boolean;
}

const def = <T>(d: ConfigKeyDef<T>): ConfigKeyDef<T> => d;

const Locale = z.string().min(2).max(35).refine((v) => {
  try {
    return Intl.getCanonicalLocales(v).length === 1;
  } catch {
    return false;
  }
}, 'must be a valid BCP 47 locale, e.g. en-US, id-ID, ar-EG');

const Currency = z.string().length(3).regex(/^[A-Z]{3}$/).refine((v) => {
  try {
    new Intl.NumberFormat('en', { style: 'currency', currency: v });
    return true;
  } catch {
    return false;
  }
}, 'must be an ISO 4217 code known to the runtime');

export const IdentifierTypeSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  label: z.string().trim().min(1).max(60),
  /** Regex the value must match; null = free text. */
  pattern: z.string().max(200).nullable().default(null),
  required: z.boolean().default(false),
  unique: z.boolean().default(true),
  /** Hidden from forms but kept for history. */
  active: z.boolean().default(true),
});
export type IdentifierType = z.infer<typeof IdentifierTypeSchema>;

const IdentifierTypes = z.array(IdentifierTypeSchema).max(20).refine((arr) => new Set(arr.map((a) => a.key)).size === arr.length, 'identifier keys must be unique');

const uniqueKeys = <T extends { key: string }>(arr: T[]) => new Set(arr.map((a) => a.key)).size === arr.length;

/** FR-BIL-012: clinic-defined payment methods, recorded manually (gateways later). */
export const PaymentMethodSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  label: z.string().trim().min(1).max(60),
  /** e.g. card slip or transfer number must be entered. */
  requiresReference: z.boolean().default(false),
  /** Counted in the drawer at cashier closing. */
  countedInDrawer: z.boolean().default(false),
  active: z.boolean().default(true),
});
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

/** FR-BIL-005: tax rates, inclusive or exclusive; services and items name the rate they use. */
export const TaxRateSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  label: z.string().trim().min(1).max(60),
  /** Percent with at most two decimals, 0–100. */
  ratePercent: z.number().min(0).max(100).refine((v) => Math.round(v * 100) === v * 100, 'at most two decimals'),
  inclusive: z.boolean().default(false),
  active: z.boolean().default(true),
});
export type TaxRate = z.infer<typeof TaxRateSchema>;
const DocPrefix = z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,11}$/, 'capital letters, digits and dashes, at most 12');

export const ENCOUNTER_REQUIRED_FIELDS = ['identity', 'chief_complaint', 'findings', 'diagnosis', 'plan', 'practitioner_signoff'] as const;

export const CONFIG_CATALOG = [
  // ---- localization (FR-LOC-002) -----------------------------------------
  def({ key: 'localization.locale', group: 'localization', scope: 'site', schema: Locale, default: 'en-US' }),
  def({ key: 'localization.currency', group: 'localization', scope: 'organization', schema: Currency, default: 'USD' }),
  def({
    key: 'localization.currency_decimals',
    group: 'localization',
    scope: 'organization',
    // null = the currency's ISO minor-unit count from CLDR (USD → 2, JPY → 0, BHD → 3; IDR → 2,
    // although Indonesian clinics bill whole rupiah and set 0). Fixed once prices or invoices
    // exist, together with the currency: stored minor units are only meaningful with them.
    schema: z.number().int().min(0).max(4).nullable(),
    default: null,
  }),
  def({ key: 'localization.timezone', group: 'localization', scope: 'site', schema: z.string().refine(isIanaTimezone, 'must be an IANA timezone'), default: 'UTC' }),
  def({ key: 'localization.date_style', group: 'localization', scope: 'site', schema: z.enum(['short', 'medium', 'long']), default: 'medium' }),
  def({ key: 'localization.hour_cycle', group: 'localization', scope: 'site', schema: z.enum(['locale', 'h12', 'h23']), default: 'locale' }),
  def({ key: 'localization.first_day_of_week', group: 'localization', scope: 'site', schema: z.enum(['locale', 'monday', 'sunday', 'saturday']), default: 'locale' }),
  def({ key: 'localization.unit_system', group: 'localization', scope: 'organization', schema: z.enum(['metric', 'imperial']), default: 'metric' }),
  def({ key: 'localization.temperature_unit', group: 'localization', scope: 'organization', schema: z.enum(['C', 'F']), default: 'C' }),

  // ---- regulatory / record-keeping (FR-LOC-005) ----------------------------
  def({
    key: 'regulatory.correction_window_hours',
    group: 'regulatory',
    scope: 'organization',
    schema: z.number().int().min(0).max(24 * 30),
    default: 0, // finalized records cannot be corrected in place — only amended with a trail
    loosensWhen: (prev, next) => next > prev,
  }),
  def({
    key: 'regulatory.retention_years',
    group: 'regulatory',
    scope: 'organization',
    schema: z.number().int().min(1).max(100).nullable(), // null = unlimited
    default: null,
    loosensWhen: (prev, next) => prev === null ? next !== null : next !== null && next < prev,
  }),
  def({
    key: 'regulatory.practitioner_license_enforcement',
    group: 'regulatory',
    scope: 'organization',
    schema: z.enum(['off', 'warn', 'block']),
    default: 'off', // licence schemes differ by country; wrong enforcement blocks legitimate clinicians
    loosensWhen: (prev, next) => rank(next) < rank(prev),
  }),
  def({
    key: 'regulatory.required_encounter_fields',
    group: 'regulatory',
    scope: 'organization',
    schema: z.array(z.enum(ENCOUNTER_REQUIRED_FIELDS)).max(ENCOUNTER_REQUIRED_FIELDS.length).refine((a) => a.includes('practitioner_signoff'), 'practitioner_signoff can never be removed'),
    default: ['identity', 'findings', 'diagnosis', 'plan', 'practitioner_signoff'],
    loosensWhen: (prev, next) => prev.some((f) => !next.includes(f)),
  }),
  def({
    key: 'regulatory.required_patient_fields',
    group: 'regulatory',
    scope: 'organization',
    schema: z.array(z.enum(['given_name', 'family_name', 'date_of_birth', 'sex', 'phone', 'address', 'identifier'])).max(7),
    default: ['given_name', 'date_of_birth', 'sex'],
    loosensWhen: (prev, next) => prev.some((f) => !next.includes(f)),
  }),

  // ---- identifier types (FR-LOC-003) ----------------------------------------
  def({
    key: 'identifiers.patient_types',
    group: 'identifiers',
    scope: 'organization',
    schema: IdentifierTypes,
    default: [
      { key: 'national_id', label: 'National ID', pattern: null, required: false, unique: true, active: true },
      { key: 'passport', label: 'Passport', pattern: null, required: false, unique: true, active: true },
      { key: 'insurance_member', label: 'Insurance member number', pattern: null, required: false, unique: false, active: true },
    ],
  }),
  def({
    key: 'identifiers.practitioner_types',
    group: 'identifiers',
    scope: 'organization',
    schema: IdentifierTypes,
    default: [{ key: 'license', label: 'Professional licence number', pattern: null, required: false, unique: true, active: true }],
  }),

  // ---- billing (FR-BIL-004, 005, 008, 012) -----------------------------------
  def({
    key: 'billing.payment_methods',
    group: 'billing',
    scope: 'organization',
    schema: z.array(PaymentMethodSchema).min(1).max(20).refine(uniqueKeys, 'method keys must be unique').refine((a) => a.some((m) => m.active), 'keep at least one active method'),
    default: [
      { key: 'cash', label: 'Cash', requiresReference: false, countedInDrawer: true, active: true },
      { key: 'card', label: 'Debit / credit card', requiresReference: true, countedInDrawer: false, active: true },
      { key: 'bank_transfer', label: 'Bank transfer', requiresReference: true, countedInDrawer: false, active: true },
      { key: 'qr', label: 'QR / mobile wallet', requiresReference: true, countedInDrawer: false, active: true },
    ],
  }),
  def({
    key: 'billing.tax_rates',
    group: 'billing',
    scope: 'organization',
    // Default none (FR-BIL-005): tax rules differ by country and by service.
    schema: z.array(TaxRateSchema).max(20).refine(uniqueKeys, 'tax keys must be unique'),
    default: [],
  }),
  def({ key: 'billing.invoice_prefix', group: 'billing', scope: 'organization', schema: DocPrefix, default: 'INV' }),
  def({ key: 'billing.receipt_prefix', group: 'billing', scope: 'organization', schema: DocPrefix, default: 'RCP' }),
  def({
    key: 'billing.prescription_charges',
    group: 'billing',
    scope: 'organization',
    // 'dispensed' (default, PO decision 25 Oct): what the pharmacy dispenses is charged, as it is
    // dispensed (FR-PHM-003, FR-BIL-003). 'prescribed': prescribed quantities are charged on the
    // visit's invoice (a clinic that hands medication out without the pharmacy screens).
    // 'none': the clinic does not sell medication.
    schema: z.enum(['prescribed', 'dispensed', 'none']),
    default: 'dispensed',
  }),

  // ---- appointments (FR-APT-013) -------------------------------------------
  // How far ahead a slot can be booked, in days (site calendar).
  def({ key: 'appointments.booking_horizon_days', group: 'appointments', scope: 'site', schema: z.number().int().min(1).max(366), default: 90 }),
  // Minutes after the start before an absent patient may be marked as a no-show.
  def({ key: 'appointments.no_show_after_minutes', group: 'appointments', scope: 'site', schema: z.number().int().min(0).max(240), default: 15 }),

  // ---- patients (FR-PAT-008) --------------------------------------------------
  // Consents every patient should have given: a patient without one in force (or with one given
  // to an older form) is flagged on their record. Never blocks care.
  def({
    key: 'patients.required_consents',
    group: 'patients',
    scope: 'organization',
    schema: z.array(z.enum(['treatment', 'data_processing', 'communication'])).max(3).refine((a) => new Set(a).size === a.length, 'each kind once'),
    default: ['data_processing'],
    loosensWhen: (prev, next) => prev.some((k) => !next.includes(k)),
  }),

  // ---- clinical coding (FR-CLN-011, OD-05) ----------------------------------------
  // Which code sets bundled with UCMS the clinic codes diagnoses with (search, favourites,
  // new codings). Turning one off hides it from new codings; recorded diagnoses keep their
  // code and text. The clinic's own imported sets are switched on the code-sets page.
  def({
    key: 'clinical.bundled_code_sets',
    group: 'clinical',
    scope: 'organization',
    schema: z.array(z.enum(BUNDLED_CODE_SET_KEYS)).max(BUNDLED_CODE_SET_KEYS.length).refine((a) => new Set(a).size === a.length, 'each set once'),
    default: ['icd10_who'],
  }),

  // ---- documents (FR-ADM-011) ---------------------------------------------------
  // The letterhead and the four configurable documents; per site, effective-dated.
  def({ key: 'documents.header', group: 'documents', scope: 'site', schema: DocumentHeaderSchema, default: DEFAULT_HEADER }),
  def({ key: 'documents.prescription', group: 'documents', scope: 'site', schema: PrescriptionTemplateSchema, default: DEFAULT_PRESCRIPTION }),
  def({ key: 'documents.receipt', group: 'documents', scope: 'site', schema: ReceiptTemplateSchema, default: DEFAULT_RECEIPT }),
  def({ key: 'documents.invoice', group: 'documents', scope: 'site', schema: InvoiceTemplateSchema, default: DEFAULT_INVOICE }),
  def({ key: 'documents.visit_summary', group: 'documents', scope: 'site', schema: VisitSummaryTemplateSchema, default: DEFAULT_VISIT_SUMMARY }),

  // ---- pharmacy (FR-PHM-008) -------------------------------------------------
  // A batch with stock that expires within this many days (site calendar) is flagged.
  def({ key: 'pharmacy.near_expiry_days', group: 'pharmacy', scope: 'site', schema: z.number().int().min(1).max(730), default: 90 }),
] as const satisfies readonly ConfigKeyDef<any>[];

function rank(v: string): number {
  return ({ off: 0, warn: 1, block: 2 } as Record<string, number>)[v] ?? 0;
}

export type ConfigKey = (typeof CONFIG_CATALOG)[number]['key'];
const BY_KEY = new Map<string, ConfigKeyDef>(CONFIG_CATALOG.map((d) => [d.key, d as ConfigKeyDef]));

export function configDef(key: string): ConfigKeyDef | undefined {
  return BY_KEY.get(key);
}

export function isConfigKey(key: string): key is ConfigKey {
  return BY_KEY.has(key);
}

/** Minor-unit digits for a currency per the runtime's CLDR data (USD → 2, JPY → 0, BHD → 3). */
export function currencyDecimals(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}
