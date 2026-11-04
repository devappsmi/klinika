import { downloadFile } from './useDownload';

/** Shapes of /v1/reports (FR-ADM-015) and /v1/dashboard (FR-ADM-008). */
export type ColumnType = 'text' | 'code' | 'int' | 'money' | 'qty' | 'date' | 'percent';
export type Cell = string | number | null;
export interface ReportTable {
  key: string;
  columns: { key: string; type: ColumnType }[];
  rows: Record<string, Cell>[];
  totals?: Record<string, number>;
}
export interface SummaryItem {
  key: string;
  type: 'int' | 'money' | 'percent';
  value: number;
}
export interface Report {
  key: ReportKey;
  from: string;
  to: string;
  timezone: string;
  currency: string;
  currencyDecimals: number;
  scope: 'all' | 'own';
  siteIds: string[] | null;
  generatedAt: string;
  asOfNow: boolean;
  summary: SummaryItem[];
  tables: ReportTable[];
}
export type ReportKey = 'visits' | 'revenue' | 'tax' | 'receivables' | 'diagnoses' | 'stock' | 'payments';
/** The order reports are offered in: money first for those who see it, then the clinic, then stock. */
export const REPORT_ORDER: ReportKey[] = ['revenue', 'payments', 'receivables', 'tax', 'visits', 'diagnoses', 'stock'];
export const REPORT_ICONS: Record<ReportKey, string> = {
  revenue: 'mdi-chart-line',
  payments: 'mdi-cash-multiple',
  receivables: 'mdi-account-cash-outline',
  tax: 'mdi-percent-outline',
  visits: 'mdi-stethoscope',
  diagnoses: 'mdi-format-list-numbered',
  stock: 'mdi-package-variant-closed',
};
export type ReportQuery = { from?: string; to?: string; siteId?: string };

/** Columns that hold numbers: right-aligned, tabular figures. */
export const NUMERIC_COLUMNS = new Set<ColumnType>(['int', 'money', 'qty', 'percent']);

export interface Dashboard {
  today: string;
  timezone: string;
  siteId: string;
  currency: string;
  currencyDecimals: number;
  front?: Record<'appointments' | 'appointmentsExpected' | 'appointmentsArrived' | 'noShows' | 'queueWaiting' | 'queueInConsultation' | 'queueCompleted' | 'patientsRegistered', number>;
  clinical?: Record<'visitsToday' | 'signedToday' | 'openCharts' | 'queueWaiting' | 'appointmentsToday', number>;
  pharmacy?: Record<'prescriptionsOpen' | 'dispensedToday' | 'lowStock' | 'nearExpiry' | 'expired', number>;
  /** collectedTodayMinor (the site's takings) only for the manager and the administrator. */
  cashier?: Record<'toBill' | 'drafts' | 'openBalances' | 'openBalancesMinor' | 'myCollectedTodayMinor', number> & { collectedTodayMinor?: number };
  finance?: {
    today: Record<'visits' | 'newPatients' | 'invoicedMinor' | 'collectedMinor', number>;
    month: Record<'visits' | 'newPatients' | 'invoicedMinor' | 'collectedMinor', number> & { from: string };
    receivables: { patientMinor: number; payerMinor: number };
    trend: { day: string; visits: number; invoicedMinor: number; collectedMinor: number }[];
  };
}

/** Calendar arithmetic on YYYY-MM-DD strings (no time zone involved). */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const monthStart = (day: string) => `${day.slice(0, 8)}01`;
export const PERIOD_PRESETS = ['today', 'yesterday', 'last7', 'thisMonth', 'lastMonth', 'last30', 'custom'] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];
export function presetRange(p: Exclude<PeriodPreset, 'custom'>, today: string): { from: string; to: string } {
  switch (p) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'last7':
      return { from: addDays(today, -6), to: today };
    case 'last30':
      return { from: addDays(today, -29), to: today };
    case 'thisMonth':
      return { from: monthStart(today), to: today };
    case 'lastMonth': {
      const end = addDays(monthStart(today), -1);
      return { from: monthStart(end), to: end };
    }
  }
}

/** Cell and figure formatting for one report: money in its currency, counts and quantities in the locale. */
export function useReportFormat(report: Ref<Pick<Report, 'currency' | 'currencyDecimals'> | null | undefined>) {
  const { t, te } = useI18n();
  const { fmt, bundle } = useLocalization();
  const { format } = useMoney();
  const qty = computed(() => new Intl.NumberFormat(bundle.value.locale, { maximumFractionDigits: 3 }));
  const pct = computed(() => new Intl.NumberFormat(bundle.value.locale, { maximumFractionDigits: 2 }));
  const compact = computed(() => new Intl.NumberFormat(bundle.value.locale, { notation: 'compact', maximumFractionDigits: 1 }));
  const money = (minor: number) => (report.value ? format(minor, report.value.currency, report.value.currencyDecimals) : '');
  const code = (v: string) => (te(`reports.codes.${v}`) ? t(`reports.codes.${v}`) : v);
  // A calendar day is a date, not an instant: formatted as written, in no time zone.
  const dayFmt = computed(() => new Intl.DateTimeFormat(bundle.value.locale, { dateStyle: bundle.value.dateStyle, timeZone: 'UTC' }));
  const day = (d: string) => dayFmt.value.format(new Date(`${d}T00:00:00Z`));
  function cell(v: Cell | undefined, type: ColumnType): string {
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'number') {
      if (type === 'money') return money(v);
      if (type === 'percent') return `${pct.value.format(v)}%`;
      if (type === 'qty') return qty.value.format(v);
      return fmt.value.number(v);
    }
    if (type === 'code') return code(v);
    if (type === 'date') return day(v);
    return v;
  }
  /** Axis ticks: compact, money in major units. */
  const axisMoney = (minor: number) => compact.value.format(report.value ? minor / 10 ** report.value.currencyDecimals : minor);
  const axisCount = (n: number) => compact.value.format(n);
  const figure = (s: SummaryItem) => (s.type === 'money' ? money(s.value) : s.type === 'percent' ? `${pct.value.format(s.value)}%` : fmt.value.number(s.value));
  const column = (k: string) => (te(`reports.columns.${k}`) ? t(`reports.columns.${k}`) : k);
  return { cell, money, code, day, figure, column, axisMoney, axisCount, number: (n: number) => fmt.value.number(n) };
}

/** Saves a report export (CSV or XLSX) the way the browser saves a download. */
export async function downloadReport(key: ReportKey, query: ReportQuery, format: 'csv' | 'xlsx', table?: string): Promise<void> {
  await downloadFile(`/v1/reports/${key}/export`, { ...query, format, ...(table ? { table } : {}) }, `report-${key}.${format}`, { errorCode: 'EXPORT_FAILED' });
}
