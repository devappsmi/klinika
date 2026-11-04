import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { exportFileName, reportCsv, reportXlsx } from './export.js';
import type { Report } from './report-common.js';
import { resolvePeriod } from './report-common.js';
import { buildXlsx } from './xlsx.js';

const report: Report = {
  key: 'revenue',
  from: '2026-10-01',
  to: '2026-10-25',
  timezone: 'Asia/Jakarta',
  currency: 'IDR',
  currencyDecimals: 2,
  scope: 'all',
  siteIds: null,
  generatedAt: '2026-10-25T09:00:00.000Z',
  asOfNow: false,
  summary: [{ key: 'net', type: 'money', value: -222050 }, { key: 'invoices', type: 'int', value: 3 }],
  tables: [
    { key: 'byCategory', columns: [{ key: 'category', type: 'code' }, { key: 'total', type: 'money' }], rows: [{ category: 'laboratory', total: 500000 }, { category: 'procedure', total: -2220 }], totals: { total: 497780 } },
    { key: 'byService', columns: [{ key: 'code', type: 'text' }, { key: 'item', type: 'text' }, { key: 'quantity', type: 'qty' }], rows: [{ code: null, item: '=SUM(A1)', quantity: 1.5 }] },
  ],
};

/** The entries of a ZIP (stored names, deflated data). */
function unzip(buf: Buffer): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; buf.readUInt32LE(i) === 0x04034b50; ) {
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8');
    const start = i + 30 + nameLen + buf.readUInt16LE(i + 28);
    files[name] = inflateRawSync(buf.subarray(start, start + size)).toString('utf8');
    i = start + size;
  }
  return files;
}

describe('report export (FR-ADM-009)', () => {
  it('CSV: byte-order mark, labelled heading and summary, money in major units, negatives as numbers', () => {
    const csv = reportCsv(report);
    expect(csv.startsWith('﻿Revenue\r\nPeriod,2026-10-01,2026-10-25\r\n')).toBe(true);
    expect(csv).toContain('\r\nNet revenue,-2220.50\r\n');
    expect(csv).toContain('\r\nInvoices finalized,3\r\n');
    expect(csv).toContain('\r\nRevenue by category\r\nCategory,Total\r\nLaboratory,5000.00\r\nProcedure,-22.20\r\nTotal,4977.80\r\n');
    // Text that would run as a formula is written as text.
    expect(csv).toContain(",'=SUM(A1),1.5");
  });

  it('CSV of one table: its header row and rows only', () => {
    expect(reportCsv(report, 'byCategory')).toBe('﻿Category,Total\r\nLaboratory,5000.00\r\nProcedure,-22.20\r\nTotal,4977.80\r\n');
  });

  it('XLSX: a Summary sheet then a sheet per table, numbers as numbers in major units; one table alone on request', () => {
    const all = unzip(reportXlsx(report));
    expect(all['xl/workbook.xml']).toContain('<sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Revenue by category"');
    expect(all['xl/worksheets/sheet1.xml']).toContain('<v>-2220.5</v>');
    expect(all['xl/worksheets/sheet2.xml']).toContain('<v>-22.2</v>');
    expect(all['xl/worksheets/sheet3.xml']).toContain('=SUM(A1)</t>'); // an inline string, never a formula
    expect(all['xl/worksheets/sheet3.xml']).not.toContain('<f>');
    expect(all['xl/styles.xml']).toContain('formatCode="#,##0.00"');
    const one = unzip(reportXlsx(report, 'byService'));
    expect(Object.keys(one).filter((f) => f.startsWith('xl/worksheets/'))).toEqual(['xl/worksheets/sheet1.xml']);
  });

  it('XLSX sheet names: at most 31 characters, no reserved characters, unique', () => {
    const files = unzip(buildXlsx([{ name: 'A/B:C*?[x]', rows: [['1']] }, { name: 'A/B:C*?[x]', rows: [['2']] }, { name: 'x'.repeat(40), rows: [] }], 0));
    expect(files['xl/workbook.xml']).toMatch(/<sheet name="A B C   x" .*<sheet name="A B C   x 2" .*<sheet name="x{31}"/);
  });

  it('file names name the report, the table and the period', () => {
    expect(exportFileName(report, 'xlsx')).toBe('report-revenue_2026-10-01_2026-10-25.xlsx');
    expect(exportFileName({ ...report, asOfNow: true }, 'csv', 'aging')).toBe('report-revenue-aging_2026-10-25.csv');
  });

  it('a period is this month so far by default, never reversed, at most 366 days', () => {
    expect(resolvePeriod({}, '2026-10-25')).toEqual({ from: '2026-10-01', to: '2026-10-25' });
    expect(resolvePeriod({ to: '2026-09-30' }, '2026-10-25')).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(() => resolvePeriod({ from: '2026-10-26', to: '2026-10-25' }, '2026-10-25')).toThrow();
    expect(resolvePeriod({ from: '2025-10-25', to: '2026-10-25' }, '2026-10-25')).toEqual({ from: '2025-10-25', to: '2026-10-25' });
    expect(() => resolvePeriod({ from: '2025-10-24', to: '2026-10-25' }, '2026-10-25')).toThrow();
  });
});
