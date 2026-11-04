import { BadRequestException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Permission } from '../authz/permissions.js';
import { CalendarDay } from '../common/calendar.js';

/**
 * Shared shapes of the core reports (FR-ADM-015) and the dashboard (FR-ADM-008).
 *
 * A report is a few summary figures and tables of typed columns. The screen renders them, the
 * export (FR-ADM-009) writes them to CSV or XLSX — one definition, so an export always says
 * what the screen said. Money is integer minor units; quantities are numbers of dispense units.
 */
export type ColumnType = 'text' | 'code' | 'int' | 'money' | 'qty' | 'date' | 'percent';
export interface ReportColumn {
  key: string;
  type: ColumnType;
}
export type Cell = string | number | null;
export interface ReportTable {
  key: string;
  columns: ReportColumn[];
  rows: Record<string, Cell>[];
  /** A totals row: only the columns that add up (a count of distinct patients does not). */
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
  /** 'own': the caller's own activity only (a practitioner's visits, a cashier's payments). */
  scope: 'all' | 'own';
  /** The sites it covers; null = all of them. */
  siteIds: string[] | null;
  generatedAt: string;
  /** The figures are a picture of today, not of a period (receivables). */
  asOfNow: boolean;
  summary: SummaryItem[];
  tables: ReportTable[];
}

export const REPORT_KEYS = ['visits', 'revenue', 'tax', 'receivables', 'diagnoses', 'stock', 'payments'] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

/**
 * Who sees which report (BRD §3.1 "Dashboard / reports"): the manager and the administrator
 * everything in aggregate; a practitioner their own visits and diagnoses; the pharmacy the
 * stock report; a cashier their own payments. No report names a patient.
 */
export const REPORT_ACCESS: Record<ReportKey, { all: Permission[]; own?: Permission[] }> = {
  visits: { all: ['reports.aggregate', 'reports.full'], own: ['reports.own_activity'] },
  diagnoses: { all: ['reports.aggregate', 'reports.full'], own: ['reports.own_activity'] },
  revenue: { all: ['reports.aggregate', 'reports.full'] },
  tax: { all: ['reports.aggregate', 'reports.full'] },
  receivables: { all: ['reports.aggregate', 'reports.full'] },
  stock: { all: ['reports.pharmacy', 'reports.aggregate', 'reports.full'] },
  payments: { all: ['reports.aggregate', 'reports.full'], own: ['reports.cashier'] },
};
export const REPORT_PERMISSIONS: [Permission, ...Permission[]] = ['reports.aggregate', 'reports.own_activity', 'reports.pharmacy', 'reports.cashier', 'reports.full'];

export const MAX_PERIOD_DAYS = 366;
export const PeriodQuery = z.object({
  from: CalendarDay.optional(),
  to: CalendarDay.optional(),
  siteId: z.string().uuid().optional(),
});
export type PeriodQueryDto = z.infer<typeof PeriodQuery>;

export interface Period {
  from: string;
  to: string;
  timezone: string;
  /** null = every site the caller may see (all of them). */
  siteIds: string[] | null;
}

const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/** The period: given, or this month so far; never reversed, never longer than a year. */
export function resolvePeriod(q: PeriodQueryDto, today: string): { from: string; to: string } {
  const to = q.to ?? today;
  const from = q.from ?? `${to.slice(0, 8)}01`;
  if (from > to) throw new BadRequestException({ code: 'PERIOD_INVALID', message: 'The period starts after it ends' });
  if (dayNumber(to) - dayNumber(from) + 1 > MAX_PERIOD_DAYS) throw new BadRequestException({ code: 'PERIOD_TOO_LONG', message: `A report covers at most ${MAX_PERIOD_DAYS} days` });
  return { from, to };
}

/** Rows whose instant falls in the period, on the clinic's calendar. */
export const inPeriod = (col: SQL | unknown, p: Period) =>
  sql`(${col} >= (${p.from}::date)::timestamp at time zone ${p.timezone} and ${col} < (${p.to}::date + 1)::timestamp at time zone ${p.timezone})`;
/** The instant the period ends (exclusive): midnight after its last day, on the clinic's calendar. */
export const periodEnd = (p: Period) => sql`((${p.to}::date + 1)::timestamp at time zone ${p.timezone})`;
/** Rows before the period starts. */
export const beforePeriod = (col: SQL | unknown, p: Period) => sql`${col} < (${p.from}::date)::timestamp at time zone ${p.timezone}`;
/** The clinic's calendar day of an instant. */
export const dayOf = (col: SQL | unknown, p: Period) => sql`((${col}) at time zone ${p.timezone})::date`;
/** Restricts to the period's sites. */
export const siteIn = (col: SQL | unknown, p: Period) =>
  p.siteIds === null ? sql`true` : p.siteIds.length ? sql`${col} in (${sql.join(p.siteIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql`false`;
/** Every day of the period, so a chart has no holes. */
export const daysOf = (p: Period) => sql`(select d::date as day from generate_series(${p.from}::date, ${p.to}::date, interval '1 day') d)`;

export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const total = (rows: Record<string, Cell>[], key: string): number => rows.reduce((s, r) => s + num(r[key]), 0);
