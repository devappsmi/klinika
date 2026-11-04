import { inflateRawSync } from 'node:zlib';

/**
 * Reading a master data file (FR-ADM-016): CSV (UTF-8; comma, semicolon or tab — a
 * spreadsheet saved in a locale that writes decimal commas uses semicolons) or Excel .xlsx
 * (the first worksheet). No dependency: an .xlsx file is a ZIP of XML parts. Both are read
 * with hard limits — size, rows, inflated bytes — so a crafted file cannot exhaust memory.
 */
export interface TableRow {
  /** The row's number as the spreadsheet shows it (the header is row 1). */
  line: number;
  cells: string[];
}
export interface Table {
  format: 'csv' | 'xlsx';
  headers: string[];
  rows: TableRow[];
}

export class FileProblem extends Error {
  constructor(
    readonly code: 'FILE_TYPE' | 'FILE_ENCODING' | 'FILE_UNREADABLE' | 'FILE_EMPTY' | 'TOO_MANY_ROWS' | 'CSV_QUOTE',
    message: string,
    readonly params: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** An .xlsx part is never inflated past this (a sheet of 5,000 rows is a few megabytes). */
const MAX_PART_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5000;
const MAX_COLUMNS = 200;
const unreadable = (detail = 'open it in a spreadsheet and save it again') => new FileProblem('FILE_UNREADABLE', `The file could not be read: ${detail}`);

/**
 * Keeps the non-empty rows as they are read and stops at the first row past the limit: a file
 * of millions of (empty) rows costs a scan, never memory.
 */
class RowCollector {
  readonly rows: TableRow[] = [];
  constructor(private readonly maxRows: number) {}
  add(line: number, cells: string[]) {
    if (!cells.some((c) => c.trim() !== '')) return;
    // The header plus maxRows data rows.
    if (this.rows.length > this.maxRows) throw new FileProblem('TOO_MANY_ROWS', `The file has more than ${this.maxRows} rows; import at most ${this.maxRows} per file`, { max: this.maxRows });
    this.rows.push({ line, cells });
  }
}

export function readTable(buf: Buffer, maxRows: number): Table {
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
    let rows: TableRow[];
    try {
      rows = readXlsx(buf, maxRows);
    } catch (e) {
      // Whatever a damaged or crafted workbook makes the reader trip on is the file's problem.
      if (e instanceof FileProblem) throw e;
      throw unreadable();
    }
    return finish('xlsx', rows);
  }
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0xd0cf11e0) throw new FileProblem('FILE_TYPE', 'This is an old Excel (.xls) file: save it as .xlsx or CSV UTF-8');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new FileProblem('FILE_ENCODING', 'The file is not UTF-8 text: save it as "CSV UTF-8" or as .xlsx');
  }
  if (text.includes('\u0000')) throw new FileProblem('FILE_TYPE', 'This is not a CSV or .xlsx file');
  return finish('csv', parseCsv(text.replace(/^\uFEFF/, ''), maxRows));
}

/** Header = the first non-empty row; data = the following non-empty rows. */
function finish(format: Table['format'], filled: TableRow[]): Table {
  const [head, ...rows] = filled;
  if (!head || !rows.length) throw new FileProblem('FILE_EMPTY', 'The file has no data rows under its header row');
  return { format, headers: head.cells.map((h) => h.trim()), rows };
}

// ---- CSV (RFC 4180) -----------------------------------------------------------------------

function delimiterOf(text: string): string {
  const nl = text.search(/\r?\n/);
  const firstLine = nl < 0 ? text : text.slice(0, nl);
  const count = (d: string) => firstLine.replace(/"[^"]*"/g, '').split(d).length - 1;
  return [',', ';', '\t'].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0]![0];
}

/** The non-empty records of a CSV text, numbered as a spreadsheet opening it numbers its rows. */
export function parseCsv(text: string, maxRows = Number.MAX_SAFE_INTEGER): TableRow[] {
  const d = delimiterOf(text);
  const out = new RowCollector(maxRows);
  let record = 0;
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let quoteStart = 0;
  const push = (c: string) => {
    if (cells.length >= MAX_COLUMNS) throw unreadable(`a row has more than ${MAX_COLUMNS} columns`);
    // A spreadsheet's CSV export marks a cell that starts with = + - @ by a leading quote: undo it.
    cells.push(/^'[=+\-@]/.test(c) ? c.slice(1) : c);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      quoteStart = record + 1;
    } else if (ch === d) {
      push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      push(cell);
      // A quoted line break stays in its cell; the record keeps the number of the row it starts on.
      out.add(++record, cells);
      cells = [];
      cell = '';
    } else cell += ch;
  }
  // A quotation mark never closed would swallow the rest of the file into one cell.
  if (quoted) throw new FileProblem('CSV_QUOTE', `A quotation mark opened in row ${quoteStart} is never closed`, { row: quoteStart });
  if (cell !== '' || cells.length) {
    push(cell);
    out.add(++record, cells);
  }
  return out.rows;
}

// ---- XLSX ---------------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

function zipEntries(buf: Buffer): Map<string, ZipEntry> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw unreadable();
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ZIP_ENTRIES) throw unreadable();
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw unreadable();
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    out.set(name.replace(/^\//, ''), { name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function zipText(buf: Buffer, entries: Map<string, ZipEntry>, name: string): string | null {
  const e = entries.get(name);
  if (!e) return null;
  if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw unreadable();
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  const data = buf.subarray(start, start + e.compressedSize);
  try {
    if (e.method === 0) return data.toString('utf8');
    if (e.method === 8) return inflateRawSync(data, { maxOutputLength: MAX_PART_BYTES }).toString('utf8');
  } catch {
    throw unreadable();
  }
  throw unreadable();
}

/** Every file of a ZIP archive by name (bounded like the rest; used to read exports back in tests and tools). */
export function unzip(buf: Buffer): Map<string, Buffer> {
  const entries = zipEntries(buf);
  const out = new Map<string, Buffer>();
  for (const name of entries.keys()) out.set(name, Buffer.from(zipText(buf, entries, name) ?? '', 'utf8'));
  return out;
}

const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const codePoint = (n: number) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD');
/** XML text: the five entities, character references, and OOXML's _xHHHH_ escapes. No DTDs are read. */
export function xmlText(s: string): string {
  return s
    .replace(/&(#x[0-9a-fA-F]{1,8}|#\d{1,10}|lt|gt|amp|quot|apos);/g, (_m, e: string) => (e[0] === '#' ? codePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITY[e]!))
    .replace(/_x([0-9a-fA-F]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * The elements `<tag …>body</tag>` and `<tag …/>` of an XML text, in one forward pass (indexOf,
 * no backtracking regex: an unclosed tag costs a scan, not quadratic time). Not for nested
 * elements of the same name — the SpreadsheetML parts read here have none.
 */
function* elements(xml: string, tag: string, from = 0, to = xml.length): Generator<{ attrs: string; body: string | null }> {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let i = from;
  while (i < to) {
    const s = xml.indexOf(open, i);
    if (s < 0 || s >= to) return;
    const after = xml.charCodeAt(s + open.length);
    // Another element whose name starts the same (<col> for <c>, <rowBreaks> for <row>).
    if (!(after === 32 || after === 62 || after === 47 || after === 9 || after === 10 || after === 13)) {
      i = s + open.length;
      continue;
    }
    const gt = xml.indexOf('>', s + open.length);
    if (gt < 0 || gt >= to) throw unreadable();
    if (xml.charCodeAt(gt - 1) === 47) {
      yield { attrs: xml.slice(s + open.length, gt - 1), body: null };
      i = gt + 1;
      continue;
    }
    const end = xml.indexOf(close, gt + 1);
    if (end < 0 || end >= to) throw unreadable();
    yield { attrs: xml.slice(s + open.length, gt), body: xml.slice(gt + 1, end) };
    i = end + close.length;
  }
}

/** The text of a shared or inline string: its <t> runs, without phonetic (<rPh>) runs. */
function runsText(xml: string): string {
  let plain = xml;
  if (xml.includes('<rPh')) {
    let kept = '';
    let i = 0;
    for (;;) {
      const s = xml.indexOf('<rPh', i);
      if (s < 0) break;
      const e = xml.indexOf('</rPh>', s);
      if (e < 0) throw unreadable();
      kept += xml.slice(i, s);
      i = e + 6;
    }
    plain = kept + xml.slice(i);
  }
  let out = '';
  for (const t of elements(plain, 't')) out += xmlText(t.body ?? '');
  return out;
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function colIndex(ref: string): number {
  const letters = /^[A-Z]{1,3}/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** The text between <name> and </name> inside a cell, or undefined. */
function inner(body: string, name: string): string | undefined {
  const s = body.indexOf(`<${name}>`);
  if (s < 0) return undefined;
  const e = body.indexOf(`</${name}>`, s);
  return e < 0 ? undefined : body.slice(s + name.length + 2, e);
}

function firstSheetPath(buf: Buffer, entries: Map<string, ZipEntry>): string {
  const workbook = zipText(buf, entries, 'xl/workbook.xml');
  const rels = zipText(buf, entries, 'xl/_rels/workbook.xml.rels');
  const sheet = workbook ? /<sheet\b[^>]*>/.exec(workbook)?.[0] : undefined;
  const rid = sheet ? (attr(sheet, 'r:id') ?? attr(sheet, '[a-zA-Z0-9]+:id')) : undefined;
  if (rels && rid) {
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (attr(m[0], 'Id') !== rid) continue;
      const target = attr(m[0], 'Target') ?? '';
      return target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    }
  }
  return 'xl/worksheets/sheet1.xml';
}

/** The non-empty rows of the first worksheet. */
export function readXlsx(buf: Buffer, maxRows = Number.MAX_SAFE_INTEGER): TableRow[] {
  const entries = zipEntries(buf);
  const sheetXml = zipText(buf, entries, firstSheetPath(buf, entries));
  if (sheetXml === null) throw new FileProblem('FILE_UNREADABLE', 'The .xlsx file has no worksheet');
  const sharedXml = zipText(buf, entries, 'xl/sharedStrings.xml');
  const shared: string[] = [];
  if (sharedXml) for (const si of elements(sharedXml, 'si')) shared.push(runsText(si.body ?? ''));
  const out = new RowCollector(maxRows);
  let nextLine = 1;
  for (const row of elements(sheetXml, 'row')) {
    const line = Number(attr(row.attrs, 'r')) || nextLine;
    nextLine = line + 1;
    if (!row.body) continue;
    const cells: string[] = [];
    let nextCol = 0;
    for (const c of elements(row.body, 'c')) {
      const ref = attr(c.attrs, 'r');
      const ci = ref ? colIndex(ref) : nextCol;
      nextCol = ci + 1;
      if (ci < 0 || ci >= MAX_COLUMNS) continue;
      const body = c.body ?? '';
      const type = attr(c.attrs, 't') ?? 'n';
      const v = inner(body, 'v');
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = runsText(inner(body, 'is') ?? '');
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else value = v === undefined ? '' : xmlText(v);
      while (cells.length < ci) cells.push('');
      cells[ci] = value;
    }
    out.add(line, cells);
  }
  return out.rows;
}
