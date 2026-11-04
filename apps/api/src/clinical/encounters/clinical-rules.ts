import { BadRequestException } from '@nestjs/common';
import type { EncounterNote, VitalKind } from '../../db/schema.js';

/**
 * Vital signs are stored in ONE canonical unit per kind (UCUM codes) so the series can be
 * queried and charted regardless of what each user typed (BRD v1.3 §5.5, FR-CLN-002).
 * Input may use the clinic's unit system; it is converted on the way in. Values outside a
 * physiologically plausible range are refused — that catches a weight typed in pounds as
 * kilograms, or a temperature in °F entered as °C.
 */
interface VitalRule {
  canonical: string;
  min: number;
  max: number;
  convert: Record<string, (v: number) => number>;
}
const id = (v: number) => v;
export const VITAL_RULES: Record<VitalKind, VitalRule> = {
  bp_systolic: { canonical: 'mm[Hg]', min: 40, max: 300, convert: { 'mm[Hg]': id } },
  bp_diastolic: { canonical: 'mm[Hg]', min: 20, max: 200, convert: { 'mm[Hg]': id } },
  heart_rate: { canonical: '/min', min: 20, max: 300, convert: { '/min': id } },
  respiratory_rate: { canonical: '/min', min: 4, max: 80, convert: { '/min': id } },
  temperature: { canonical: 'Cel', min: 25, max: 45, convert: { Cel: id, '[degF]': (f) => ((f - 32) * 5) / 9 } },
  spo2: { canonical: '%', min: 30, max: 100, convert: { '%': id } },
  weight: { canonical: 'kg', min: 0.2, max: 500, convert: { kg: id, g: (g) => g / 1000, '[lb_av]': (lb) => lb * 0.45359237 } },
  height: { canonical: 'cm', min: 20, max: 260, convert: { cm: id, m: (m) => m * 100, '[in_i]': (i) => i * 2.54 } },
  pain_score: { canonical: '{score}', min: 0, max: 10, convert: { '{score}': id } },
  blood_glucose: { canonical: 'mmol/L', min: 0.5, max: 60, convert: { 'mmol/L': id, 'mg/dL': (mg) => mg / 18.0182 } },
};

export interface VitalInput {
  kind: VitalKind;
  value: number;
  unit?: string;
}

export function normalizeVitals(readings: VitalInput[]): { kind: VitalKind; value: number; unit: string }[] {
  const problems: { kind: string; code: string }[] = [];
  const seen = new Set<string>();
  const out = readings.map((r) => {
    const rule = VITAL_RULES[r.kind];
    const unit = r.unit ?? rule.canonical;
    const conv = rule.convert[unit];
    if (seen.has(r.kind)) problems.push({ kind: r.kind, code: 'VITAL_DUPLICATED' });
    seen.add(r.kind);
    if (!conv) {
      problems.push({ kind: r.kind, code: 'VITAL_UNIT' });
      return { kind: r.kind, value: r.value, unit: rule.canonical };
    }
    const value = Math.round(conv(r.value) * 1000) / 1000;
    if (!Number.isFinite(value) || value < rule.min || value > rule.max) problems.push({ kind: r.kind, code: 'VITAL_OUT_OF_RANGE' });
    return { kind: r.kind, value, unit: rule.canonical };
  });
  // A blood pressure is a pair, and the top number is the higher one.
  const sys = out.find((v) => v.kind === 'bp_systolic');
  const dia = out.find((v) => v.kind === 'bp_diastolic');
  if (!!sys !== !!dia) problems.push({ kind: 'blood_pressure', code: 'VITAL_BP_PAIR' });
  if (sys && dia && dia.value >= sys.value) problems.push({ kind: 'blood_pressure', code: 'VITAL_BP_ORDER' });
  if (problems.length) throw new BadRequestException({ code: 'VITALS_INVALID', message: 'Some vital signs are not plausible', problems });
  return out;
}

/** Sections a nurse may write ("authorized sections", RBAC §3.1); everything else is the practitioner's. */
export const NURSE_NOTE_SECTIONS: (keyof EncounterNote)[] = ['subjective'];
/** Encounter fields outside the note a nurse records at triage. Everything else needs clinical.write. */
export const NURSE_FIELDS: string[] = ['chiefComplaint', 'reasonForVisit'];

const filled = (s: unknown) => typeof s === 'string' && s.trim().length > 0;

/**
 * Required content before sign-off (FR-CLN-016, configured in regulatory.required_encounter_fields).
 *   identity            the patient is identified, or explicitly registered as unidentified
 *   chief_complaint     chief complaint recorded
 *   findings            objective findings written, or at least one vital sign recorded
 *   diagnosis           at least one diagnosis, one of them primary
 *   plan                plan written
 *   practitioner_signoff the signer may finalize (checked by the caller)
 * Plus two rules that are not configurable: no unsigned prescription is left behind, and
 * a draft started by a nurse must be taken over by the practitioner first.
 */
export function missingContent(
  required: string[],
  e: { chiefComplaint: string | null; note: EncounterNote },
  facts: { patientNamed: boolean; patientFlaggedIncomplete: boolean; vitalCount: number; diagnoses: { rank: string }[]; draftPrescriptions: number },
): string[] {
  const missing: string[] = [];
  for (const f of required) {
    if (f === 'identity' && !facts.patientNamed && !facts.patientFlaggedIncomplete) missing.push('identity');
    if (f === 'chief_complaint' && !filled(e.chiefComplaint)) missing.push('chief_complaint');
    if (f === 'findings' && !filled(e.note.objective) && facts.vitalCount === 0) missing.push('findings');
    if (f === 'diagnosis') {
      if (facts.diagnoses.length === 0) missing.push('diagnosis');
      else if (!facts.diagnoses.some((d) => d.rank === 'primary')) missing.push('primary_diagnosis');
    }
    if (f === 'plan' && !filled(e.note.plan)) missing.push('plan');
  }
  if (facts.draftPrescriptions > 0) missing.push('unsigned_prescriptions');
  return missing;
}
