import { describe, expect, it } from 'vitest';
import { buildXlsx, zip } from '../reports/xlsx.js';
import { parseCell, type Column } from './import-specs.js';
import { FileProblem, parseCsv, readTable, xmlText } from './tabular.js';

const csv = (s: string) => Buffer.from(s, 'utf8');
const problem = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof FileProblem ? e.code : 'other';
  }
  return null;
};

describe('reading a master data file (FR-ADM-016)', () => {
  it('reads CSV with a BOM, quotes, a quoted line break and empty rows; numbers rows as a spreadsheet does', () => {
    const t = readTable(csv('﻿code,name,note\r\nA1,"Smith, ""Jo""","two\nlines"\r\n\r\nB2,Plain,\r\n'), 10);
    expect(t.format).toBe('csv');
    expect(t.headers).toEqual(['code', 'name', 'note']);
    expect(t.rows).toEqual([
      { line: 2, cells: ['A1', 'Smith, "Jo"', 'two\nlines'] },
      { line: 4, cells: ['B2', 'Plain', ''] },
    ]);
  });

  it('detects semicolon and tab delimiters, and undoes the spreadsheet formula guard', () => {
    expect(readTable(csv('code;price\nX;12,5\n'), 10).rows[0]!.cells).toEqual(['X', '12,5']);
    expect(readTable(csv('code\tname\nX\tY\n'), 10).rows[0]!.cells).toEqual(['X', 'Y']);
    expect(parseCsv("a\n'=SUM(1)\n").map((r) => r.cells[0])).toEqual(['a', '=SUM(1)']);
  });

  it('refuses old Excel, other encodings, empty files and too many rows', () => {
    expect(problem(() => readTable(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]), 10))).toBe('FILE_TYPE');
    expect(problem(() => readTable(Buffer.from([0x63, 0x6f, 0x64, 0x65, 0x0a, 0xe9, 0x0a]), 10))).toBe('FILE_ENCODING');
    expect(problem(() => readTable(csv('code,name\n\n'), 10))).toBe('FILE_EMPTY');
    expect(problem(() => readTable(csv(`code\n${'x\n'.repeat(11)}`), 10))).toBe('TOO_MANY_ROWS');
    expect(problem(() => readTable(Buffer.from('PK\u0003\u0004 broken'), 10))).toBe('FILE_UNREADABLE');
    expect(problem(() => readTable(csv('code,name\nA,"never closed\nB,b\n'), 10))).toBe('CSV_QUOTE');
    expect(problem(() => readTable(csv(`a${','.repeat(250)}\nx\n`), 10))).toBe('FILE_UNREADABLE');
  });

  it('stays linear on hostile input: millions of empty rows, unclosed tags, rows past the limit', () => {
    const t0 = Date.now();
    expect(readTable(csv(`code\n${'\n'.repeat(2_000_000)}x\n`), 10).rows).toEqual([{ line: 2_000_002, cells: ['x'] }]);
    const sheet = (xml: string) => zip([['xl/worksheets/sheet1.xml', Buffer.from(`<worksheet><sheetData>${xml}</sheetData></worksheet>`)]]);
    expect(problem(() => readTable(sheet('<row>'.repeat(300_000)), 10))).toBe('FILE_UNREADABLE');
    expect(problem(() => readTable(sheet('<row><c t="inlineStr"><is><t>'.repeat(100_000)), 10))).toBe('FILE_UNREADABLE');
    expect(problem(() => readTable(sheet('<row><c t="inlineStr"><is><t>x</t></is></c></row>'.repeat(200_000)), 10))).toBe('TOO_MANY_ROWS');
    expect(problem(() => readTable(sheet('<row r="1"/>'.repeat(500_000)), 10))).toBe('FILE_EMPTY');
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('reads .xlsx: inline strings, numbers, gaps between cells', () => {
    const buf = buildXlsx([{ name: 'Data', rows: [['code', 'name', 'price'], ['A1', 'One', 150000], ['B2', null, 12.5]] }], 2);
    const t = readTable(buf, 10);
    expect(t.format).toBe('xlsx');
    expect(t.headers).toEqual(['code', 'name', 'price']);
    expect(t.rows).toEqual([
      { line: 2, cells: ['A1', 'One', '150000'] },
      { line: 3, cells: ['B2', '', '12.5'] },
    ]);
  });

  it('reads .xlsx as spreadsheets write it: shared strings with rich runs, booleans, the first sheet by its relationship', () => {
    const parts: [string, string][] = [
      ['[Content_Types].xml', '<Types/>'],
      ['xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="Patients" sheetId="7" r:id="rId3"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId3" Target="worksheets/data.xml"/></Relationships>'],
      ['xl/sharedStrings.xml', '<sst><si><t>given_name</t></si><si><r><t>Si</t></r><r><t xml:space="preserve">ti &amp; co</t></r><rPh><t>シ</t></rPh></si><si><t>flag</t></si></sst>'],
      ['xl/worksheets/data.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row><row r="3"><c r="A3" t="s"><v>1</v></c><c r="C3" t="b"><v>1</v></c></row></sheetData></worksheet>'],
    ];
    const t = readTable(zip(parts.map(([n, x]) => [n, Buffer.from(x)])), 10);
    expect(t.headers).toEqual(['given_name', '', 'flag']);
    expect(t.rows).toEqual([{ line: 3, cells: ['Siti & co', '', 'TRUE'] }]);
    expect(xmlText('a&#x41;&#66;_x000D_&lt;')).toBe('aAB\r<');
    expect(xmlText('&#99999999;&#x110000;')).toBe('\uFFFD\uFFFD');
  });
});

describe('cell values', () => {
  const col = (c: Partial<Column> & Pick<Column, 'type'>): Column => ({ key: 'x', example: '', ...c });
  it('money in the currency major unit, never a guessed thousands separator', () => {
    expect(parseCell(col({ type: 'money' }), '150000', 0)).toEqual({ ok: true, value: 150000 });
    expect(parseCell(col({ type: 'money' }), '12.50', 2)).toEqual({ ok: true, value: 1250 });
    expect(parseCell(col({ type: 'money' }), '12.300000000000001', 2)).toEqual({ ok: true, value: 1230 });
    expect(parseCell(col({ type: 'money' }), '150.000', 0)).toMatchObject({ ok: false, code: 'MONEY_DECIMALS' });
    expect(parseCell(col({ type: 'money' }), '150,000', 0)).toMatchObject({ ok: false, code: 'MONEY_FORMAT' });
    expect(parseCell(col({ type: 'money' }), '-5', 0)).toMatchObject({ ok: false, code: 'MONEY_FORMAT' });
  });
  it('dates as YYYY-MM-DD or an Excel serial; enums, booleans, defaults, required', () => {
    expect(parseCell(col({ type: 'date' }), '1990-05-17', 2)).toEqual({ ok: true, value: '1990-05-17' });
    expect(parseCell(col({ type: 'date' }), '32994', 2)).toEqual({ ok: true, value: '1990-05-01' });
    expect(parseCell(col({ type: 'date' }), '1990-02-30', 2)).toMatchObject({ ok: false, code: 'DATE_FORMAT' });
    expect(parseCell(col({ type: 'date' }), '17/05/1990', 2)).toMatchObject({ ok: false, code: 'DATE_FORMAT' });
    expect(parseCell(col({ type: 'enum', values: ['female', 'male'] }), ' Female ', 2)).toEqual({ ok: true, value: 'female' });
    expect(parseCell(col({ type: 'enum', values: ['female', 'male'] }), 'f', 2)).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
    expect(parseCell(col({ type: 'bool', default: 'no' }), '', 2)).toEqual({ ok: true, value: false });
    expect(parseCell(col({ type: 'bool' }), 'Ya', 2)).toEqual({ ok: true, value: true });
    expect(parseCell(col({ type: 'text', required: true }), '  ', 2)).toMatchObject({ ok: false, code: 'REQUIRED' });
    expect(parseCell(col({ type: 'text', max: 3 }), 'abcd', 2)).toMatchObject({ ok: false, code: 'TOO_LONG' });
    expect(parseCell(col({ type: 'text' }), 'a\u0000b\u0007', 2)).toEqual({ ok: true, value: 'ab' });
    expect(parseCell(col({ type: 'text' }), '3.20101010188E+15', 2)).toMatchObject({ ok: false, code: 'NUMBER_SHORTENED' });
  });
});
