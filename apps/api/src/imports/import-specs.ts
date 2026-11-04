import { PAYER_KINDS, PROFESSIONS, SERVICE_CATEGORIES, SEXES } from '../db/schema.js';
import type { Permission } from '../authz/permissions.js';

/**
 * What each master data file holds (FR-ADM-016): its columns, which are required, their
 * format. The same specification produces the downloadable template, checks the file and
 * documents itself in the template's "Columns" sheet.
 */
export const IMPORT_ENTITIES = ['patients', 'practitioners', 'services', 'tariffs', 'drugs', 'payers'] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];
/** Code sets keep their own import (Settings → Code sets, FR-CLN-011); only the template is here. */
export const TEMPLATE_ONLY = ['code_sets'] as const;

export type ColumnType = 'text' | 'enum' | 'date' | 'bool' | 'money' | 'decimal' | 'email' | 'code' | 'key' | 'country';
export interface Column {
  key: string;
  type: ColumnType;
  required?: boolean;
  max?: number;
  values?: readonly string[];
  /** What an empty cell means. */
  default?: string;
  example: string;
  note?: string;
}

/** The most rows one file may carry: a larger register is imported in several files. */
export const MAX_ROWS = 5000;
/** The most bytes one file may have (an .xlsx of 5,000 patients is well under 2 MB). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

const CODE_NOTE = 'letters, digits, . _ - (up to 40); unique';
const KEY_NOTE = 'lowercase letters, digits and _ (2–31)';

export const COLUMNS: Record<ImportEntity, Column[]> = {
  patients: [
    { key: 'given_name', type: 'text', max: 200, example: 'Siti' },
    { key: 'family_name', type: 'text', max: 200, example: 'Rahma' },
    { key: 'sex', type: 'enum', values: SEXES, default: 'unknown', example: 'female' },
    { key: 'date_of_birth', type: 'date', example: '1990-05-17' },
    { key: 'birth_date_estimated', type: 'bool', default: 'no', example: 'no' },
    { key: 'phone', type: 'text', max: 40, example: '+62 812 3456 7890' },
    { key: 'email', type: 'email', max: 254, example: 'siti@example.com' },
    { key: 'address_line1', type: 'text', max: 200, example: 'Jl. Merdeka 10' },
    { key: 'address_line2', type: 'text', max: 200, example: '' },
    { key: 'city', type: 'text', max: 100, example: 'Bandung' },
    { key: 'region', type: 'text', max: 100, example: 'Jawa Barat' },
    { key: 'postal_code', type: 'text', max: 20, example: '40111' },
    { key: 'country', type: 'country', example: 'ID', note: 'two-letter ISO code' },
    { key: 'site_code', type: 'text', max: 40, example: '', note: 'the site the patient is registered at; empty = your default site' },
    { key: 'identity_incomplete', type: 'bool', default: 'no', example: 'no', note: 'yes = the record lacks required details and is flagged to be completed (FR-PAT-012)' },
  ],
  practitioners: [
    { key: 'email', type: 'email', required: true, max: 254, example: 'dr.ani@example.com', note: 'the e-mail of an existing user account (Settings → Users)' },
    { key: 'profession', type: 'enum', required: true, values: PROFESSIONS, example: 'physician' },
    { key: 'license_number', type: 'text', max: 100, example: 'SIP-123/2026' },
    { key: 'license_issuer', type: 'text', max: 200, example: 'Dinas Kesehatan Kota Bandung' },
    { key: 'license_expires_on', type: 'date', example: '2030-12-31' },
  ],
  services: [
    { key: 'code', type: 'code', required: true, max: 40, example: 'CONS-GP', note: CODE_NOTE },
    { key: 'name', type: 'text', required: true, max: 200, example: 'General consultation' },
    { key: 'category', type: 'enum', values: SERVICE_CATEGORIES, default: 'other', example: 'consultation' },
    { key: 'unit', type: 'text', max: 30, example: 'visit' },
    { key: 'tax_key', type: 'key', max: 31, example: '', note: 'a tax configured in Settings → Billing; empty = no tax' },
    { key: 'procedure_system', type: 'text', max: 60, example: '', note: 'with procedure_code: the procedure this service charges' },
    { key: 'procedure_code', type: 'text', max: 40, example: '' },
    { key: 'add_to_every_encounter', type: 'bool', default: 'no', example: 'no' },
    { key: 'price', type: 'money', example: '150000', note: 'self-pay price from now, in the clinic currency, without thousands separators' },
  ],
  tariffs: [
    { key: 'service_code', type: 'code', required: true, max: 40, example: 'CONS-GP', note: 'the code of a service already in the catalog' },
    { key: 'price_list', type: 'key', max: 31, default: 'self_pay', example: 'self_pay', note: `self_pay or a payer's price list (${KEY_NOTE})` },
    { key: 'price', type: 'money', required: true, example: '150000', note: 'from now, in the clinic currency, without thousands separators' },
  ],
  drugs: [
    { key: 'name', type: 'text', required: true, max: 200, example: 'Amoxicillin' },
    { key: 'generic_name', type: 'text', max: 200, example: 'amoxicillin' },
    { key: 'form', type: 'text', max: 60, example: 'capsule' },
    { key: 'strength', type: 'text', max: 60, example: '500 mg' },
    { key: 'dispense_unit', type: 'text', max: 30, example: 'capsule' },
    { key: 'default_route', type: 'text', max: 40, example: 'oral' },
    { key: 'external_code', type: 'text', max: 60, example: '' },
    { key: 'external_system', type: 'text', max: 60, example: '' },
    { key: 'item_type', type: 'enum', values: ['drug', 'consumable'], default: 'drug', example: 'drug' },
    { key: 'min_stock', type: 'decimal', example: '100', note: 'alert at or below this stock per site, in dispense units' },
    { key: 'tax_key', type: 'key', max: 31, example: '', note: 'a tax configured in Settings → Billing; empty = no tax' },
    { key: 'price', type: 'money', example: '2500', note: 'self-pay price per dispense unit from now (needs the configuration permission)' },
  ],
  payers: [
    { key: 'code', type: 'code', required: true, max: 40, example: 'INS-ABC', note: CODE_NOTE },
    { key: 'name', type: 'text', required: true, max: 200, example: 'Asuransi ABC' },
    { key: 'kind', type: 'enum', required: true, values: PAYER_KINDS, example: 'insurer' },
    { key: 'price_list', type: 'key', max: 31, default: 'self_pay', example: 'self_pay', note: KEY_NOTE },
    { key: 'contact_name', type: 'text', max: 200, example: 'Budi' },
    { key: 'phone', type: 'text', max: 40, example: '+62 21 555 0100' },
    { key: 'email', type: 'email', max: 200, example: 'claims@abc.example' },
    { key: 'address', type: 'text', max: 500, example: '' },
    { key: 'note', type: 'text', max: 1000, example: '' },
  ],
};

export const CODE_SET_COLUMNS: Column[] = [
  { key: 'code', type: 'text', required: true, max: 40, example: 'J02.9' },
  { key: 'display', type: 'text', required: true, max: 500, example: 'Acute pharyngitis, unspecified' },
];

/** Who may import what: every permission listed is needed. */
export const NEEDS: Record<ImportEntity, Permission[]> = {
  patients: ['patients.write', 'config.manage'],
  practitioners: ['users.manage'],
  services: ['config.manage'],
  tariffs: ['config.manage'],
  drugs: ['pharmacy.catalog'],
  payers: ['config.manage'],
};

/** A header as people type it: case, spaces, a trailing * (required) and dashes do not matter. */
export const normalizeHeader = (h: string) => h.trim().replace(/\*+$/, '').trim().toLowerCase().replace(/[\s-]+/g, '_');

// ---- cell values ----------------------------------------------------------------------------

export type CellResult = { ok: true; value: string | number | boolean | null } | { ok: false; code: string; params?: Record<string, unknown> };

const TRUE = new Set(['yes', 'y', 'true', '1', 'ya']);
const FALSE = new Set(['no', 'n', 'false', '0', 'tidak']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An Excel date serial (days since 1899-12-30) as a calendar day. */
function serialDay(n: number): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 2_958_465) return null;
  return new Date(Date.UTC(1899, 11, 30) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * One cell, checked and converted. Money is in the clinic currency's major unit ("150000",
 * "12.50") and becomes minor units; a thousands separator is refused rather than guessed
 * ("150.000" is 150 with three decimals, not 150 000).
 */
export function parseCell(col: Column, raw: string, currencyDecimals: number): CellResult {
  // Control characters other than tab and line breaks have no place in master data.
  const s = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (s === '') {
    if (col.required) return { ok: false, code: 'REQUIRED' };
    if (col.default === undefined) return { ok: true, value: null };
    return parseCell({ ...col, default: undefined }, col.default, currencyDecimals);
  }
  if (col.max && s.length > col.max) return { ok: false, code: 'TOO_LONG', params: { max: col.max } };
  // A long number typed in a General cell: Excel kept 15 digits and shows 3.2E+15 — the id is lost.
  if ((col.type === 'text' || col.type === 'code') && /^\d+(\.\d+)?E\+\d+$/i.test(s)) return { ok: false, code: 'NUMBER_SHORTENED' };
  switch (col.type) {
    case 'text':
      return { ok: true, value: s.replace(/\s+/g, (w) => (w.includes('\n') ? w : ' ')) };
    case 'enum': {
      const v = col.values!.find((x) => x === s.toLowerCase().replace(/[\s-]+/g, '_'));
      return v ? { ok: true, value: v } : { ok: false, code: 'NOT_ALLOWED', params: { allowed: col.values!.join(', ') } };
    }
    case 'bool':
      if (TRUE.has(s.toLowerCase())) return { ok: true, value: true };
      if (FALSE.has(s.toLowerCase())) return { ok: true, value: false };
      return { ok: false, code: 'BOOLEAN_FORMAT' };
    case 'date': {
      if (/^\d+$/.test(s)) {
        const d = serialDay(Number(s));
        return d ? { ok: true, value: d } : { ok: false, code: 'DATE_FORMAT' };
      }
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      if (!m) return { ok: false, code: 'DATE_FORMAT' };
      const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
      return d.toISOString().slice(0, 10) === s ? { ok: true, value: s } : { ok: false, code: 'DATE_FORMAT' };
    }
    case 'email':
      return EMAIL.test(s) ? { ok: true, value: s } : { ok: false, code: 'EMAIL_FORMAT' };
    case 'code':
      return /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(s) ? { ok: true, value: s } : { ok: false, code: 'CODE_FORMAT' };
    case 'key':
      return /^[a-z][a-z0-9_]{1,30}$/.test(s) ? { ok: true, value: s } : { ok: false, code: 'KEY_FORMAT' };
    case 'country':
      return /^[A-Za-z]{2}$/.test(s) ? { ok: true, value: s.toUpperCase() } : { ok: false, code: 'COUNTRY_FORMAT' };
    case 'decimal': {
      // An .xlsx number cell may carry a float's tail (100.00000000000001): round to 3 places first.
      const n = Number(s);
      if (!/^\d+(\.\d+)?(E[+-]?\d+)?$/i.test(s) || !Number.isFinite(n) || n > 1_000_000) return { ok: false, code: 'NUMBER_FORMAT' };
      const r = Math.round(n * 1000) / 1000;
      return Math.abs(r - n) > 1e-9 ? { ok: false, code: 'NUMBER_DECIMALS', params: { max: 3 } } : { ok: true, value: r };
    }
    case 'money': {
      if (!/^\d+(\.\d+)?$/.test(s) && !/^\d+(\.\d+)?E[+-]?\d+$/i.test(s)) return { ok: false, code: 'MONEY_FORMAT' };
      const n = Number(s);
      const minor = Math.round(n * 10 ** currencyDecimals);
      const fraction = /\.(\d+)$/.exec(s)?.[1] ?? '';
      // More decimals than the currency has: refused ("150.000" in a currency without decimals is
      // a thousands separator) — except a spreadsheet float's tail (12.300000000000001).
      const floatTail = fraction.length >= 12 && Math.abs(minor / 10 ** currencyDecimals - n) < 1e-6;
      if (!Number.isFinite(n) || (fraction.length > currencyDecimals && !floatTail)) return { ok: false, code: 'MONEY_DECIMALS', params: { max: currencyDecimals } };
      if (minor > 1_000_000_000_000) return { ok: false, code: 'MONEY_FORMAT' };
      return { ok: true, value: minor };
    }
  }
}
