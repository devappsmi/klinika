import type { ApiError } from '~/composables/useApi';

/**
 * Pharmacy MVP slice — shapes returned by apps/api/src/pharmacy. Quantities arrive as JSON
 * numbers with at most three decimals; the screen sends them back as typed (the API parses them
 * exactly, never as floating point).
 */
export type DispenseStatus = 'draft' | 'finalized' | 'partially_dispensed' | 'dispensed' | 'closed' | 'cancelled';
export const DISPENSE_STATUS_COLOR: Record<DispenseStatus, string> = {
  draft: 'grey',
  finalized: 'info',
  partially_dispensed: 'warning',
  dispensed: 'success',
  closed: 'secondary',
  cancelled: 'grey',
};

/** A catalog item as the pickers return it. */
export interface PickedMedication { id: string; name: string; genericName: string | null; strength: string | null; form: string | null; dispenseUnit: string | null; itemType?: 'drug' | 'consumable'; active: boolean }

/** What the pharmacy screens know about the site. */
export interface PharmacySettings { siteId: string; today: string; timezone: string; nearExpiryDays: number; currency: string; currencyDecimals: number; chargesMode: 'prescribed' | 'dispensed' | 'none' }

export interface PatientRef { id: string; mrn: string; displayName: string }

export interface WorklistOpen {
  siteId: string;
  today: string;
  view: 'open';
  prescriptions: { id: string; number: string; finalizedAt: string; encounterId: string; patient: PatientRef; prescriberName: string; itemCount: number; dispenseStatus: DispenseStatus }[];
}
export interface WorklistDone {
  siteId: string;
  today: string;
  view: 'done';
  date: string;
  dispenses: { id: string; number: string; at: string; closesRemainder: boolean; closeReason: string | null; prescriptionId: string; prescriptionNumber: string; patient: PatientRef; dispensedByName: string; lineCount: number }[];
}

export interface Batch { id: string; batchNo: string; expiryDate: string; onHand: number; expired: boolean; nearExpiry: boolean; daysToExpiry: number }

/** How to take a prescribed item (structured; worded on the screen in the user's language). */
export interface RxHow { dose: number | null; doseUnit: string | null; frequency: string | null; route: string | null; duration: number | null; durationUnit: 'day' | 'week' | 'month' | null; asNeeded: boolean; instructions: string | null }

export interface DispenseItem {
  id: string;
  medicationId: string | null;
  medicationName: string;
  form: string | null;
  strength: string | null;
  quantityUnit: string | null;
  how: RxHow;
  prescribed: number | null;
  dispensed: number;
  remaining: number;
  open: boolean;
  medication: { id: string; name: string; genericName: string | null; strength: string | null; form: string | null; dispenseUnit: string | null; active: boolean } | null;
  batches: Batch[];
  plan: { batchId: string; quantity: number }[];
  shortfall: number;
}
export interface DispenseRecord {
  id: string;
  number: string;
  at: string;
  dispensedByName: string;
  closesRemainder: boolean;
  closeReason: string | null;
  note: string | null;
  allergyOverrideReason: string | null;
  lines: { id: string; prescriptionItemId: string; medicationId: string; name: string; strength: string | null; batchId: string; batchNo: string; expiryDate: string; quantity: number; substitution: boolean; substitutionReason: string | null; approvedByName: string | null }[];
}
export interface DispenseReview {
  today: string;
  nearExpiryDays: number;
  chargesMode: 'prescribed' | 'dispensed' | 'none';
  prescription: {
    id: string;
    number: string;
    status: 'draft' | 'finalized' | 'cancelled';
    siteId: string;
    encounterId: string;
    prescriberUserId: string;
    prescriberName: string;
    finalizedAt: string | null;
    note: string | null;
    allergyReview: { overrideReason: string | null; matches: { substance: string; item: string }[] } | null;
    cancelledAt: string | null;
    cancelReason: string | null;
    dispenseStatus: DispenseStatus;
    closeReason: string | null;
    dispensable: boolean;
  };
  patient: { id: string; mrn: string; displayName: string; sex: string; dateOfBirth: string | null; allergyStatus: string } | null;
  allergies: { id: string; category: string; substance: string; severity: string | null; reaction: string | null }[];
  items: DispenseItem[];
  dispenses: DispenseRecord[];
  approvers: { id: string; name: string }[];
}
export interface DispenseResult {
  id: string;
  number: string;
  prescriptionId: string;
  dispenseStatus: DispenseStatus;
  closesRemainder: boolean;
  lines: { id: string; prescriptionItemId: string; batchId: string; medicationId: string; quantity: number; substitution: boolean }[];
  invoice: { id: string; status: string; number: string | null; followUp: boolean } | null;
}

export interface StockRow {
  medicationId: string;
  name: string;
  genericName: string | null;
  strength: string | null;
  form: string | null;
  dispenseUnit: string | null;
  itemType: 'drug' | 'consumable';
  active: boolean;
  minStock: number | null;
  onHand: number;
  usable: number;
  expired: number;
  nearestExpiry: string | null;
  batches: number;
  low: boolean;
  nearExpiry: boolean;
}
export interface StockOverview { siteId: string; today: string; nearExpiryDays: number; items: StockRow[] }
export interface AlertBatch { batchId: string; medicationId: string; name: string; strength: string | null; batchNo: string; expiryDate: string; onHand: number; daysToExpiry: number }
export interface Alerts {
  siteId: string;
  today: string;
  nearExpiryDays: number;
  low: { medicationId: string; name: string; strength: string | null; dispenseUnit: string | null; minStock: number; usable: number }[];
  nearExpiry: AlertBatch[];
  expired: AlertBatch[];
}
export type MovementKind = 'receipt' | 'dispense' | 'adjustment' | 'opname';
export interface StockCard {
  siteId: string;
  today: string;
  timezone: string;
  nearExpiryDays: number;
  medication: { id: string; name: string; genericName: string | null; strength: string | null; form: string | null; dispenseUnit: string | null; itemType: 'drug' | 'consumable'; minStock: number | null; active: boolean };
  onHand: number;
  batches: Batch[];
  movements: {
    seq: number;
    at: string;
    kind: MovementKind;
    quantity: number;
    batchId: string;
    batchNo: string;
    expiryDate: string;
    batchBalance: number;
    itemBalance: number;
    actorName: string | null;
    reference: { type: 'receipt' | 'dispense' | 'adjustment'; id: string | null; number: string | null; detail: string | null; prescriptionId?: string | null };
  }[];
}
export interface ReceiptRow { id: string; number: string; supplierName: string; supplierRef: string | null; receivedOn: string; currency: string; currencyDecimals: number; createdAt: string; createdByName: string; lineCount?: number; totalCostMinor: number; note?: string | null }
export interface ReceiptView extends ReceiptRow {
  lines: { id: string; medicationId: string; name: string; strength: string | null; dispenseUnit: string | null; batchId: string; batchNo: string; expiryDate: string; quantity: number; totalCostMinor: number }[];
}
export interface AdjustmentRow { id: string; number: string; kind: 'adjustment' | 'opname'; reason: string; createdAt: string; createdByName: string; lineCount?: number }
export interface AdjustmentView extends AdjustmentRow {
  lines: { id: string; batchId: string; batchNo: string; expiryDate: string; medicationId: string; name: string; strength: string | null; dispenseUnit: string | null; systemQuantity: number; countedQuantity: number | null; quantity: number }[];
}

export const MOVEMENT_ICON: Record<MovementKind, string> = {
  receipt: 'mdi-truck-delivery-outline',
  dispense: 'mdi-pill',
  adjustment: 'mdi-tune-variant',
  opname: 'mdi-clipboard-check-outline',
};

/**
 * A fresh id per submission: a retried or double-clicked request posts once. The API wants a UUID.
 * `crypto.randomUUID` exists only in a secure context (HTTPS or localhost); the development
 * server is plain HTTP by IP, where calling it throws while the page is being built and leaves
 * the screen blank. `getRandomValues` works everywhere, so the id is built from it (UUID v4).
 */
export function newRequestId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** "12,5" / "12.5" → "12.5" (at most 3 decimals, no sign) or null. */
export function parseQuantity(v: string | number | null | undefined, allowZero = false): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  if (!allowZero && Number(s) === 0) return null;
  return s;
}

/** Errors after which the screen's data is stale (someone else moved stock or the prescription). */
export const STALE_CODES = ['STOCK_INSUFFICIENT', 'STOCK_CHANGED', 'DISPENSE_EXCEEDS_PRESCRIBED', 'CONCURRENT_UPDATE', 'PRESCRIPTION_CANCELLED', 'PRESCRIPTION_CLOSED', 'BATCH_EXPIRED', 'REQUEST_ID_REUSED'];

/** Thousandths, for exact sums on the screen. */
export const toMilli = (v: number | string) => Math.round(Number(v) * 1000);

/** "500 mg · 3x daily · oral · 5 days · as needed · After meals", in the user's language. */
export function useRxHow() {
  const { t } = useI18n();
  const { fmt } = useLocalization();
  return (h: RxHow): string =>
    [
      h.dose !== null ? `${fmt.value.number(h.dose)} ${h.doseUnit ?? ''}`.trim() : null,
      h.frequency,
      h.route,
      h.duration !== null ? `${fmt.value.number(h.duration)} ${t(`clinical.rx.durationUnit.${h.durationUnit ?? 'day'}`)}` : null,
      h.asNeeded ? t('clinical.rx.asNeeded') : null,
      h.instructions,
    ].filter(Boolean).join(' · ');
}

/** Codes the database raises in a race, without the details the service adds to its own check. */
const RACE_DETAIL: Record<string, string> = { STOCK_INSUFFICIENT: 'batchNo', DISPENSE_EXCEEDS_PRESCRIBED: 'remaining' };

/** Errors of the pharmacy API in the user's language, with the clinical catalogue as fallback. */
export function usePharmacyErrors() {
  const { t, te } = useI18n();
  const clinical = useClinicalErrors();
  return (e: unknown): string => {
    const err = (e ?? {}) as ApiError & Record<string, unknown>;
    const detail = err.code ? RACE_DETAIL[err.code] : undefined;
    if (detail && err[detail] === undefined && te(`pharmacy.errors.race.${err.code}`)) return t(`pharmacy.errors.race.${err.code}`);
    if (err.code && te(`pharmacy.errors.${err.code}`)) {
      return t(`pharmacy.errors.${err.code}`, { batchNo: String(err.batchNo ?? ''), onHand: String(err.onHand ?? ''), remaining: String(err.remaining ?? ''), expiryDate: String(err.expiryDate ?? ''), line: String(err.line ?? '') });
    }
    return clinical(e);
  };
}
