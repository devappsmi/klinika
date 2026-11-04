/** Shapes of the consent routes (FR-PAT-008). */
export const CONSENT_KINDS = ['treatment', 'data_processing', 'communication'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];
export const CONSENT_CHANNELS = ['sms', 'email', 'phone', 'whatsapp', 'post'] as const;
export const CONSENT_METHODS = ['signed_paper', 'electronic', 'verbal'] as const;
export type ConsentStatus = 'none' | 'granted' | 'refused' | 'withdrawn';

export interface ConsentDecision {
  id: string;
  kind: ConsentKind;
  decision: 'granted' | 'refused' | 'withdrawn';
  formId: string;
  formVersion: number;
  formTitle: string;
  channels: string[];
  method: (typeof CONSENT_METHODS)[number];
  signedBy: 'patient' | 'representative';
  representativeName: string | null;
  representativeRelationship: string | null;
  note: string | null;
  recordedAt: string;
  recordedByName: string | null;
}
export interface ConsentState {
  kind: ConsentKind;
  status: ConsentStatus;
  outdated: boolean;
  attention: boolean;
  required: boolean;
  currentForm: { id: string; version: number; title: string } | null;
  last: ConsentDecision | null;
}
export interface ConsentFormSummary {
  id: string;
  version: number;
  title: string;
  createdAt: string;
  createdByName: string | null;
}
export interface ConsentFormFull extends ConsentFormSummary {
  kind: ConsentKind;
  body: string;
  current: boolean;
}
export interface ConsentForms {
  required: ConsentKind[];
  kinds: { kind: ConsentKind; required: boolean; current: ConsentFormSummary | null; versions: ConsentFormSummary[] }[];
}

export const CONSENT_STATUS_COLOR: Record<ConsentStatus, string> = { none: 'secondary', granted: 'success', refused: 'warning', withdrawn: 'warning' };
