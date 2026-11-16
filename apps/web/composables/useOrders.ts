/**
 * Orders and results of laboratory and radiology tests (FR-ORD-001…008): the shapes the API sends, the colour of each
 * status and flag, and how a measured value is written. A lab value is shown with every decimal it was recorded with.
 */
export type OrderStatus = 'ordered' | 'in_progress' | 'resulted' | 'cancelled';
export type OrderCategory = 'laboratory' | 'radiology';
export type ResultFlag = 'low' | 'high' | 'abnormal' | 'normal';
export const ORDER_STATUSES: OrderStatus[] = ['ordered', 'in_progress', 'resulted', 'cancelled'];
export const ORDER_CATEGORIES: OrderCategory[] = ['laboratory', 'radiology'];

export const ORDER_STATUS_COLOR: Record<OrderStatus, string> = {
  ordered: 'secondary',
  in_progress: 'primary',
  resulted: 'clinical-signed',
  cancelled: 'error',
};
export const FLAG_COLOR: Record<ResultFlag, string> = { low: 'info', high: 'error', abnormal: 'error', normal: 'success' };
export const CATEGORY_ICON: Record<OrderCategory, string> = { laboratory: 'mdi-flask-outline', radiology: 'mdi-radioactive-circle-outline' };

export interface OrderSummary {
  id: string;
  number: string;
  status: OrderStatus;
  category: OrderCategory;
  testCode: string;
  testName: string;
  destination: 'internal' | 'partner';
  partnerLabName: string | null;
  encounterId: string;
  patientId: string;
  orderedAt: string;
  resultedAt: string | null;
  acknowledgedAt: string | null;
  unread: boolean;
  lineCount: number;
  flaggedCount: number;
  reportCount: number;
}
export interface OrderRow extends OrderSummary {
  mrn: string;
  patientName: string;
  orderedByName: string;
}
export interface OrderWorklist {
  total: number;
  unreadTotal: number;
  page: number;
  pageSize: number;
  rows: OrderRow[];
}

export interface TestAnalyte {
  id: string;
  name: string;
  loincCode: string | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  refText: string | null;
  sort?: number;
  active?: boolean;
}
export interface DiagnosticTest {
  id: string;
  code: string;
  name: string;
  category: OrderCategory;
  loincCode: string | null;
  active: boolean;
  analytes: TestAnalyte[];
}
export interface PartnerLab {
  id: string;
  name: string;
  contact: string | null;
  active: boolean;
}

export interface OrderDetail {
  order: OrderSummary & {
    testLoinc: string | null;
    note: string | null;
    cancelReason: string | null;
    inProgressAt: string | null;
    cancelledAt: string | null;
    orderedByName: string | null;
    inProgressByName: string | null;
    resultedByName: string | null;
    cancelledByName: string | null;
    acknowledgedByName: string | null;
  };
  patient: { id: string; mrn: string; displayName: string; sex: string | null; dateOfBirth: string | null } | null;
  results: { id: string; analyteId: string | null; name: string; loincCode: string | null; valueNumeric: number | null; valueText: string | null; unit: string | null; refLow: number | null; refHigh: number | null; refText: string | null; flag: ResultFlag | null }[];
  reports: { id: string; fileName: string; sizeBytes: number; sha256: string; uploadedAt: string; uploadedByName: string | null }[];
  analytes: TestAnalyte[];
}

/** The reference range as printed beside a result: "12 – 16 g/dL", "< 5", "negative". */
export function rangeText(r: { refLow: number | null; refHigh: number | null; refText: string | null; unit?: string | null }, num: (n: number) => string): string {
  const unit = r.unit ? ` ${r.unit}` : '';
  if (r.refLow !== null && r.refHigh !== null) return `${num(r.refLow)} – ${num(r.refHigh)}${unit}`;
  if (r.refLow !== null) return `≥ ${num(r.refLow)}${unit}`;
  if (r.refHigh !== null) return `≤ ${num(r.refHigh)}${unit}`;
  return r.refText ?? '';
}

/** A measured value with every decimal it has (up to six), in the clinic's number style. */
export function useResultNumber() {
  const { bundle } = useLocalization();
  return computed(() => {
    const f = new Intl.NumberFormat(bundle.value.locale, { maximumFractionDigits: 6 });
    return (n: number) => f.format(n);
  });
}

export function fileSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The biggest report the API accepts (the database holds the same limit). */
export const MAX_REPORT_BYTES = 5 * 1024 * 1024;
