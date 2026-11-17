import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CODESETS_DIR, parseCodeSetTsv, readManifest } from '../../src/db/codesets.js';
import { getHarness, type Harness, type Tenant } from '../support/app.js';
import { migratorClient } from '../support/db.js';

/**
 * The LOINC Universal Lab Orders Value Set bundled with UCMS (migration 0018, kind `lab_order`): the commonly ordered
 * laboratory tests and panels, with LOINC's long common names, searched when a clinic builds its test catalog (FR-ORD-002).
 * The file is the one LOINC publishes (downloaded under its licence); the clinic's seed data is held to it.
 */
const ROOT = resolve(import.meta.dirname, '../../../..');
const KEY = 'loinc_lab_orders';

describe('LOINC lab orders (bundled code set)', () => {
  let h: Harness;
  let t: Tenant;
  const json = (r: { json(): unknown }) => r.json() as Record<string, any>;
  const search = (q: string, extra = '', as = () => t.doctor) => h.as(as(), { method: 'GET', url: `/v1/loinc/lab-orders?q=${encodeURIComponent(q)}${extra}` });
  const bundled = () => {
    const set = readManifest().find((s) => s.key === KEY)!;
    return { set, codes: parseCodeSetTsv(gunzipSync(readFileSync(join(CODESETS_DIR, set.file))).toString('utf8'), KEY) };
  };

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
  });
  afterAll(() => h.close());

  it('the bundled file is LOINC’s own list: every code a real LOINC code, names untouched, the licence notice in the manifest', () => {
    const { set, codes } = bundled();
    expect(set).toMatchObject({ kind: 'lab_order', current: true, version: '2026-11' });
    expect(set.licence).toMatch(/LOINC.*Regenstrief Institute.*loinc\.org\/license/s);
    expect(set.licence).toMatch(/registered United States trademark of Regenstrief Institute/);
    // The notice in NOTICE.md and the one served are the same words.
    expect(readFileSync(join(ROOT, 'NOTICE.md'), 'utf8')).toContain(set.licence.replace(' LOINC® is a registered', '\n\nLOINC® is a registered').split('\n\n')[0]!);
    expect(set.publisher).toMatch(/Regenstrief/);
    expect(codes.length).toBeGreaterThan(1500);
    for (const c of codes) {
      expect(c.code, c.code).toMatch(/^[0-9]{1,7}-[0-9]$/);
      expect(c.leaf).toBe(true); // everything in the value set can be ordered
    }
    const by = new Map(codes.map((c) => [c.code, c.display]));
    expect(by.get('718-7')).toBe('Hemoglobin [Mass/volume] in Blood');
    expect(by.get('58410-2')).toBe('CBC panel - Blood by Automated count');
    expect(by.get('24331-1')).toBe('Lipid 1996 panel - Serum or Plasma');
    expect(by.get('42176-8')).toBe('1,3 beta glucan [Mass/volume] in Serum'); // a name with a comma, as published
  });

  it('is loaded as a shared set of its own kind; it is not a set a clinic codes diagnoses with', async () => {
    const mig = migratorClient();
    await mig.connect();
    try {
      const r = await mig.query<{ kind: string; current: boolean; code_count: number; n: number }>(
        `select s.kind, s.current, s.code_count, (select count(*)::int from system_code c where c.system_id = s.id) as n from system_code_system s where s.key = $1`,
        [KEY],
      );
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0]).toMatchObject({ kind: 'lab_order', current: true });
      expect(r.rows[0]!.n).toBe(r.rows[0]!.code_count);
      expect(r.rows[0]!.n).toBe(bundled().codes.length);
    } finally {
      await mig.end();
    }
    // The code-sets page and the clinic's coding choice list ICD-10 sets only.
    const sets = json(await h.as(t.admin, { method: 'GET', url: '/v1/code-systems/bundled' })) as unknown as { key: string }[];
    expect(sets.map((s) => s.key)).not.toContain(KEY);
    const put = await h.as(t.admin, { method: 'PUT', url: '/v1/config/clinical.bundled_code_sets', payload: { value: ['icd10_who', KEY] } });
    expect(put.statusCode).toBe(400);
  });

  it('finds a test by its code or by words of its name; the exact code comes first', async () => {
    const byCode = await search('718-7');
    expect(byCode.statusCode, byCode.body).toBe(200);
    expect(json(byCode).rows[0]).toEqual({ code: '718-7', display: 'Hemoglobin [Mass/volume] in Blood' });
    expect(json(byCode).set).toMatchObject({ name: 'LOINC Universal Lab Orders Value Set', version: '2026-11' });
    expect(json(byCode).set.licence).toMatch(/Regenstrief Institute/); // the notice travels with the content

    const words = json(await search('hemoglobin blood')).rows as { code: string; display: string }[];
    expect(words.map((r) => r.code)).toContain('718-7');
    expect(words.every((r) => /hemoglobin/i.test(r.display) && /blood/i.test(r.display))).toBe(true);

    // Names starting with the text come before names that only contain it; case is ignored.
    const starting = json(await search('CBC')).rows as { code: string; display: string }[];
    expect(starting[0]!.display.toLowerCase().startsWith('cbc')).toBe(true);
    expect(starting.map((r) => r.code)).toContain('58410-2');
    expect(json(await search('glucose', '&limit=3')).rows).toHaveLength(3);
    expect(json(await search('zzzzqqqq')).rows).toEqual([]);
  });

  it('what is typed is text: % and _ match themselves, a NUL or too little is refused', async () => {
    expect(json(await search('%%')).rows).toEqual([]);
    expect(json(await search('1_')).rows).toEqual([]); // "_" is no wildcard: no name or code holds "1_"
    for (const bad of ['a', 'a\u0000b', ' ', 'x'.repeat(101)]) expect((await search(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    expect((await h.as(t.doctor, { method: 'GET', url: '/v1/loinc/lab-orders?q=glucose&limit=51' })).statusCode).toBe(400);
    // Without a text: only the set, with its licence notice (the catalog page shows it).
    const bare = await h.as(t.doctor, { method: 'GET', url: '/v1/loinc/lab-orders' });
    expect(bare.statusCode).toBe(200);
    expect(json(bare).rows).toEqual([]);
    expect(json(bare).set.licence).toMatch(/Regenstrief Institute/);
  });

  it('is for those who build the catalog or read the record; anyone signed in elsewhere is refused, anonymous too', async () => {
    expect((await search('glucose', '', () => t.admin)).statusCode).toBe(200);
    expect((await search('glucose', '', () => t.staff)).statusCode).toBe(403);
    expect((await search('glucose', '', () => t.cashier)).statusCode).toBe(403);
    expect((await h.as(null, { method: 'GET', url: '/v1/loinc/lab-orders?q=glucose' })).statusCode).toBe(401);
  });

  describe('the seed data', () => {
    it('every LOINC code of a laboratory test or measure is in the bundled set; the radiology codes are the ones to check by hand', async () => {
      const seed = (await import(join(ROOT, 'scripts/seed-master-data/data.mjs'))) as { DIAGNOSTIC_TESTS: { code: string; category: string; loincCode: string | null; analytes: { name: string; loincCode: string | null }[] }[] };
      const official = new Set(bundled().codes.map((c) => c.code));
      const notInSet: string[] = [];
      let lab = 0;
      for (const test of seed.DIAGNOSTIC_TESTS) {
        const codes = [test.loincCode, ...test.analytes.map((a) => a.loincCode)].filter((c): c is string => c !== null);
        for (const c of codes) {
          if (test.category === 'laboratory') {
            lab++;
            expect(official.has(c), `${test.code}: ${c} is not in the LOINC Universal Lab Orders Value Set`).toBe(true);
          } else if (!official.has(c)) notInSet.push(c);
        }
      }
      expect(lab).toBeGreaterThan(20);
      // LOINC's radiology codes are another file: not bundled, so not checkable here.
      expect(notInSet.sort()).toEqual(['11525-3', '24558-9', '36643-5']);
    });
  });

  describe('the build script', () => {
    it('turns LOINC’s CSV into the bundled format — sorted, comma and quote names intact — and refuses a file that is not LOINC’s', () => {
      const dir = mkdtempSync(join(tmpdir(), 'loinc-'));
      try {
        const csv = join(dir, 'in.csv');
        const run = (version = 'test') => execFileSync('node', [join(ROOT, 'scripts/build-loinc-lab-orders.mjs'), csv, version, dir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        writeFileSync(csv, '﻿"LOINC_NUM","LONG_COMMON_NAME","ORDER_OBS"\r\n"718-7","Hemoglobin [Mass/volume] in Blood","Both"\r\n"42176-8","1,3 beta glucan [Mass/volume] in Serum","Both"\r\n"1234567-8","A ""quoted""  name","Order"\r\n');
        expect(run()).toMatch(/3 codes/);
        const out = parseCodeSetTsv(gunzipSync(readFileSync(join(dir, 'loinc-lab-orders-test.tsv.gz'))).toString('utf8'));
        expect(out.map((c) => [c.code, c.display])).toEqual([
          ['1234567-8', 'A "quoted" name'],
          ['42176-8', '1,3 beta glucan [Mass/volume] in Serum'],
          ['718-7', 'Hemoglobin [Mass/volume] in Blood'],
        ]);
        for (const bad of ['"LOINC_NUM","LONG_COMMON_NAME","ORDER_OBS"\n"12345678-9","x","Both"\n', '"LOINC_NUM","LONG_COMMON_NAME","ORDER_OBS"\n"718-7","x","Both"\n"718-7","y","Both"\n', '"LOINC_NUM","LONG_COMMON_NAME","ORDER_OBS"\n"718-7","x","Observation"\n', '"CODE","NAME"\n"718-7","x"\n']) {
          writeFileSync(csv, bad);
          expect(() => run()).toThrow();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
