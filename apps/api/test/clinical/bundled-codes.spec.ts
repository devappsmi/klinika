import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CODESETS_DIR, loadBundledCodeSets, parseCodeSetTsv, readManifest, setIndexNames } from '../../src/db/codesets.js';
import { getHarness, type Harness, type Tenant } from '../support/app.js';
import { appClient, migratorClient } from '../support/db.js';

/**
 * OD-05 / FR-CLN-011: diagnosis code sets bundled with UCMS (ICD-10 WHO 2019, ICD-10-CM),
 * shared by every clinic, read-only for the application, chosen per clinic by configuration.
 */
describe('code sets bundled with UCMS (OD-05, FR-CLN-011)', () => {
  let h: Harness;
  let t: Tenant;
  let b: Tenant;
  type Hit = { id: string; code: string; display: string; system: string; version: string; leaf: boolean | null; source: 'clinic' | 'bundled' };

  const json = (r: LightMyRequestResponse) => r.json() as any;
  const search = async (q: string, tenant: Tenant = t) => {
    const r = await h.as(tenant.doctor, { method: 'GET', url: `/v1/codes?kind=diagnosis&q=${encodeURIComponent(q)}&limit=50` });
    expect(r.statusCode, r.body).toBe(200);
    return json(r) as Hit[];
  };
  const setSets = async (value: string[]) => {
    const r = await h.as(t.admin, { method: 'PUT', url: '/v1/config/clinical.bundled_code_sets', payload: { value } });
    expect(r.statusCode, r.body).toBeLessThan(300);
  };
  const setConfig = async (key: string, value: unknown) => {
    const r = await h.as(t.admin, { method: 'PUT', url: `/v1/config/${key}`, payload: { value } });
    expect(r.statusCode, r.body).toBeLessThan(300);
  };
  const newEncounter = async (name: string) => {
    const p = json(await h.as(t.staff, { method: 'POST', url: '/v1/patients', payload: { givenName: name, familyName: `Codes ${t.marker}`, sex: 'female', dateOfBirth: '1975-02-03', duplicatesReviewed: true } }));
    return json(await h.as(t.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: p.id } }));
  };
  const migrate = async <T>(fn: (c: import('pg').Client) => Promise<T>) => {
    const mig = migratorClient();
    await mig.connect();
    try {
      return await fn(mig);
    } finally {
      await mig.end();
    }
  };

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    b = h.tenantB;
  });
  afterAll(() => h.close());

  it('every bundled set is loaded once, with its count, and a second load changes nothing', async () => {
    const mig = migratorClient();
    await mig.connect();
    try {
      const r = await mig.query<{ key: string; version: string; code_count: number; n: number; current: boolean }>(
        `select s.key, s.version, s.code_count, s.current, (select count(*)::int from system_code c where c.system_id = s.id) as n from system_code_system s order by s.key`,
      );
      expect(r.rows.map((x) => [x.key, x.version, x.current])).toEqual([
        ['icd10_cm', '2026-04', true],
        ['icd10_who', '2019', true],
        ['loinc_lab_orders', '2026-11', true],
      ]);
      for (const x of r.rows) expect(x.n, x.key).toBe(x.code_count);
      expect(r.rows.find((x) => x.key === 'icd10_who')!.n).toBeGreaterThan(12_000);
      expect(r.rows.find((x) => x.key === 'icd10_cm')!.n).toBeGreaterThan(95_000);
    } finally {
      await mig.end();
    }
    const again = await loadBundledCodeSets(process.env.TEST_MIGRATOR_DATABASE_URL!);
    expect(again).toEqual({ loaded: [], skipped: ['icd10_who@2019', 'icd10_cm@2026-04', 'loinc_lab_orders@2026-11'] });
  });

  it('a released set is never rewritten: different content under the same version aborts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ucms-codesets-'));
    try {
      const who = readManifest().find((s) => s.key === 'icd10_who')!;
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ sets: [who] }));
      writeFileSync(join(dir, who.file), gzipSync('A00\tCholera (rewritten)\t0\n'));
      await expect(loadBundledCodeSets(process.env.TEST_MIGRATOR_DATABASE_URL!, { dir })).rejects.toThrow(/modified after being loaded/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the bundled files are well formed (code, text, leaf; no duplicates)', () => {
    for (const s of readManifest()) {
      const codes = parseCodeSetTsv(gunzip(join(CODESETS_DIR, s.file)), s.key);
      expect(codes.length).toBeGreaterThan(1000);
    }
    expect(() => parseCodeSetTsv('A00\tCholera\t1\nA00\tTwice\t1\n')).toThrow(/twice/);
    expect(() => parseCodeSetTsv('A00\tCholera\n')).toThrow(/line 1/);
    expect(() => parseCodeSetTsv('A00\tCholera\tyes\n')).toThrow(/line 1/);
  });

  it('the application role can read the bundled sets but never change them', async () => {
    const c = appClient();
    await c.connect();
    try {
      expect((await c.query('select count(*)::int as n from system_code_system')).rows[0].n).toBe(3); // ICD-10 WHO, ICD-10-CM, LOINC lab orders
      for (const stmt of [
        `update system_code set display = 'pwned' where code = 'J06.9'`,
        `delete from system_code where code = 'J06.9'`,
        `insert into system_code_system (kind, key, name, version, publisher, licence, source_sha256) values ('diagnosis', 'fake', 'F', '1', 'X', 'X', repeat('0', 64))`,
        `update system_code_system set current = false`,
        `truncate system_code_favourite`,
      ]) {
        await expect(c.query(stmt), stmt).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      await c.end();
    }
  });

  it('the code-sets page lists both, ICD-10 WHO on by default', async () => {
    const r = await h.as(t.admin, { method: 'GET', url: '/v1/code-systems/bundled' });
    expect(r.statusCode, r.body).toBe(200);
    const sets = json(r) as { key: string; version: string; enabled: boolean; publisher: string; licence: string; codeCount: number }[];
    expect(sets.map((s) => [s.key, s.version, s.enabled])).toEqual(
      expect.arrayContaining([
        ['icd10_who', '2019', true],
        ['icd10_cm', '2026-04', false],
      ]),
    );
    expect(sets.find((s) => s.key === 'icd10_who')!.licence).toMatch(/WHO/);
  });

  it('search: by code (case and dot ignored), by words in any order, despite a typo', async () => {
    const exact = await search('J06.9');
    const j069 = exact.find((x) => x.source === 'bundled')!;
    expect(j069).toMatchObject({ code: 'J06.9', system: 'icd10_who', version: '2019', leaf: true, display: 'Acute upper respiratory infection, unspecified' });
    expect((await search('j069')).find((x) => x.source === 'bundled')!.id).toBe(j069.id);
    // A category, and the codes under it.
    const cat = (await search('J06')).filter((x) => x.source === 'bundled');
    expect(cat[0]).toMatchObject({ code: 'J06', leaf: false });
    expect(cat.map((x) => x.code)).toEqual(expect.arrayContaining(['J06.0', 'J06.8', 'J06.9']));
    expect((await search('respiratory upper acute')).map((x) => x.code)).toContain('J06.9');
    // ICD-10 2019 codes dengue as A97 (A90/A91 before the 2016 update).
    expect((await search('dengue')).map((x) => x.code)).toEqual(expect.arrayContaining(['A97', 'A97.0', 'A97.9']));
    expect((await search('tuberculsis')).some((x) => x.code.startsWith('A1'))).toBe(true);
    expect((await search('diabtes')).map((x) => x.code)).toEqual(expect.arrayContaining(['E10', 'E11']));
    expect((await search('hipertensi')).map((x) => x.code)).toContain('I10');
    // One or two characters: codes only.
    const a = await search('a');
    expect(a.length).toBe(50);
    expect(a.every((x) => x.code.toLowerCase().startsWith('a'))).toBe(true);
    // LIKE wildcards in the query are plain text: "%%%" would otherwise match everything.
    expect(await search('%%%')).toEqual([]);
    expect((await search('10-19%')).map((x) => x.code)).toContain('T31.1');
  });

  it('ICD-10-CM only when the clinic turns it on; turning a set off hides it from new codings', async () => {
    expect((await search('E11.65')).filter((x) => x.system === 'icd10_cm')).toEqual([]);
    await setSets(['icd10_who', 'icd10_cm']);
    // A code in both sets: the clinic's order of sets decides which comes first.
    expect((await search('J06.9')).filter((x) => x.source === 'bundled' && x.code === 'J06.9').map((x) => x.system)).toEqual(['icd10_who', 'icd10_cm']);
    await setSets(['icd10_cm', 'icd10_who']);
    expect((await search('J06.9')).filter((x) => x.source === 'bundled' && x.code === 'J06.9').map((x) => x.system)).toEqual(['icd10_cm', 'icd10_who']);
    const cm = (await search('E11.65')).find((x) => x.system === 'icd10_cm')!;
    expect(cm).toMatchObject({ code: 'E11.65', version: '2026-04', leaf: true });
    expect((await search('E11.65', b)).filter((x) => x.system === 'icd10_cm')).toEqual([]);

    const p = json(await h.as(t.staff, { method: 'POST', url: '/v1/patients', payload: { givenName: 'Bundled', familyName: `Codes ${t.marker}`, sex: 'female', dateOfBirth: '1970-01-01', duplicatesReviewed: true } }));
    const e = json(await h.as(t.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: p.id } }));
    const dx = await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/diagnoses`, payload: { codeId: cm.id } });
    expect(dx.statusCode, dx.body).toBe(201);
    expect(json(dx)).toMatchObject({ code: 'E11.65', codeSystem: 'icd10_cm@2026-04', display: cm.display, codeId: cm.id, systemCodeId: cm.id });

    await setSets(['icd10_who']);
    expect((await search('E11.65')).filter((x) => x.system === 'icd10_cm')).toEqual([]);
    const again = await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/diagnoses`, payload: { codeId: cm.id } });
    expect(again.statusCode).toBe(404);
    // What was recorded stays as it was.
    const view = json(await h.as(t.doctor, { method: 'GET', url: `/v1/encounters/${e.id}` }));
    expect(view.diagnoses).toEqual([expect.objectContaining({ codeId: cm.id, code: 'E11.65', codeSystem: 'icd10_cm@2026-04' })]);
    // Another clinic's choice is its own.
    expect((await h.as(b.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/diagnoses`, payload: { codeId: cm.id } })).statusCode).toBe(404);
  });

  it('a bundled code as a diagnosis, a favourite per practitioner and per clinic', async () => {
    const j069 = (await search('J06.9')).find((x) => x.source === 'bundled')!;
    const p = json(await h.as(t.staff, { method: 'POST', url: '/v1/patients', payload: { givenName: 'Fav', familyName: `Codes ${t.marker}`, sex: 'male', dateOfBirth: '1980-01-01', duplicatesReviewed: true } }));
    const e = json(await h.as(t.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: p.id } }));
    const dx = json(await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/diagnoses`, payload: { codeId: j069.id } }));
    expect(dx).toMatchObject({ code: 'J06.9', codeSystem: 'icd10_who@2019', rank: 'primary' });
    // A procedure cannot use a diagnosis code.
    expect((await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/procedures`, payload: { codeId: j069.id } })).statusCode).toBe(404);

    expect((await h.as(t.doctor, { method: 'PUT', url: `/v1/codes/favourites/${j069.id}` })).statusCode).toBe(200);
    const favs = json(await h.as(t.doctor, { method: 'GET', url: '/v1/codes/favourites?kind=diagnosis' })) as Hit[];
    expect(favs.filter((f) => f.source === 'bundled').map((f) => f.id)).toEqual([j069.id]);
    // The clinic's own favourite (from the harness) and the bundled one live side by side.
    await h.as(t.doctor, { method: 'PUT', url: `/v1/codes/favourites/${t.clinical.diagnosisCodeId}` });
    expect((json(await h.as(t.doctor, { method: 'GET', url: '/v1/codes/favourites?kind=diagnosis' })) as Hit[]).map((f) => f.source).sort()).toEqual(['bundled', 'clinic']);
    expect(json(await h.as(b.doctor, { method: 'GET', url: '/v1/codes/favourites?kind=diagnosis' }))).toEqual([]);
    // Turned off: the favourite is hidden, and can still be removed.
    await setSets([]);
    expect((json(await h.as(t.doctor, { method: 'GET', url: '/v1/codes/favourites?kind=diagnosis' })) as Hit[]).map((f) => f.source)).toEqual(['clinic']);
    expect((await h.as(t.doctor, { method: 'PUT', url: `/v1/codes/favourites/${j069.id}` })).statusCode).toBe(404);
    expect((await h.as(t.doctor, { method: 'DELETE', url: `/v1/codes/favourites/${j069.id}` })).statusCode).toBe(200);
    await setSets(['icd10_who']);
    expect((json(await h.as(t.doctor, { method: 'GET', url: '/v1/codes/favourites?kind=diagnosis' })) as Hit[]).map((f) => f.source)).toEqual(['clinic']);
  });

  it('a diagnosis points at the clinic code or the bundled code, never both (database rule)', async () => {
    const mig = migratorClient();
    await mig.connect();
    try {
      const [{ id: sc }] = (await mig.query<{ id: string }>(`select id from system_code where code = 'J06.9' limit 1`)).rows as [{ id: string }];
      const c = appClient();
      await c.connect();
      try {
        await c.query('BEGIN');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
        await expect(
          c.query(`update encounter_diagnosis set system_code_id = $1 where code_id is not null`, [sc]),
        ).rejects.toMatchObject({ code: expect.stringMatching(/^(23514|UC001)$/) });
        await c.query('ROLLBACK');
      } finally {
        await c.end();
      }
    } finally {
      await mig.end();
    }
  });

  it('a clinic cannot name its own code set like a bundled one', async () => {
    const r = await h.as(t.admin, { method: 'POST', url: '/v1/code-systems', payload: { kind: 'diagnosis', key: 'icd10_who', name: 'My ICD', version: '2019' } });
    expect(r.statusCode).toBe(400);
  });

  it('a correction keeps the codes already recorded, even from a set switched off since', async () => {
    const j069 = (await search('J06.9')).find((x) => x.source === 'bundled' && x.system === 'icd10_who')!;
    const e = await newEncounter('Correction');
    const u = json(await h.as(t.doctor, { method: 'PATCH', url: `/v1/encounters/${e.id}`, payload: { chiefComplaint: 'Cough', note: { objective: 'Pharynx red', plan: 'Fluids' }, rowVersion: e.rowVersion } }));
    expect(u.rowVersion).toBeGreaterThan(e.rowVersion);
    const dx = json(await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/diagnoses`, payload: { codeId: j069.id } }));
    const signed = await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/finalize`, payload: { rowVersion: dx.rowVersion } });
    expect(signed.statusCode, signed.body).toBe(200);
    await setConfig('regulatory.correction_window_hours', 24);
    await setSets([]);
    try {
      const fixed = await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/corrections`, payload: { reason: 'Plan detail', rowVersion: json(signed).rowVersion, changes: { note: { plan: 'Fluids, rest' } }, diagnoses: [{ codeId: j069.id }] } });
      expect(fixed.statusCode, fixed.body).toBe(200);
      const view = json(await h.as(t.doctor, { method: 'GET', url: `/v1/encounters/${e.id}` }));
      expect(view.diagnoses).toEqual([expect.objectContaining({ codeId: j069.id, code: 'J06.9', codeSystem: 'icd10_who@2019' })]);
      // A code that was not on the record still needs a set the clinic codes with.
      const e11 = await migrate(async (m) => (await m.query<{ id: string }>(`select c.id from system_code c join system_code_system s on s.id = c.system_id where s.key = 'icd10_who' and c.code = 'E11.9'`)).rows[0]!.id);
      const adds = await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/corrections`, payload: { reason: 'Add diabetes', rowVersion: json(fixed).rowVersion, changes: {}, diagnoses: [{ codeId: j069.id }, { codeId: e11 }] } });
      expect(adds.statusCode).toBe(404);
    } finally {
      await setSets(['icd10_who']);
      await setConfig('regulatory.correction_window_hours', 0);
    }
  });

  it('a new edition: favourites follow it, older codes stay usable, the description follows the manifest', async () => {
    const url = process.env.TEST_MIGRATOR_DATABASE_URL!;
    const real = readManifest();
    const who = real.find((x) => x.key === 'icd10_who')!;
    const old = (await search('J06.9')).find((x) => x.source === 'bundled' && x.system === 'icd10_who')!;
    expect((await h.as(t.doctor, { method: 'PUT', url: `/v1/codes/favourites/${old.id}` })).statusCode).toBe(200);
    const dir = mkdtempSync(join(tmpdir(), 'ucms-codesets-'));
    try {
      // 2019 with a new licence note (same content), and a "2099" edition made current.
      writeFileSync(join(dir, who.file), readFileSync(join(CODESETS_DIR, who.file)));
      writeFileSync(join(dir, 'icd10-who-2099.tsv.gz'), gzipSync('A00\tCholera (2099)\t1\nJ06.9\tAcute upper respiratory infection, unspecified (2099)\t1\n'));
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({ sets: [{ ...who, current: false, licence: 'Licensed by WHO (test).' }, { ...who, version: '2099', name: 'ICD-10 (WHO)', file: 'icd10-who-2099.tsv.gz', current: true }] }),
      );
      expect(await loadBundledCodeSets(url, { dir })).toEqual({ loaded: ['icd10_who@2099'], skipped: ['icd10_who@2019'] });
      expect(await migrate(async (m) => (await m.query(`select licence from system_code_system where key = 'icd10_who' and version = '2019'`)).rows[0].licence)).toBe('Licensed by WHO (test).');

      const fresh = (await search('J06.9')).find((x) => x.source === 'bundled' && x.system === 'icd10_who')!;
      expect(fresh).toMatchObject({ version: '2099', display: 'Acute upper respiratory infection, unspecified (2099)' });
      // The favourite now shows the current edition's code.
      const favs = () => h.as(t.doctor, { method: 'GET', url: '/v1/codes/favourites?kind=diagnosis' }).then((r) => (json(r) as Hit[]).filter((f) => f.source === 'bundled'));
      expect((await favs()).map((f) => [f.id, f.version])).toEqual([[fresh.id, '2099']]);
      // Starring the 2019 code (e.g. from an older diagnosis) maps to the current edition; no duplicate.
      const star = json(await h.as(t.doctor, { method: 'PUT', url: `/v1/codes/favourites/${old.id}` }));
      expect(star).toEqual({ codeId: fresh.id, favourite: true });
      expect(await favs()).toHaveLength(1);
      // A diagnosis may still be coded with the 2019 code (any edition of a set in use).
      const e = await newEncounter('Edition');
      const dx = json(await h.as(t.doctor, { method: 'POST', url: `/v1/encounters/${e.id}/diagnoses`, payload: { codeId: old.id } }));
      expect(dx).toMatchObject({ code: 'J06.9', codeSystem: 'icd10_who@2019', codeId: old.id });
      // Removing by either edition's id removes it.
      expect((await h.as(t.doctor, { method: 'DELETE', url: `/v1/codes/favourites/${old.id}` })).statusCode).toBe(200);
      expect(await favs()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      // Back to the real manifest: 2019 current, its licence note restored; then drop "2099".
      await loadBundledCodeSets(url);
      await migrate(async (m) => {
        const [{ id }] = (await m.query<{ id: string }>(`select id from system_code_system where key = 'icd10_who' and version = '2099'`)).rows as [{ id: string }];
        const n = setIndexNames(id);
        await m.query(`delete from system_code_favourite where system_code_id in (select id from system_code where system_id = $1)`, [id]);
        await m.query(`delete from system_code where system_id = $1`, [id]);
        await m.query(`delete from system_code_system where id = $1`, [id]);
        for (const ix of [n.words, n.near, n.code]) await m.query(`drop index if exists ${ix}`);
      });
    }
    expect(await migrate(async (m) => (await m.query(`select version, licence from system_code_system where key = 'icd10_who'`)).rows)).toEqual([{ version: '2019', licence: who.licence }]);
  });
});

const gunzip = (path: string) => gunzipSync(readFileSync(path)).toString('utf8');
