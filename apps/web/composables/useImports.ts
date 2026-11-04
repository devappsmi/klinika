/**
 * Master data import (FR-ADM-016): what each file holds, the report of a checked file, and the
 * wording of each problem the API reports by code (row, column, parameters).
 */
export const IMPORT_ENTITIES = ['patients', 'practitioners', 'services', 'tariffs', 'drugs', 'payers'] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];
export const IMPORT_ICONS: Record<ImportEntity | 'code_sets', string> = {
  patients: 'mdi-account-multiple-plus-outline',
  practitioners: 'mdi-card-account-details-outline',
  services: 'mdi-tag-text-outline',
  tariffs: 'mdi-cash-multiple',
  drugs: 'mdi-pill',
  payers: 'mdi-shield-account-variant-outline',
  code_sets: 'mdi-book-open-variant',
};

export interface ImportColumn {
  key: string;
  type: 'text' | 'enum' | 'date' | 'bool' | 'money' | 'decimal' | 'email' | 'code' | 'key' | 'country';
  required?: boolean;
  max?: number;
  values?: string[];
  default?: string;
  example: string;
}
export interface ImportHistoryRow { id: string; entity: ImportEntity; fileName: string; fileSha256: string; rowCount: number; created: Record<string, number>; importedAt: string; importedByName: string }
export interface ImportOverview {
  maxRows: number;
  maxBytes: number;
  currency: string;
  currencyDecimals: number;
  entities: { entity: ImportEntity; allowed: boolean; columns: ImportColumn[] }[];
  codeSets: { allowed: boolean; columns: ImportColumn[] };
  history: ImportHistoryRow[];
}
export interface ImportIssue { row: number | null; column: string | null; code: string; params?: Record<string, unknown> }
export interface ImportReport {
  entity: ImportEntity;
  fileName: string;
  sha256: string;
  format: 'csv' | 'xlsx';
  rows: number;
  ready: boolean;
  errorCount: number;
  warningCount: number;
  errors: ImportIssue[];
  warnings: ImportIssue[];
}
export interface ImportResult { importId: string; entity: ImportEntity; rows: number; created: Record<string, number> }

/** The file as the request body (not JSON): the API reads the bytes. */
export function sendImport<T>(path: string, file: File, query: Record<string, string>): Promise<T> {
  return apiCall<T>(path, { method: 'POST', body: file, query: { fileName: file.name, ...query }, headers: { 'content-type': 'application/octet-stream' } });
}

/** The words for a problem the API reports; an unknown code shows as it is. */
export function useImportIssues() {
  const { t, te } = useI18n();
  const { fmt } = useLocalization();
  const reasons = (r: unknown) => String(r ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => (te(`imports.reasons.${x}`) ? t(`imports.reasons.${x}`) : x)).join(', ');
  function text(i: Pick<ImportIssue, 'code' | 'params'>): string {
    const p = { ...(i.params ?? {}) } as Record<string, unknown>;
    if (Array.isArray(p.columns)) p.columns = p.columns.join(', ');
    if (p.reason) p.reason = reasons(p.reason);
    if (typeof p.at === 'string') p.at = fmt.value.dateTime(p.at);
    return te(`imports.issues.${i.code}`) ? t(`imports.issues.${i.code}`, p) : i.code;
  }
  /** A problem with the file as a whole (the request was refused). */
  function fileError(e: { code?: string; statusCode?: number; params?: Record<string, unknown>; message?: string }): string {
    if (e.statusCode === 413) return t('imports.issues.FILE_TOO_LARGE');
    if (e.code && te(`imports.issues.${e.code}`)) return text({ code: e.code, params: e.params });
    return e.message ?? t('errors.generic');
  }
  return { text, fileError };
}

/** The report as a CSV file to fix the spreadsheet from (one line per problem). */
export function reportCsv(report: ImportReport, text: (i: ImportIssue) => string, labels: { row: string; column: string; severity: string; problem: string; error: string; warning: string }): Blob {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [
    [labels.row, labels.column, labels.severity, labels.problem, 'code'],
    ...report.errors.map((i) => [i.row ?? '', i.column ?? '', labels.error, text(i), i.code]),
    ...report.warnings.map((i) => [i.row ?? '', i.column ?? '', labels.warning, text(i), i.code]),
  ];
  return new Blob([`﻿${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
}
