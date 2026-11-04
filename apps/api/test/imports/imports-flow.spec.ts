import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { readXlsx } from '../../src/imports/tabular.js';
import { buildXlsx, zip } from '../../src/reports/xlsx.js';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';

/**
 * Master data import (FR-ADM-016): templates per kind of master data, a dry-run check with a
 * report of errors and warnings by row and column, an all-or-nothing commit of exactly the
 * file checked, warnings accepted explicitly, every record audited, and the import history.
 */
describe('master data import (FR-ADM-016)', () => {
  let h: Harness;
  let t: Tenant;
  let decimals = 2;
  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const csv = (lines: string[]) => Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8');
  const money = (major: number) => (decimals ? major.toFixed(decimals) : String(major));
  const minor = (major: number) => Math.round(major * 10 ** decimals);
  const check = (u: TestUser, entity: string, file: Buffer, name = `${entity}.csv`) =>
    h.as(u, { method: 'POST', url: `/v1/imports/${entity}/check?fileName=${encodeURIComponent(name)}`, headers: { 'content-type': 'application/octet-stream' }, payload: file });
  const commit = (u: TestUser, entity: string, file: Buffer, opts: { accept?: boolean; sha?: string; name?: string } = {}) =>
    h.as(u, { method: 'POST', url: `/v1/imports/${entity}?fileName=${encodeURIComponent(opts.name ?? `${entity}.csv`)}&sha256=${opts.sha ?? sha(file)}&acceptWarnings=${opts.accept ? 'true' : 'false'}`, headers: { 'content-type': 'application/octet-stream' }, payload: file });
  const ok = async (p: Promise<LightMyRequestResponse>, code = 200) => {
    const r = await p;
    expect(r.statusCode, r.body).toBe(code);
    return json(r);
  };
  const codes = (issues: { row: number | null; column: string | null; code: string }[]) => issues.map((i) => `${i.row}:${i.column}:${i.code}`);

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    decimals = (await ok(h.as(t.admin, { method: 'GET', url: '/v1/imports' }))).currencyDecimals;
  });

  it('lists what each role may import, with the columns; the patient file has a column per identifier type', async () => {
    const o = await ok(h.as(t.admin, { method: 'GET', url: '/v1/imports' }));
    expect(o.entities.map((e: { entity: string }) => e.entity)).toEqual(['patients', 'practitioners', 'services', 'tariffs', 'drugs', 'payers']);
    expect(o.entities.every((e: { allowed: boolean }) => e.allowed)).toBe(true);
    const patientCols = o.entities.find((e: { entity: string }) => e.entity === 'patients').columns.map((c: { key: string }) => c.key);
    expect(patientCols).toEqual(expect.arrayContaining(['given_name', 'date_of_birth', 'identifier.national_id', 'identifier.passport', 'identity_incomplete']));
    const ph = await ok(h.as(t.pharmacist, { method: 'GET', url: '/v1/imports' }));
    expect(ph.entities.filter((e: { allowed: boolean }) => e.allowed).map((e: { entity: string }) => e.entity)).toEqual(['drugs']);
    expect((await h.as(t.cashier, { method: 'GET', url: '/v1/imports' })).statusCode).toBe(403);
    expect((await check(t.pharmacist, 'payers', csv(['code,name,kind', 'X,Y,insurer']))).json()).toMatchObject({ code: 'IMPORT_FORBIDDEN' });
  });

  it('serves templates as CSV (UTF-8 with BOM) and .xlsx (a Data sheet and a Columns sheet that documents each column)', async () => {
    const c = await h.as(t.admin, { method: 'GET', url: '/v1/imports/payers/template?format=csv' });
    expect(c.statusCode).toBe(200);
    expect(c.headers['content-disposition']).toContain('ucms-import-payers.csv');
    expect(c.rawPayload.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(c.body.replace(/^\uFEFF/, '').trim()).toBe('code,name,kind,price_list,contact_name,phone,email,address,note');
    const x = await h.as(t.admin, { method: 'GET', url: '/v1/imports/patients/template?format=xlsx' });
    expect(x.headers['content-type']).toContain('spreadsheetml');
    const [head] = readXlsx(x.rawPayload);
    expect(head!.cells).toContain('identifier.national_id');
    expect((await h.as(t.admin, { method: 'GET', url: '/v1/imports/code_sets/template?format=csv' })).body.trim()).toBe('code,display');
  });

  it('checks a file into a report by row and column, writes nothing, and refuses to commit it', async () => {
    const m = t.marker;
    await ok(commit(t.admin, 'payers', csv(['code,name,kind', `PY-${m}-OLD,Old payer,insurer`])), 201);
    const bad = csv([
      'Code*, Name ,KIND,Price List,shoe size',
      `PY-${m}-1,Asuransi Satu,insurer,self_pay,42`,
      `PY-${m}-1,Duplicate,tpa,,`,
      `PY-${m}-OLD,Already here,corporate,,`,
      `bad code!,,charity,Not A Key,`,
    ]);
    const r = await ok(check(t.admin, 'payers', bad));
    expect(r).toMatchObject({ entity: 'payers', rows: 4, ready: false, sha256: sha(bad), format: 'csv' });
    expect(codes(r.errors)).toEqual(['3:code:DUPLICATE_IN_FILE', '4:code:ALREADY_EXISTS', '5:code:CODE_FORMAT', '5:name:REQUIRED', '5:kind:NOT_ALLOWED', '5:price_list:KEY_FORMAT']);
    expect(r.errors.find((e: { row: number }) => e.row === 3).params).toEqual({ otherRow: 2 });
    expect(codes(r.warnings)).toEqual(['null:null:COLUMNS_IGNORED']);
    const before = (await ok(h.as(t.admin, { method: 'GET', url: '/v1/billing/payers?all=true' }))).payers.length;
    const refused = await commit(t.admin, 'payers', bad, { accept: true });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'IMPORT_INVALID', report: { errorCount: 6 } });
    expect((await ok(h.as(t.admin, { method: 'GET', url: '/v1/billing/payers?all=true' }))).payers.length).toBe(before);
  });

  it('commits all or nothing the file that was checked; history and audit keep it; the same file again is flagged', async () => {
    const m = t.marker;
    const file = csv(['code,name,kind,price_list,email', `PY-${m}-A,Asuransi A,insurer,ins_a_${m.toLowerCase()},claims@a.example`, `PY-${m}-B,PT Karya,corporate,,`]);
    expect((await commit(t.admin, 'payers', file, { sha: 'a'.repeat(64) })).json()).toMatchObject({ code: 'IMPORT_FILE_CHANGED' });
    const done = await ok(commit(t.admin, 'payers', file, { name: 'C:\\fakepath\\payers-2026.csv' }), 201);
    expect(done).toMatchObject({ entity: 'payers', rows: 2, created: { payers: 2 } });
    const payers = (await ok(h.as(t.admin, { method: 'GET', url: '/v1/billing/payers?all=true' }))).payers as { code: string; kind: string; priceList: string; email: string | null }[];
    expect(payers.find((p) => p.code === `PY-${m}-A`)).toMatchObject({ kind: 'insurer', priceList: `ins_a_${m.toLowerCase()}`, email: 'claims@a.example' });
    expect(payers.find((p) => p.code === `PY-${m}-B`)).toMatchObject({ kind: 'corporate', priceList: 'self_pay' });
    const o = await ok(h.as(t.admin, { method: 'GET', url: '/v1/imports' }));
    expect(o.history[0]).toMatchObject({ id: done.importId, entity: 'payers', fileName: 'payers-2026.csv', fileSha256: sha(file), rowCount: 2, created: { payers: 2 } });
    const audit = (await ok(h.as(t.admin, { method: 'GET', url: `/v1/audit-events?action=billing.payer_created&limit=10` }))) as unknown as { metadata: { importId?: string } }[];
    expect(audit.filter((a) => a.metadata.importId === done.importId)).toHaveLength(2);
    expect((await ok(h.as(t.admin, { method: 'GET', url: `/v1/audit-events?action=data.imported&resourceId=${done.importId}` }))) as unknown as unknown[]).toHaveLength(1);
    const again = await ok(check(t.admin, 'payers', file));
    expect(codes(again.warnings)).toEqual(['null:null:ALREADY_IMPORTED']);
    expect(codes(again.errors)).toEqual(['2:code:ALREADY_EXISTS', '3:code:ALREADY_EXISTS']);
  });

  it('services with their self-pay price, then a price list per payer from the tariffs file', async () => {
    const m = t.marker;
    const bad = await ok(check(t.admin, 'services', csv(['code,name,category,tax_key,procedure_system,price', `SV-${m}-1,Visit,consultation,no_such_tax,,${money(10)}`, `SV-${m}-2,Dressing,procedure,,icd9cm,1.2.3.4.5`])));
    expect(codes(bad.errors)).toEqual(['2:tax_key:UNKNOWN_TAX', '3:price:MONEY_FORMAT', '3:procedure_code:PROCEDURE_PAIR']);
    const done = await ok(commit(t.admin, 'services', csv(['code,name,category,unit,add_to_every_encounter,price', `SV-${m}-1,Consultation ${m},consultation,visit,yes,${money(150)}`, `SV-${m}-2,Dressing ${m},procedure,,no,`])), 201);
    expect(done.created).toEqual({ services: 2, prices: 1 });
    const services = (await ok(h.as(t.admin, { method: 'GET', url: '/v1/billing/services?all=true' }))) as unknown as { code: string; priceMinor: number | null; addToEveryEncounter: boolean; id: string }[];
    const s1 = services.find((s) => s.code === `SV-${m}-1`)!;
    expect(s1).toMatchObject({ priceMinor: minor(150), addToEveryEncounter: true });
    expect(services.find((s) => s.code === `SV-${m}-2`)!.priceMinor).toBeNull();

    const list = `ins_a_${m.toLowerCase()}`;
    const tariffs = csv(['service_code,price_list,price', `sv-${m}-1,${list},${money(120)}`, `SV-${m}-2,,${money(25)}`, `SV-${m}-9,,${money(1)}`, `SV-${m}-1,${list},${money(1)}`, `SV-${m}-1,nobody_uses_this,${money(1)}`]);
    const tr = await ok(check(t.admin, 'tariffs', tariffs));
    expect(codes(tr.errors)).toEqual(['4:service_code:UNKNOWN_SERVICE', '5:service_code:DUPLICATE_IN_FILE']);
    expect(codes(tr.warnings)).toEqual(['6:price_list:PRICE_LIST_UNUSED']);
    const fixed = csv(['service_code,price_list,price', `sv-${m}-1,${list},${money(120)}`, `SV-${m}-2,,${money(25)}`]);
    expect((await ok(commit(t.admin, 'tariffs', fixed), 201)).created).toEqual({ prices: 2 });
    const onList = (await ok(h.as(t.admin, { method: 'GET', url: `/v1/billing/services?all=true&priceList=${list}` }))) as unknown as { code: string; priceMinor: number | null }[];
    expect(onList.find((s) => s.code === `SV-${m}-1`)!.priceMinor).toBe(minor(120));
    expect(services.length).toBeGreaterThan(0);
  });

  it('drugs: the catalog identity is unique; a pharmacist may import the catalog but not its prices', async () => {
    const m = t.marker;
    const file = csv(['name,strength,form,dispense_unit,item_type,min_stock,price', `Amoxi ${m},500 mg,capsule,capsule,drug,100,${money(2)}`, `amoxi ${m},500 MG,Capsule,capsule,,,`, `Gauze ${m},,,piece,consumable,12.5,`]);
    const r = await ok(check(t.pharmacist, 'drugs', file));
    expect(codes(r.errors)).toEqual(['null:price:CONFIG_PERMISSION', '3:name:DUPLICATE_IN_FILE']);
    // The tax of a drug decides what invoices charge too: configuration, not the pharmacy's.
    expect(codes((await ok(check(t.pharmacist, 'drugs', csv(['name,tax_key', `Taxed ${m},vat`])))).errors)).toEqual(['null:tax_key:CONFIG_PERMISSION', '2:tax_key:UNKNOWN_TAX']);
    expect((await ok(check(t.pharmacist, 'drugs', csv(['name,tax_key,price', `Untaxed ${m},,`])))).errors).toEqual([]);
    const noPrice = csv(['name,strength,form,dispense_unit,item_type,min_stock', `Amoxi ${m},500 mg,capsule,capsule,drug,100`, `Gauze ${m},,,piece,consumable,12.5`]);
    expect((await ok(commit(t.pharmacist, 'drugs', noPrice), 201)).created).toEqual({ drugs: 2, prices: 0 });
    const again = await ok(check(t.admin, 'drugs', csv(['name,strength,form,price', `AMOXI ${m},500 mg,capsule,${money(2)}`, `Ibu ${m},400 mg,tablet,${money(1)}`])));
    expect(codes(again.errors)).toEqual(['2:name:ALREADY_EXISTS']);
    expect((await ok(commit(t.admin, 'drugs', csv(['name,strength,form,price', `Ibu ${m},400 mg,tablet,${money(1)}`])), 201)).created).toEqual({ drugs: 1, prices: 1 });
    const meds = (await ok(h.as(t.pharmacist, { method: 'GET', url: `/v1/medications?q=${encodeURIComponent(m.toLowerCase())}&all=true` }))) as unknown as { name: string; itemType: string; minStock: number | null }[];
    expect(meds.find((x) => x.name === `Gauze ${m}`)).toMatchObject({ itemType: 'consumable', minStock: 12.5 });
  });

  it('practitioners: licences for existing user accounts, matched by e-mail', async () => {
    const file = csv(['email,profession,license_number,license_expires_on', `${t.doctor.email.toUpperCase()},physician,SIP-${t.marker}-NEW,2031-01-31`, `nobody-${t.marker}@example.test,nurse,,`, `${t.doctor.email},physician,,`]);
    const r = await ok(check(t.admin, 'practitioners', file));
    expect(codes(r.errors)).toEqual(['3:email:UNKNOWN_USER', '4:email:DUPLICATE_IN_FILE']);
    const done = await ok(commit(t.admin, 'practitioners', csv(['email,profession,license_number,license_expires_on', `${t.doctor.email},physician,SIP-${t.marker}-NEW,2031-01-31`])), 201);
    expect(done.created).toEqual({ practitioners: 1, updated: 1 });
    const list = (await ok(h.as(t.admin, { method: 'GET', url: '/v1/practitioners' }))) as unknown as { userId: string; licenseNumber: string | null; licenseExpiresOn: string | null }[];
    expect(list.find((p) => p.userId === t.doctor.userId)).toMatchObject({ licenseNumber: `SIP-${t.marker}-NEW`, licenseExpiresOn: '2031-01-31' });
    // A file without the licence columns changes the profession and keeps the licence on record.
    await ok(commit(t.admin, 'practitioners', csv(['email,profession', `${t.doctor.email},physician`])), 201);
    const after = (await ok(h.as(t.admin, { method: 'GET', url: '/v1/practitioners' }))) as unknown as typeof list;
    expect(after.find((p) => p.userId === t.doctor.userId)).toMatchObject({ licenseNumber: `SIP-${t.marker}-NEW`, licenseExpiresOn: '2031-01-31' });
    // Back to the licence the rest of the suite expects.
    await ok(h.as(t.admin, { method: 'PUT', url: `/v1/practitioners/${t.doctor.userId}`, payload: { profession: 'physician', licenseNumber: `LIC-${t.marker}`, licenseExpiresOn: '2099-12-31' } }));
  });

  it('patients from .xlsx: the clinic rules, identifiers unique, possible duplicates to accept, MRNs in file order', async () => {
    const m = t.marker;
    const header = ['given_name', 'family_name', 'sex', 'date_of_birth', 'phone', 'identifier.national_id', 'identity_incomplete', 'site_code'];
    const xlsx = (rows: (string | number | null)[][]) => buildXlsx([{ name: 'Data', rows: [header, ...rows] }], 2);
    const bad = xlsx([
      ['Ana', `Import${m}`, 'female', '1991-03-04', null, `NID-${m}`, null, null],
      [null, null, 'male', null, null, null, null, null],
      ['Budi', `Import${m}`, 'male', 33333, null, `nid ${m}-2`, null, 'NOPE'],
      ['Cici', `Import${m}`, 'f', '04/03/1991', null, `NID ${m}-2`, null, null],
    ]);
    const r = await ok(check(t.admin, 'patients', bad, 'patients.xlsx'));
    expect(r.format).toBe('xlsx');
    expect(codes(r.errors)).toEqual([
      '2:identifier.national_id:IDENTIFIER_TAKEN',
      '3:given_name:PATIENT_FIELD_REQUIRED',
      '3:date_of_birth:PATIENT_FIELD_REQUIRED',
      '4:site_code:UNKNOWN_SITE',
      '5:sex:NOT_ALLOWED',
      '5:date_of_birth:DATE_FORMAT',
      '5:identifier.national_id:DUPLICATE_IN_FILE',
    ]);
    expect(r.errors[0].params).toEqual({ mrn: expect.stringMatching(/^MRN-/) });

    const good = xlsx([
      ['Pat', `Patient${m}`, 'female', '1980-05-01', null, null, null, null],
      ['Dewi', `Import${m}`, 'female', 33333, '+62 812 0000 1111', `NIK-${m}-9`, 'no', 'MAIN'],
      [null, `Unknown${m}`, null, null, null, null, 'yes', null],
    ]);
    const checked = await ok(check(t.admin, 'patients', good, 'patients.xlsx'));
    expect(checked.errors).toEqual([]);
    expect(codes(checked.warnings)).toEqual(['2:null:POSSIBLE_DUPLICATE']);
    expect(checked.warnings[0].params).toMatchObject({ reason: 'name_and_birth_date' });
    expect((await commit(t.admin, 'patients', good, { name: 'patients.xlsx' })).json()).toMatchObject({ code: 'IMPORT_WARNINGS', report: { warningCount: 1 } });
    const done = await ok(commit(t.admin, 'patients', good, { name: 'patients.xlsx', accept: true }), 201);
    expect(done.created).toEqual({ patients: 3 });

    const search = async (q: string) => ((await ok(h.as(t.staff, { method: 'GET', url: `/v1/patients?q=${encodeURIComponent(q)}` }))) as unknown as { id: string; mrn: string; displayName: string; dateOfBirth: string | null; identityIncomplete: boolean }[]).filter((p) => p.displayName.includes(q));
    const found = await search(`Dewi Import${m}`);
    expect(found).toHaveLength(1);
    expect(await search(`Ana Import${m}`)).toHaveLength(0);
    expect(found[0]!.dateOfBirth).toBe(new Date(Date.UTC(1899, 11, 30) + 33333 * 86_400_000).toISOString().slice(0, 10));
    const dewi = await ok(h.as(t.staff, { method: 'GET', url: `/v1/patients/${found[0]!.id}` }));
    expect(dewi).toMatchObject({ identityIncomplete: false, identifiers: [{ type: 'national_id', value: `NIK-${m}-9` }] });
    const unknown = await search(`Unknown${m}`);
    expect(unknown[0]).toMatchObject({ identityIncomplete: true });
    expect(Number(unknown[0]!.mrn.slice(4))).toBe(Number(found[0]!.mrn.slice(4)) + 1);
    const audit = (await ok(h.as(t.admin, { method: 'GET', url: '/v1/audit-events?action=patient.created&limit=50' }))) as unknown as { metadata: { importId?: string; row?: number } }[];
    expect(audit.filter((a) => a.metadata.importId === done.importId).map((a) => a.metadata.row).sort()).toEqual([2, 3, 4]);
    // The register was read to find duplicates: the check is logged.
    expect(((await ok(h.as(t.admin, { method: 'GET', url: '/v1/audit-events?action=data.import_checked&limit=50' }))) as unknown as unknown[]).length).toBeGreaterThan(0);
  });

  it('refuses what is not a usable file before reading any row', async () => {
    const e = async (p: Promise<LightMyRequestResponse>, status: number) => {
      const r = await p;
      expect(r.statusCode, r.body).toBe(status);
      return r.json().code as string;
    };
    expect(await e(check(t.admin, 'payers', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2])), 400)).toBe('FILE_TYPE');
    expect(await e(check(t.admin, 'payers', Buffer.from('code,name,kind\nX,Caf\xe9,insurer\n', 'latin1')), 400)).toBe('FILE_ENCODING');
    expect(await e(check(t.admin, 'payers', csv(['name,kind', 'A,insurer'])), 400)).toBe('COLUMNS_MISSING');
    expect(await e(check(t.admin, 'payers', csv(['code,code,name,kind', 'A,A,B,insurer'])), 400)).toBe('COLUMNS_DUPLICATED');
    expect(await e(check(t.admin, 'payers', csv(['code,name,kind', ...Array.from({ length: 5001 }, (_, i) => `C${i},N,insurer`)])), 400)).toBe('TOO_MANY_ROWS');
    expect(await e(check(t.admin, 'payers', csv(['code,name,kind', 'A,"Asuransi, unclosed,insurer', 'B,Other,insurer'])), 400)).toBe('CSV_QUOTE');
    // A crafted workbook (tags never closed, a character reference out of range) is the file's problem, quickly.
    const started = Date.now();
    const crafted = zip([['xl/worksheets/sheet1.xml', Buffer.from(`<worksheet><sheetData>${'<row>'.repeat(200_000)}</sheetData></worksheet>`)]]);
    expect(await e(check(t.admin, 'payers', crafted, 'crafted.xlsx'), 400)).toBe('FILE_UNREADABLE');
    expect(Date.now() - started).toBeLessThan(3000);
    const badRef = zip([['xl/worksheets/sheet1.xml', Buffer.from('<worksheet><sheetData><row r="1"><c t="inlineStr"><is><t>code</t></is></c><c t="inlineStr"><is><t>name</t></is></c><c t="inlineStr"><is><t>kind</t></is></c></row><row r="2"><c t="inlineStr"><is><t>X&#99999999;</t></is></c><c t="inlineStr"><is><t>N</t></is></c><c t="inlineStr"><is><t>insurer</t></is></c></row></sheetData></worksheet>')]]);
    expect((await ok(check(t.admin, 'payers', badRef, 'ref.xlsx'))).errors.map((x: { code: string }) => x.code)).toEqual(['CODE_FORMAT']);
    expect(await e(h.as(t.admin, { method: 'POST', url: '/v1/imports/payers/check?fileName=x.csv', payload: { content: 'code,name' } }), 400)).toBe('FILE_EXPECTED');
    expect((await h.as(t.admin, { method: 'POST', url: '/v1/imports/payers/check?fileName=x.csv', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.alloc(11 * 1024 * 1024, 0x41) })).statusCode).toBe(413);
    expect((await h.as(t.admin, { method: 'POST', url: '/v1/imports/nothing/check?fileName=x.csv', headers: { 'content-type': 'application/octet-stream' }, payload: csv(['a']) })).statusCode).toBe(400);
  });
});
