import type { ApiError } from '~/composables/useApi';

/**
 * Shared types and helpers for the core clinical flow (Phase 2 MVP slice):
 * patient → queue → encounter → prescription → sign-off. Shapes mirror apps/api/src/clinical.
 */

export type Sex = 'female' | 'male' | 'other' | 'unknown';
export type AllergyStatus = 'unknown' | 'no_known' | 'recorded';

export interface PatientSummary {
  id: string;
  mrn: string;
  displayName: string;
  givenName: string | null;
  familyName: string | null;
  sex: Sex;
  dateOfBirth: string | null;
  birthDateEstimated: boolean;
  phone: string | null;
  identityIncomplete: boolean;
  status: 'active' | 'inactive' | 'deceased';
}

export interface Allergy {
  id: string;
  category: 'medication' | 'food' | 'environment' | 'other';
  substance: string;
  reaction: string | null;
  severity: 'mild' | 'moderate' | 'severe' | 'unknown';
  status?: 'active' | 'inactive' | 'entered_in_error';
  source?: string;
  notedOn?: string | null;
}

export interface PatientDetail extends PatientSummary {
  email?: string | null;
  address?: Record<string, string | null>;
  identifiers: { type: string; value: string }[];
  rowVersion: number;
  allergyStatus?: AllergyStatus;
  allergies?: Allergy[];
  /** FR-PAT-008: required consents not in force, or given to an older form. */
  consentAttention?: ('treatment' | 'data_processing' | 'communication')[];
}

export interface DuplicateCandidate extends PatientSummary {
  reasons: string[];
}

export interface IdentifierTypeRule {
  key: string;
  label: string;
  pattern: string | null;
  required: boolean;
  unique: boolean;
}

export interface QueueTicket {
  id: string;
  number: number;
  label: string;
  status: 'waiting' | 'called' | 'in_consultation' | 'completed' | 'cancelled' | 'no_show';
  priority: 'normal' | 'urgent';
  reason: string | null;
  arrivedAt: string;
  calledAt: string | null;
  practitionerUserId: string | null;
  practitionerName: string | null;
  encounterId: string | null;
  encounterStatus: string | null;
  patient: PatientSummary;
  /** Set when the ticket came from an appointment's check-in. */
  appointment?: { id: string; startsAt: string } | null;
}

export interface Practitioner {
  userId: string;
  displayName: string;
  status: 'active' | 'disabled';
  canSign: boolean;
  profession: string | null;
  licenseNumber: string | null;
  licenseIssuer: string | null;
  licenseExpiresOn: string | null;
}

export interface EncounterNote {
  subjective?: string | null;
  objective?: string | null;
  assessment?: string | null;
  plan?: string | null;
  education?: string | null;
  followUp?: { when?: string | null; instructions?: string | null };
}

export type EncounterStatus = 'draft' | 'in_progress' | 'finalized' | 'amended' | 'closed' | 'cancelled';

export interface Diagnosis {
  id: string;
  codeId: string | null;
  codeSystem: string | null;
  code: string | null;
  display: string;
  rank: 'primary' | 'secondary';
  certainty: 'confirmed' | 'provisional' | 'differential';
  note: string | null;
}

export interface Procedure {
  id: string;
  codeId: string | null;
  codeSystem: string | null;
  code: string | null;
  display: string;
  performedAt: string;
  note: string | null;
}

export interface Vital {
  id: string;
  panelId: string;
  kind: VitalKind;
  value: number;
  unit: string;
  measuredAt: string;
}

export interface RxItem {
  id?: string;
  medicationId: string | null;
  medicationName: string | null;
  form: string | null;
  strength: string | null;
  dose: number | null;
  doseUnit: string | null;
  frequency: string | null;
  route: string | null;
  duration: number | null;
  durationUnit: 'day' | 'week' | 'month' | null;
  quantity: number | null;
  quantityUnit: string | null;
  asNeeded: boolean;
  instructions: string | null;
  /** How much the pharmacy has dispensed (finalized prescriptions). */
  dispensedQuantity?: number;
}

export interface PrescriptionRef {
  id: string;
  number: string;
  status: 'draft' | 'finalized' | 'cancelled';
  prescriberUserId: string;
  finalizedAt: string | null;
  cancelReason: string | null;
  /** Written on a signed visit after sign-off, with the reason (migration 0016). */
  supplementary?: boolean;
  supplementaryReason?: string | null;
  /** BRD §7.1 state including dispensing (partially dispensed, dispensed, closed). */
  dispenseStatus?: import('~/composables/usePharmacy').DispenseStatus;
  items: RxItem[];
}

export interface EncounterView {
  encounter: {
    id: string;
    status: EncounterStatus;
    siteId: string;
    patientId: string;
    practitionerUserId: string;
    practitionerName: string | null;
    queueTicketId: string | null;
    chiefComplaint: string | null;
    reasonForVisit: string | null;
    note: EncounterNote;
    allergiesReviewedAt: string | null;
    allergiesReviewedBy: string | null;
    startedAt: string;
    finalizedAt: string | null;
    finalizedBy: string | null;
    finalizedByName: string | null;
    version: number;
    rowVersion: number;
    cancelReason: string | null;
  };
  patient: (PatientSummary & { allergyStatus: AllergyStatus }) | null;
  allergies: Allergy[];
  diagnoses: Diagnosis[];
  procedures: Procedure[];
  vitals: Vital[];
  prescriptions: PrescriptionRef[];
  missing: string[];
  versions: { version: number; kind: 'final' | 'correction'; reason: string | null; signedBy: string; signedAt: string }[];
  addenda: { id: string; text: string; authorUserId: string; createdAt: string; prescriptionId?: string | null }[];
  correction: { windowHours: number; correctableUntil: string | null; allowed: boolean };
}

export interface CodeHit {
  id: string;
  code: string;
  display: string;
  system: string;
  systemName: string;
  version: string;
  /** Bundled sets: true = the most specific level, false = a category with codes under it. */
  leaf: boolean | null;
  /** A code of the clinic's own imported set, or of a set bundled with UCMS (OD-05). */
  source: 'clinic' | 'bundled';
}

export const OPEN_STATUSES: EncounterStatus[] = ['draft', 'in_progress'];
export const isOpenEncounter = (s: EncounterStatus) => OPEN_STATUSES.includes(s);

export const ENCOUNTER_STATUS_COLOR: Record<EncounterStatus, string> = {
  draft: 'clinical-draft',
  in_progress: 'primary',
  finalized: 'clinical-signed',
  amended: 'clinical-amended',
  closed: 'secondary',
  cancelled: 'secondary',
};

export const QUEUE_STATUS_COLOR: Record<QueueTicket['status'], string> = {
  waiting: 'clinical-queue-waiting',
  called: 'warning',
  in_consultation: 'clinical-queue-inservice',
  completed: 'success',
  cancelled: 'secondary',
  no_show: 'secondary',
};

// ---- vital signs ---------------------------------------------------------------------------

export const VITAL_KINDS = ['bp_systolic', 'bp_diastolic', 'heart_rate', 'respiratory_rate', 'temperature', 'spo2', 'weight', 'height', 'pain_score', 'blood_glucose'] as const;
export type VitalKind = (typeof VITAL_KINDS)[number];

/** Canonical (stored) unit per kind and the accepted entry units — mirrors clinical-rules.ts. */
export const VITAL_UNITS: Record<VitalKind, { canonical: string; entry: string[] }> = {
  bp_systolic: { canonical: 'mm[Hg]', entry: ['mm[Hg]'] },
  bp_diastolic: { canonical: 'mm[Hg]', entry: ['mm[Hg]'] },
  heart_rate: { canonical: '/min', entry: ['/min'] },
  respiratory_rate: { canonical: '/min', entry: ['/min'] },
  temperature: { canonical: 'Cel', entry: ['Cel', '[degF]'] },
  spo2: { canonical: '%', entry: ['%'] },
  weight: { canonical: 'kg', entry: ['kg', 'g', '[lb_av]'] },
  height: { canonical: 'cm', entry: ['cm', 'm', '[in_i]'] },
  pain_score: { canonical: '{score}', entry: ['{score}'] },
  blood_glucose: { canonical: 'mmol/L', entry: ['mmol/L', 'mg/dL'] },
};

/** UCUM code → what a person reads. */
export const UNIT_LABEL: Record<string, string> = {
  'mm[Hg]': 'mmHg',
  '/min': '/min',
  Cel: '°C',
  '[degF]': '°F',
  '%': '%',
  kg: 'kg',
  g: 'g',
  '[lb_av]': 'lb',
  cm: 'cm',
  m: 'm',
  '[in_i]': 'in',
  '{score}': '/10',
  'mmol/L': 'mmol/L',
  'mg/dL': 'mg/dL',
};

/** Entry unit the clinic expects by default (localization.unit_system / temperature_unit). */
export function defaultEntryUnit(kind: VitalKind, b: { unitSystem: 'metric' | 'imperial'; temperatureUnit: 'C' | 'F' }): string {
  if (kind === 'temperature') return b.temperatureUnit === 'F' ? '[degF]' : 'Cel';
  if (kind === 'weight') return b.unitSystem === 'imperial' ? '[lb_av]' : 'kg';
  if (kind === 'height') return b.unitSystem === 'imperial' ? '[in_i]' : 'cm';
  return VITAL_UNITS[kind].canonical;
}

// ---- helpers ---------------------------------------------------------------------------------

/** Whole years between a YYYY-MM-DD birth date and today (local calendar). */
export function ageOf(dob: string | null): number | null {
  if (!dob) return null;
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number];
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1;
  return age;
}

/**
 * The browser keeps an unsaved note only for this tab (sessionStorage), never across a closed
 * tab or another user's sign-in on a shared computer. Every access is guarded: storage can be
 * unavailable (private mode, blocked site data).
 */
const DRAFT_PREFIX = 'ucms.encounter-draft.';
export const draftStore = {
  read<T>(id: string): T | null {
    try {
      const raw = sessionStorage.getItem(DRAFT_PREFIX + id);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  },
  write(id: string, value: unknown) {
    try {
      sessionStorage.setItem(DRAFT_PREFIX + id, JSON.stringify(value));
    } catch {
      /* storage unavailable: autosave to the server still runs */
    }
  },
  clear(id: string) {
    try {
      sessionStorage.removeItem(DRAFT_PREFIX + id);
    } catch {
      /* ignore */
    }
  },
  clearAll() {
    try {
      for (const k of Object.keys(sessionStorage)) if (k.startsWith(DRAFT_PREFIX)) sessionStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

/** API error → a sentence for the person in front of the screen. Unknown codes fall back to the API message. */
export function useClinicalErrors() {
  const { t, te } = useI18n();
  return (e: unknown): string => {
    const err = (e ?? {}) as ApiError & Record<string, unknown>;
    if (err.code === 'NETWORK') return t('clinical.errors.NETWORK');
    if (err.code && te(`clinical.errors.${err.code}`)) {
      const missing = Array.isArray(err.missing) ? (err.missing as unknown[]).map((m) => (typeof m === 'string' ? (te(`clinical.missing.${m}`) ? t(`clinical.missing.${m}`) : m) : t('clinical.rx.missingLine', { item: (m as { item: number }).item, field: t(`clinical.rx.missingField.${(m as { field: string }).field}`) }))).join(', ') : '';
      return t(`clinical.errors.${err.code}`, { missing, sections: Array.isArray(err.sections) ? (err.sections as string[]).join(', ') : '' });
    }
    return err.message ?? t('errors.generic');
  };
}
