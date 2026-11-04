import type { ApiError } from '~/composables/useApi';

/**
 * Cashier MVP slice — shared types and helpers. Shapes mirror apps/api/src/billing.
 * Money travels as integer MINOR units with the invoice's currency and decimals (BR-014);
 * the screen converts at the edges only.
 */

export interface PaymentMethod { key: string; label: string; requiresReference: boolean; countedInDrawer: boolean; active: boolean }
export interface TaxRate { key: string; label: string; ratePercent: number; inclusive: boolean; active?: boolean }
export interface BillingOptions { currency: string; currencyDecimals: number; methods: PaymentMethod[]; taxes: TaxRate[]; prescriptionCharges: 'prescribed' | 'dispensed' | 'none'; cashiers: { id: string; displayName: string }[] }

export const SERVICE_CATEGORIES = ['consultation', 'procedure', 'laboratory', 'imaging', 'supply', 'administrative', 'other'] as const;
export interface BillingService {
  id: string;
  code: string;
  name: string;
  category: (typeof SERVICE_CATEGORIES)[number];
  unit: string | null;
  taxKey: string | null;
  procedureSystem: string | null;
  procedureCode: string | null;
  addToEveryEncounter: boolean;
  active: boolean;
  priceMinor: number | null;
  priceCurrency: string | null;
  nextPrice: { priceMinor: number; effectiveFrom: string } | null;
  /** The price list the prices are from; on a payer's list, the self-pay price it falls back to. */
  priceList?: string;
  selfPayMinor?: number | null;
}

export type InvoiceStatus = 'draft' | 'finalized' | 'void';
export interface InvoiceLine {
  id: string;
  source: 'encounter_default' | 'procedure' | 'prescription' | 'dispense' | 'manual';
  itemKind: 'service' | 'medication' | 'other';
  serviceId: string | null;
  medicationId: string | null;
  code: string | null;
  description: string;
  quantity: number;
  unitPriceMinor: number | null;
  priceSource: 'tariff' | 'exception' | 'none';
  priceExceptionReason: string | null;
  taxKey: string | null;
  taxRateBp: number;
  taxInclusive: boolean;
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
  /** BR-023: billed to the patient or to the visit's guarantor. */
  payer: Party;
  payerOverrideReason: string | null;
  payerOverrideBy: string | null;
  priceList: string;
}
export type Party = 'patient' | 'payer';
export interface PaymentRow {
  id: string;
  kind: 'payment' | 'refund';
  party: Party;
  amountMinor: number;
  method: string;
  reference: string | null;
  refundOf: string | null;
  reason: string | null;
  receiptNumber: string;
  receivedAt: string;
  receivedByName: string;
  receivedBy: string;
  authorizedBy: string | null;
  refundedMinor: number;
}
export interface InvoiceView {
  invoice: {
    id: string;
    number: string | null;
    status: InvoiceStatus;
    patientId: string;
    encounterId: string | null;
    currency: string;
    currencyDecimals: number;
    serviceDate: string;
    priceAsOf: string;
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
    finalizedAt: string | null;
    voidAt: string | null;
    voidReason: string | null;
    rowVersion: number;
    payerId: string | null;
    patientPayerId: string | null;
  };
  patient: { id: string; mrn: string; displayName: string; sex: string; dateOfBirth: string | null; phone: string | null } | null;
  lines: InvoiceLine[];
  payments: PaymentRow[];
  paidMinor: number;
  /** Both parties together: what is still owed. */
  balanceMinor: number;
  patientPortionMinor: number;
  payerPortionMinor: number;
  patientPaidMinor: number;
  payerPaidMinor: number;
  writtenOffMinor: number;
  patientBalanceMinor: number;
  payerBalanceMinor: number;
  guarantor: Coverage | null;
  enrolments: Coverage[];
  claim: ClaimSummary | null;
  taxSummary: { taxKey: string | null; rateBp: number; inclusive: boolean; baseMinor: number; taxMinor: number; label: string | null }[];
  problems: { lineId: string | null; code: string }[];
  /** Medications are charged as dispensed and the pharmacy still has lines of this visit to dispense. */
  pendingDispense: number;
}

// ---- payers, guarantors, claims (FR-BIL-013…017, FR-PAT-013) ----------------------------------

export const PAYER_KINDS = ['insurer', 'tpa', 'corporate', 'other'] as const;
export type PayerKind = (typeof PAYER_KINDS)[number];
export const COVERAGE_CATEGORIES = [...SERVICE_CATEGORIES, 'medication'] as const;
export type CoverageCategory = (typeof COVERAGE_CATEGORIES)[number];
export type CoverageProblem = 'ENROLMENT_INACTIVE' | 'ENROLMENT_NOT_STARTED' | 'ENROLMENT_EXPIRED' | 'PAYER_INACTIVE' | 'NO_CONTRACT';
/** A patient's enrolment with a payer, judged on a date. */
export interface Coverage {
  patientPayerId: string;
  patientId: string;
  payerId: string;
  payerCode: string;
  payerName: string;
  payerKind: PayerKind;
  priceList: string;
  memberId: string;
  plan: string | null;
  enrolmentFrom: string;
  enrolmentTo: string | null;
  contractId: string | null;
  contractNumber: string | null;
  contractTo: string | null;
  covered: CoverageCategory[];
  valid: boolean;
  problem: CoverageProblem | null;
  active?: boolean;
  note?: string | null;
}
export interface PayerContract { id: string; contractNumber: string | null; validFrom: string; validTo: string | null; covered: CoverageCategory[]; note: string | null }
export interface Payer {
  id: string;
  code: string;
  name: string;
  kind: PayerKind;
  priceList: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  note: string | null;
  active: boolean;
  currentContract: PayerContract | null;
  enrolled: number;
}
export type ClaimStatus = 'open' | 'submitted' | 'partially_paid' | 'paid' | 'written_off' | 'void';
export const CLAIM_STATUS_COLOR: Record<ClaimStatus, string> = { open: 'warning', submitted: 'info', partially_paid: 'primary', paid: 'success', written_off: 'secondary', void: 'secondary' };
export interface ClaimSummary {
  id: string;
  amountMinor: number;
  memberId: string;
  plan: string | null;
  submittedOn: string | null;
  submissionRef: string | null;
  writtenOffMinor: number;
  writeOffReason: string | null;
  paidMinor: number;
  outstandingMinor: number;
  status: ClaimStatus;
}
export interface ClaimRow {
  id: string;
  invoice: { id: string; number: string | null; status: InvoiceStatus; serviceDate: string; finalizedOn: string | null; currency: string; currencyDecimals: number };
  payer: { id: string; code: string; name: string };
  patient: { id: string; mrn: string; displayName: string };
  memberId: string;
  amountMinor: number;
  paidMinor: number;
  writtenOffMinor: number;
  outstandingMinor: number;
  submittedOn: string | null;
  submissionRef: string | null;
  ageDays: number;
  status: ClaimStatus;
}
export type AgingKey = 'd0_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export interface Receivables {
  today: string;
  currency: string;
  currencyDecimals: number;
  buckets: AgingKey[];
  payers: { payer: { id: string; code: string; name: string }; claims: number; outstandingMinor: number; submittedMinor: number; aging: Record<AgingKey, number>; oldestDays: number }[];
  payerTotalMinor: number;
  patients: { invoiceId: string; number: string | null; finalizedOn: string; patient: { id: string; mrn: string; displayName: string }; payerName: string | null; balanceMinor: number; ageDays: number }[];
  patientsShown: number;
  patientAging: Record<AgingKey, number>;
  patientTotalMinor: number;
}
/** "self_pay" → the screen's word for it; a payer's list keeps its key. */
export function usePriceListLabel() {
  const { t } = useI18n();
  return (key: string) => (key === 'self_pay' ? t('billing.payer.selfPayList') : key);
}

export const INVOICE_STATUS_COLOR: Record<InvoiceStatus, string> = { draft: 'clinical-draft', finalized: 'primary', void: 'secondary' };

/** Formats minor units with the clinic locale and the document's own currency. */
export function useMoney() {
  const { bundle } = useLocalization();
  const format = (minor: number | null | undefined, currency: string, decimals: number) => {
    if (minor === null || minor === undefined) return '—';
    try {
      return new Intl.NumberFormat(bundle.value.locale, { style: 'currency', currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(minor / 10 ** decimals);
    } catch {
      return `${(minor / 10 ** decimals).toFixed(decimals)} ${currency}`;
    }
  };
  return { format };
}

/**
 * "150.000" / "150,000.50" / "150000" → minor units. Accepts the locale's group and decimal
 * separators; refuses more decimals than the currency has. Returns null when not a number.
 */
export function parseMoney(input: string, decimals: number, locale: string): number | null {
  const s = (input ?? '').trim();
  if (!s) return null;
  const parts = new Intl.NumberFormat(locale).formatToParts(12345.6);
  const group = parts.find((p) => p.type === 'group')?.value ?? ',';
  const dec = parts.find((p) => p.type === 'decimal')?.value ?? '.';
  let clean = s.replace(/\s/g, '').split(group).join('');
  if (dec !== '.') clean = clean.replace(dec, '.');
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const [whole, frac = ''] = clean.split('.');
  if (frac.length > decimals) return null;
  const minor = Number(whole) * 10 ** decimals + Number((frac + '0'.repeat(decimals)).slice(0, decimals) || 0);
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Minor units → an editable string in the locale's format (no currency symbol). */
export function minorToInput(minor: number | null | undefined, decimals: number, locale: string): string {
  if (minor === null || minor === undefined) return '';
  return new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false }).format(minor / 10 ** decimals);
}

/** A fresh idempotency key per payment dialog: a retried click is the same payment (UAT-012). */
/** "PPN 11%" stays as it is; "VAT" at 1100 bp becomes "VAT 11%". */
export function taxLineLabel(label: string | null, key: string | null, rateBp: number): string {
  const pct = `${(rateBp / 100).toLocaleString()}%`;
  const name = label ?? key ?? '';
  return name.includes(pct) || name.includes(String(rateBp / 100)) ? name : `${name} ${pct}`.trim();
}

export function newIdempotencyKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

/** Billing API error → a sentence; falls back to the clinical messages, then the API's own. */
export function useBillingErrors() {
  const { t, te } = useI18n();
  const clinical = useClinicalErrors();
  return (e: unknown): string => {
    const err = (e ?? {}) as ApiError & Record<string, unknown>;
    if (err.code && te(`billing.errors.${err.code}`)) return t(`billing.errors.${err.code}`, { missing: Array.isArray(err.missing) ? (err.missing as string[]).join(', ') : '' });
    return clinical(e);
  };
}
