import { csvCell } from '../common/csv.js';
import { t } from '../i18n/messages.js';
import type { Cell, ColumnType, Report, ReportTable } from './report-common.js';
import { buildXlsx, type XlsxCell, type XlsxFormat, type XlsxSheet } from './xlsx.js';

/**
 * FR-ADM-009: a report as CSV or XLSX — the same tables the screen shows, labelled from the
 * server's message catalog. Money is written in major units (150000.00), quantities as numbers;
 * a code (a category, a party) is written as its label. PDF is the report's print view.
 */
export const EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const L = (key: string, locale: string) => t(key, {}, locale);
export const reportTitle = (r: Report, locale = 'en') => L(`report.${r.key}.title`, locale);
export const tableTitle = (r: Report, table: string, locale = 'en') => L(`report.${r.key}.${table}`, locale);
export const columnLabel = (col: string, locale = 'en') => L(`report.col.${col}`, locale);
export const summaryLabel = (key: string, locale = 'en') => L(`report.sum.${key}`, locale);
export const codeLabel = (value: string, locale = 'en') => L(`report.code.${value}`, locale);

const major = (minor: number, decimals: number) => minor / 10 ** decimals;
const fixed = (minor: number, decimals: number) => {
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const p = 10 ** decimals;
  const s = decimals > 0 ? `${Math.trunc(abs / p)}.${String(abs % p).padStart(decimals, '0')}` : String(abs);
  return neg ? `-${s}` : s;
};

/** A CSV cell. Numbers are written bare (the formula guard would turn -5 into '-5). */
function csvValue(v: Cell | undefined, type: ColumnType, decimals: number, locale: string): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') return type === 'money' ? fixed(v, decimals) : String(v);
  return csvCell(type === 'code' ? codeLabel(v, locale) : v);
}

function heading(r: Report, locale: string): string[][] {
  const scope = codeLabel(r.scope === 'own' ? 'scope_own' : 'scope_all', locale);
  return [
    [reportTitle(r, locale)],
    r.asOfNow ? [L('report.meta.asOf', locale), r.to] : [L('report.meta.period', locale), r.from, r.to],
    [L('report.meta.timezone', locale), r.timezone],
    [L('report.meta.currency', locale), r.currency],
    [L('report.meta.scope', locale), scope],
    [L('report.meta.generated', locale), r.generatedAt],
  ];
}

function tableCsv(r: Report, tb: ReportTable, locale: string): string[] {
  const lines = [tb.columns.map((c) => csvCell(columnLabel(c.key, locale))).join(',')];
  for (const row of tb.rows) lines.push(tb.columns.map((c) => csvValue(row[c.key], c.type, r.currencyDecimals, locale)).join(','));
  if (tb.totals && tb.rows.length) lines.push(tb.columns.map((c, i) => (i === 0 ? csvCell(L('report.meta.total', locale)) : c.key in tb.totals! ? csvValue(tb.totals![c.key], c.type, r.currencyDecimals, locale) : '')).join(','));
  return lines;
}

/**
 * The whole report — heading, summary, then each table under its title — or, with `table`,
 * that one table alone (a header row and its rows, for loading into another program).
 */
export function reportCsv(r: Report, table?: string, locale = 'en'): string {
  // A byte-order mark so a spreadsheet opens UTF-8 text as UTF-8.
  const BOM = '\uFEFF';
  if (table) {
    const tb = r.tables.find((x) => x.key === table)!;
    return BOM + tableCsv(r, tb, locale).join('\r\n') + '\r\n';
  }
  const out: string[] = heading(r, locale).map((row) => row.map((c) => csvCell(c)).join(','));
  out.push('', csvCell(L('report.meta.summary', locale)));
  for (const s of r.summary) out.push(`${csvCell(summaryLabel(s.key, locale))},${csvValue(s.value, s.type, r.currencyDecimals, locale)}`);
  for (const tb of r.tables) out.push('', csvCell(tableTitle(r, tb.key, locale)), ...tableCsv(r, tb, locale));
  return BOM + out.join('\r\n') + '\r\n';
}

const FORMAT: Record<ColumnType, XlsxFormat> = { text: 'text', code: 'text', date: 'text', int: 'int', money: 'money', qty: 'qty', percent: 'percent' };
function xlsxValue(v: Cell | undefined, type: ColumnType, decimals: number, locale: string): XlsxCell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return type === 'money' ? major(v, decimals) : v;
  return type === 'code' ? codeLabel(v, locale) : v;
}

/** A Summary sheet (heading and figures), then one sheet per table — or, with `table`, that one sheet. */
export function reportXlsx(r: Report, table?: string, locale = 'en'): Buffer {
  const d = r.currencyDecimals;
  const head = heading(r, locale);
  const summary: XlsxSheet = {
    name: L('report.meta.summary', locale),
    rows: [...head, [], ...r.summary.map((s): XlsxCell[] => [summaryLabel(s.key, locale), { v: s.type === 'money' ? major(s.value, d) : s.value, f: s.type }])],
    boldRows: [0],
    widths: [34, 22, 14],
  };
  const sheets = r.tables.filter((tb) => !table || tb.key === table).map((tb): XlsxSheet => {
    const rows: XlsxCell[][] = [[tableTitle(r, tb.key, locale)], tb.columns.map((c) => columnLabel(c.key, locale))];
    for (const row of tb.rows) rows.push(tb.columns.map((c) => xlsxValue(row[c.key], c.type, d, locale)));
    const bold = [0, 1];
    if (tb.totals && tb.rows.length) {
      bold.push(rows.length);
      rows.push(tb.columns.map((c, i) => (i === 0 ? L('report.meta.total', locale) : c.key in tb.totals! ? xlsxValue(tb.totals![c.key], c.type, d, locale) : null)));
    }
    return {
      name: tableTitle(r, tb.key, locale),
      rows,
      formats: tb.columns.map((c) => FORMAT[c.type]),
      boldRows: bold,
      widths: tb.columns.map((c) => (c.type === 'text' ? 36 : c.type === 'code' ? 18 : 14)),
    };
  });
  return buildXlsx(table ? sheets : [summary, ...sheets], d);
}

/** "report-revenue_2026-10-01_2026-10-25.xlsx" */
export function exportFileName(r: Report, format: ExportFormat, table?: string): string {
  const span = r.asOfNow ? r.to : `${r.from}_${r.to}`;
  return `report-${r.key}${table ? `-${table}` : ''}_${span}.${format}`;
}
