import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { flagFor } from '../../src/clinical/orders/orders.js';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Orders and results of diagnostic tests (FR-ORD-001…008, migration 0017): the catalog with LOINC codes, a doctor ordering
 * from a visit, the steps of an order, structured results judged against their reference range, an outside report as a PDF,
 * and the doctor marking a result as read. The database holds the same rules; the raw-SQL tests below prove it.
 */
describe('orders and results', () => {
  let h: Harness;
  let t: Tenant;
  const run = Date.now().toString(36);
  let seq = 0;
  const uniq = (p: string) => `${p}${run}${(seq++).toString(36)}`;

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const pdf = (tag: string, pad = 0) => Buffer.from(`%PDF-1.4\n% ${tag} ${'x'.repeat(pad)}\n%%EOF\n`);
  const upload = (id: string, file: Buffer, query = 'fileName=report.pdf', by: TestUser = t.doctor) =>
    h.as(by, { method: 'POST', url: `/v1/orders/${id}/attachments?${query}`, headers: { 'content-type': 'application/octet-stream' }, payload: file });
  /** Raw SQL as the APP role inside tenant A's context — what the database alone allows. */
  const sqlAsTenant = async (text: string, params: unknown[] = []) => {
    const c = appClient();
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
      const r = await c.query(text, params);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      await c.end();
    }
  };

  const newPatient = async (family = uniq('Orderly')) => {
    const r = await as(t.staff, 'POST', '/v1/patients', { givenName: 'Order', familyName: family, sex: 'female', dateOfBirth: '1984-03-04', duplicatesReviewed: true });
    expect(r.statusCode, r.body).toBe(201);
    return json(r);
  };
  /** A user with the Clinic Manager role: reads the audit trail but holds no clinical.read. */
  const makeManager = async (): Promise<TestUser> => {
    const email = `manager-${run}-${Math.random().toString(36).slice(2, 6)}@example.test`;
    const r = await as(t.admin, 'POST', '/v1/users', { email, displayName: `Manager ${run}`, roleIds: [t.roleIds.manager!] });
    expect(r.statusCode, r.body).toBe(201);
    const u: TestUser = { userId: json(r).user.id, email, password: json(r).temporaryPassword, roleKey: 'manager', cookie: '' };
    u.cookie = await h.login(t, u);
    const pw = `manager-Passphrase-${run}!`;
    expect((await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: pw })).statusCode).toBe(204);
    u.password = pw;
    return u;
  };
  const openVisit = async (patientId?: string) => {
    const pid = patientId ?? (await newPatient()).id;
    const e = await as(t.doctor, 'POST', '/v1/encounters', { patientId: pid });
    expect(e.statusCode, e.body).toBe(201);
    return { id: json(e).id as string, patientId: pid as string, rowVersion: json(e).rowVersion as number };
  };
  const signedVisit = async (patientId?: string) => {
    const v = await openVisit(patientId);
    await as(t.doctor, 'PATCH', `/v1/encounters/${v.id}`, { chiefComplaint: 'Fatigue', note: { objective: 'Pale', plan: 'Blood count' }, rowVersion: v.rowVersion });
    const dx = json(await as(t.doctor, 'POST', `/v1/encounters/${v.id}/diagnoses`, { display: 'Fatigue' }));
    const signed = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/finalize`, { rowVersion: dx.rowVersion });
    expect(signed.statusCode, signed.body).toBe(200);
    return v;
  };
  const makeTest = async (extra: Record<string, unknown> = {}) => {
    const r = await as(t.admin, 'POST', '/v1/diagnostic-tests', { code: uniq('T'), name: uniq('Test '), category: 'laboratory', analytes: [], ...extra });
    expect(r.statusCode, r.body).toBe(201);
    return json(r);
  };
  const hb = () =>
    makeTest({ name: uniq('Haemoglobin '), loincCode: '718-7', analytes: [{ name: 'Haemoglobin', loincCode: '718-7', unit: 'g/dL', refLow: 12, refHigh: 16 }] });
  const order = async (encounterId: string, testIds: string[], extra: Record<string, unknown> = {}, by: TestUser = t.doctor) => {
    const r = await as(by, 'POST', `/v1/encounters/${encounterId}/orders`, { testIds, ...extra });
    expect(r.statusCode, r.body).toBe(201);
    return json(r) as unknown as Record<string, any>[];
  };
  const view = async (id: string) => json(await as(t.doctor, 'GET', `/v1/orders/${id}`));
  const result = (id: string, lines: unknown[], by: TestUser = t.doctor) => as(by, 'POST', `/v1/orders/${id}/results`, { lines });

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
  });
  afterAll(() => h.close());

  // ---- the flag --------------------------------------------------------------------------------

  it('flagFor: a number is judged against its range, the limits themselves are normal, anything else is as reported', () => {
    expect(flagFor(10.5, 12, 16, undefined)).toBe('low');
    expect(flagFor(17, 12, 16, undefined)).toBe('high');
    expect(flagFor(12, 12, 16, undefined)).toBe('normal');
    expect(flagFor(16, 12, 16, undefined)).toBe('normal');
    expect(flagFor(5, null, 16, undefined)).toBe('normal'); // one-sided range
    expect(flagFor(20, null, 16, undefined)).toBe('high');
    expect(flagFor(1, 2, null, undefined)).toBe('low');
    // The range wins over what the reporter says about a number.
    expect(flagFor(14, 12, 16, true)).toBe('normal');
    expect(flagFor(null, 12, 16, true)).toBe('abnormal');
    expect(flagFor(null, null, null, false)).toBe('normal');
    expect(flagFor(null, null, null, undefined)).toBeNull();
    expect(flagFor(7, null, null, undefined)).toBeNull(); // a number with no range to judge by
  });

  // ---- the catalog (FR-ORD-002, 005) -----------------------------------------------------------

  describe('catalog', () => {
    it('keeps a test with its LOINC code and measures; a clinician reads it, only a catalog manager changes it', async () => {
      const code = uniq('CBC');
      const made = await as(t.admin, 'POST', '/v1/diagnostic-tests', { code, name: `Complete blood count ${code}`, category: 'laboratory', loincCode: '58410-2', analytes: [{ name: 'Haemoglobin', loincCode: '718-7', unit: 'g/dL', refLow: 12, refHigh: 16 }, { name: 'Platelets', loincCode: '777-3', unit: '10*3/uL', refLow: 150, refHigh: 400 }] });
      expect(made.statusCode, made.body).toBe(201);
      const test = json(made);
      expect(test.loincCode).toBe('58410-2');
      expect(test.analytes.map((a: any) => [a.name, a.refLow, a.refHigh, a.unit])).toEqual([['Haemoglobin', 12, 16, 'g/dL'], ['Platelets', 150, 400, '10*3/uL']]);

      const list = json(await as(t.doctor, 'GET', `/v1/diagnostic-tests?q=${encodeURIComponent(code)}`)) as unknown as Record<string, any>[];
      expect(list.map((x) => x.id)).toEqual([test.id]);
      expect((await as(t.doctor, 'GET', `/v1/diagnostic-tests/${test.id}`)).statusCode).toBe(200);
      for (const [method, url, payload] of [['POST', '/v1/diagnostic-tests', { code: uniq('N'), name: 'No', category: 'laboratory' }], ['PATCH', `/v1/diagnostic-tests/${test.id}`, { name: 'No' }], ['POST', '/v1/partner-labs', { name: 'No lab' }]] as const) {
        expect((await as(t.doctor, method, url, payload)).statusCode, `${method} ${url}`).toBe(403);
      }
      expect((await as(t.staff, 'GET', '/v1/diagnostic-tests')).statusCode).toBe(403);
    });

    it('accepts a LOINC code of up to seven digits before the hyphen, finds a test by its code, and refuses a NUL in what is typed', async () => {
      const code = `ZQ${run}${seq++}`;
      const ok = await as(t.admin, 'POST', '/v1/diagnostic-tests', { code, name: 'Plain name', category: 'laboratory', loincCode: '1234567-8', analytes: [{ name: 'x', loincCode: '1234567-8' }] });
      expect(ok.statusCode, ok.body).toBe(201);
      expect((await as(t.admin, 'POST', '/v1/diagnostic-tests', { code: uniq('L'), name: 'Too long', category: 'laboratory', loincCode: '12345678-9' })).statusCode).toBe(400);
      expect((json(await as(t.doctor, 'GET', `/v1/diagnostic-tests?q=${code.toLowerCase()}`)) as unknown as any[]).map((x) => x.id)).toEqual([json(ok).id]);
      expect((await as(t.doctor, 'GET', `/v1/diagnostic-tests?q=${encodeURIComponent('a\u0000b')}`)).statusCode).toBe(400);
      expect((await as(t.admin, 'POST', '/v1/diagnostic-tests', { code: uniq('N'), name: 'Nul\u0000name', category: 'laboratory' })).statusCode).toBe(400);
      expect((await as(t.admin, 'POST', '/v1/partner-labs', { name: `Nul\u0000${uniq('lab')}` })).statusCode).toBe(400);
    });

    it('refuses a code that is not a LOINC code, a range upside down, and a second test with the same code', async () => {
      const bad = await as(t.admin, 'POST', '/v1/diagnostic-tests', { code: uniq('B'), name: 'Bad', category: 'laboratory', loincCode: '12345678' });
      expect(bad.statusCode).toBe(400);
      const upside = await as(t.admin, 'POST', '/v1/diagnostic-tests', { code: uniq('B'), name: 'Bad', category: 'laboratory', analytes: [{ name: 'x', refLow: 9, refHigh: 3 }] });
      expect(upside.statusCode).toBe(400);
      const code = uniq('DUP');
      await makeTest({ code });
      const dup = await as(t.admin, 'POST', '/v1/diagnostic-tests', { code: code.toLowerCase(), name: 'Another', category: 'radiology' });
      expect(dup.statusCode).toBe(409);
      expect(json(dup).code).toBe('TEST_CODE_TAKEN');
    });

    it('updates: a measure with an id is changed, one without is added, one left out is switched off; a switched-off test cannot be ordered', async () => {
      const test = await hb();
      const a1 = test.analytes[0];
      const up = await as(t.admin, 'PATCH', `/v1/diagnostic-tests/${test.id}`, { analytes: [{ id: a1.id, name: 'Hb', unit: 'g/dL', refLow: 13, refHigh: 17 }, { name: 'MCV', unit: 'fL', refLow: 80, refHigh: 100 }] });
      expect(up.statusCode, up.body).toBe(200);
      expect(json(up).analytes.map((a: any) => [a.name, a.refLow, a.active])).toEqual([['Hb', 13, true], ['MCV', 80, true]]);
      const dropped = json(await as(t.admin, 'PATCH', `/v1/diagnostic-tests/${test.id}`, { analytes: [{ id: a1.id, name: 'Hb', refLow: 13, refHigh: 17 }] }));
      expect(dropped.analytes.filter((a: any) => a.active).map((a: any) => a.name)).toEqual(['Hb']);
      // A measure of another test is not this test's.
      const other = await hb();
      const foreign = await as(t.admin, 'PATCH', `/v1/diagnostic-tests/${test.id}`, { analytes: [{ id: other.analytes[0].id, name: 'x' }] });
      expect(foreign.statusCode).toBe(400);
      expect(json(foreign).code).toBe('ANALYTE_INVALID');

      expect((await as(t.admin, 'PATCH', `/v1/diagnostic-tests/${test.id}`, { active: false })).statusCode).toBe(200);
      const v = await openVisit();
      const refused = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id] });
      expect(refused.statusCode).toBe(400);
      expect(json(refused).code).toBe('TEST_INVALID');
      // Hidden from a clinician's list, shown to the manager who asks for all.
      expect((json(await as(t.doctor, 'GET', `/v1/diagnostic-tests?q=${encodeURIComponent(test.name)}&all=true`)) as unknown as any[]).length).toBe(0);
      expect((json(await as(t.admin, 'GET', `/v1/diagnostic-tests?q=${encodeURIComponent(test.name)}&all=true`)) as unknown as any[]).length).toBe(1);
    });

    it('partner labs: a name once, switched off rather than deleted, and an order cannot go to a switched-off lab', async () => {
      const name = uniq('Lab ');
      const lab = await as(t.admin, 'POST', '/v1/partner-labs', { name, contact: 'lab@example.test' });
      expect(lab.statusCode, lab.body).toBe(201);
      const dup = await as(t.admin, 'POST', '/v1/partner-labs', { name: name.toUpperCase() });
      expect(dup.statusCode).toBe(409);
      expect(json(dup).code).toBe('LAB_NAME_TAKEN');
      const test = await makeTest();
      const v = await openVisit();
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id], destination: 'partner', partnerLabId: json(lab).id })).statusCode).toBe(201);
      expect((await as(t.admin, 'PATCH', `/v1/partner-labs/${json(lab).id}`, { active: false })).statusCode).toBe(200);
      const refused = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id], destination: 'partner', partnerLabId: json(lab).id });
      expect(refused.statusCode).toBe(400);
      expect(json(refused).code).toBe('LAB_INVALID');
      expect((json(await as(t.doctor, 'GET', '/v1/partner-labs')) as unknown as any[]).some((l) => l.id === json(lab).id)).toBe(false);
    });
  });

  // ---- ordering (FR-ORD-001, 003) --------------------------------------------------------------

  describe('ordering', () => {
    it('one order per test, numbered, to the clinic or a partner lab; the snapshot keeps what was ordered', async () => {
      const [a, b] = [await hb(), await makeTest({ category: 'radiology', name: uniq('Chest X-ray '), loincCode: '36643-5' })];
      const v = await openVisit();
      const made = await order(v.id, [a.id, b.id], { note: 'Fasting sample' });
      expect(made).toHaveLength(2);
      expect(made.map((o) => o.status)).toEqual(['ordered', 'ordered']);
      expect(made[0]!.number).toMatch(/^ORD-\d{6}$/);
      expect(new Set(made.map((o) => o.number)).size).toBe(2);
      expect(made.map((o) => o.category).sort()).toEqual(['laboratory', 'radiology']);
      expect(made.every((o) => o.destination === 'internal' && o.partnerLabName === null)).toBe(true);

      const lab = json(await as(t.admin, 'POST', '/v1/partner-labs', { name: uniq('Partner ') }));
      const partner = await order(v.id, [a.id], { destination: 'partner', partnerLabId: lab.id });
      expect(partner[0]!.destination).toBe('partner');
      expect(partner[0]!.partnerLabName).toBe(lab.name);

      // The catalog changes later; the order keeps its name, code and LOINC code.
      await as(t.admin, 'PATCH', `/v1/diagnostic-tests/${a.id}`, { name: 'Renamed later', loincCode: '789-8' });
      const d = await view(made[0]!.id);
      expect(d.order.testName).toBe(a.name);
      expect(d.order.testLoinc).toBe('718-7');
      expect(d.order.note).toBe('Fasting sample');
      expect(d.order.orderedByName).toBeTruthy();
      expect(d.patient.id).toBe(v.patientId);
      // An open order lists the measures a result is entered against.
      expect(d.analytes.map((x: any) => x.name)).toEqual(['Haemoglobin']);

      const forVisit = json(await as(t.doctor, 'GET', `/v1/encounters/${v.id}/orders`)) as unknown as any[];
      expect(forVisit.map((o) => o.id).sort()).toEqual([...made, ...partner].map((o) => o.id).sort());
    });

    it('also from a signed visit; not from a cancelled one; not the same test twice in one request; destination and lab go together', async () => {
      const test = await hb();
      const signed = await signedVisit();
      expect(await order(signed.id, [test.id])).toHaveLength(1);

      const gone = await openVisit();
      expect((await as(t.doctor, 'POST', `/v1/encounters/${gone!.id}/cancel`, { reason: 'Registered in error' })).statusCode).toBe(200);
      const refused = await as(t.doctor, 'POST', `/v1/encounters/${gone!.id}/orders`, { testIds: [test.id] });
      expect(refused.statusCode).toBe(409);
      expect(json(refused).code).toBe('ENCOUNTER_STATE');

      const v = await openVisit();
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id, test.id] })).statusCode).toBe(400);
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id], destination: 'partner' })).statusCode).toBe(400);
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id], partnerLabId: t.orders.labId })).statusCode).toBe(400);
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [] })).statusCode).toBe(400);
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [randomUUID()] })).statusCode).toBe(400);
      // Another clinic's test and lab are simply not there.
      const foreign = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [h.tenantB.orders.testId] });
      expect(foreign.statusCode).toBe(400);
      expect(json(foreign).code).toBe('TEST_INVALID');
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [t.orders.testId], destination: 'partner', partnerLabId: h.tenantB.orders.labId })).statusCode).toBe(400);
      expect((json(await as(t.doctor, 'GET', `/v1/encounters/${v.id}/orders`)) as unknown as any[]).length).toBe(0);
    });

    it('a visit with orders is not cancelled until its orders are; after that it is', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const blocked = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/cancel`, { reason: 'Registered in error' });
      expect(blocked.statusCode).toBe(409);
      expect(json(blocked).code).toBe('ENCOUNTER_HAS_ORDERS');
      expect((await as(t.doctor, 'POST', `/v1/orders/${o!.id}/cancel`, { reason: 'Ordered by mistake' })).statusCode).toBe(200);
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/cancel`, { reason: 'Registered in error' })).statusCode).toBe(200);
    });

    it('takes an upper-case id, and a NUL in a note or a reason is a 400, not a server error', async () => {
      const test = await hb();
      const v = await openVisit();
      const made = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id.toUpperCase()] });
      expect(made.statusCode, made.body).toBe(201);
      expect((await as(t.doctor, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [test.id], note: 'a\u0000b' })).statusCode).toBe(400);
      const [o] = await order(v.id, [test.id]);
      expect((await as(t.doctor, 'POST', `/v1/orders/${o!.id}/cancel`, { reason: 'bad\u0000reason' })).statusCode).toBe(400);
      expect((await result(o!.id, [{ name: 'x\u0000y', valueText: 'ok' }])).statusCode).toBe(400);
      expect((await result(o!.id, [{ name: 'x', valueText: 'o\u0000k' }])).statusCode).toBe(400);
      expect((await view(o!.id)).order.status).toBe('ordered');
    });

    it('a visit with a result is signed, never cancelled: the message says which rule, and an open order is told apart', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const open = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/cancel`, { reason: 'Registered in error' });
      expect(json(open).code).toBe('ENCOUNTER_HAS_ORDERS');
      await result(o!.id, [{ analyteId: test.analytes[0].id, valueNumeric: 14 }]);
      const resulted = await as(t.doctor, 'POST', `/v1/encounters/${v.id}/cancel`, { reason: 'Registered in error' });
      expect(resulted.statusCode).toBe(409);
      expect(json(resulted).code).toBe('ENCOUNTER_HAS_RESULTS');
    });

    it('needs the permission to write the record to order; reading needs the permission to read it', async () => {
      const v = await openVisit();
      expect((await as(t.staff, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [t.orders.testId] })).statusCode).toBe(403);
      expect((await as(t.cashier, 'POST', `/v1/encounters/${v.id}/orders`, { testIds: [t.orders.testId] })).statusCode).toBe(403);
      expect((await as(t.staff, 'GET', '/v1/orders')).statusCode).toBe(403);
      expect((await as(t.staff, 'GET', `/v1/orders/${t.orders.orderId}`)).statusCode).toBe(403);
      expect((await h.as(null, { method: 'GET', url: '/v1/orders' })).statusCode).toBe(401);
    });
  });

  // ---- steps and results (FR-ORD-004, 005, 006) ------------------------------------------------

  describe('steps and results', () => {
    it('ordered → in progress → resulted; each step says who and when; the flags follow the range', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const analyteId = test.analytes[0].id;

      const started = await as(t.doctor, 'POST', `/v1/orders/${o!.id}/start`);
      expect(started.statusCode, started.body).toBe(200);
      expect(json(started).status).toBe('in_progress');
      const again = await as(t.doctor, 'POST', `/v1/orders/${o!.id}/start`);
      expect(again.statusCode).toBe(409);
      expect(json(again).code).toBe('ORDER_STATE');

      const done = await result(o!.id, [{ analyteId, valueNumeric: 10.5 }]);
      expect(done.statusCode, done.body).toBe(200);
      expect(json(done)).toMatchObject({ status: 'resulted', lineCount: 1, flaggedCount: 1, unread: true });

      const d = await view(o!.id);
      expect(d.results).toHaveLength(1);
      expect(d.results[0]).toMatchObject({ name: 'Haemoglobin', loincCode: '718-7', valueNumeric: 10.5, unit: 'g/dL', refLow: 12, refHigh: 16, flag: 'low' });
      expect(d.order).toMatchObject({ status: 'resulted', inProgressByName: expect.any(String), resultedByName: expect.any(String), acknowledgedAt: null });
      expect(d.order.resultedAt).toBeTruthy();
      expect(d.analytes).toEqual([]); // nothing more to enter
    });

    it('judges every number by the stored range, whatever the client says; the limits are normal', async () => {
      const test = await makeTest({ analytes: [{ name: 'A', refLow: 12, refHigh: 16, unit: 'u' }, { name: 'B', refLow: 12, refHigh: 16 }, { name: 'C', refLow: 12, refHigh: 16 }, { name: 'D', refLow: 12, refHigh: 16 }, { name: 'E', refText: 'negative' }, { name: 'F' }] });
      const [A, B, C, D, E, F] = test.analytes.map((a: any) => a.id);
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      // `abnormal: false` on a low number does not make it normal.
      const done = await result(o!.id, [{ analyteId: A, valueNumeric: 12 }, { analyteId: B, valueNumeric: 16.0001, abnormal: false }, { analyteId: C, valueNumeric: 11.99 }, { analyteId: D, valueNumeric: 14, abnormal: true }, { analyteId: E, valueText: 'positive', abnormal: true }, { analyteId: F, valueText: 'seen' }]);
      expect(done.statusCode, done.body).toBe(200);
      const flags = Object.fromEntries((await view(o!.id)).results.map((r: any) => [r.name, r.flag]));
      expect(flags).toEqual({ A: 'normal', B: 'high', C: 'low', D: 'normal', E: 'abnormal', F: null });
      expect(json(done).flaggedCount).toBe(3);
    });

    it('a finding with no flag stated is stored unflagged — never "normal" by default', async () => {
      const xr = await makeTest({ category: 'radiology', name: uniq('Skull X-ray ') });
      const v = await openVisit();
      const [o] = await order(v.id, [xr.id]);
      const done = await result(o!.id, [{ name: 'Impression', valueText: 'Fracture of the left parietal bone' }]);
      expect(done.statusCode, done.body).toBe(200);
      expect((await view(o!.id)).results[0].flag).toBeNull();
      expect(json(done).flaggedCount).toBe(0);
    });

    it('answers a step with the true counts of the order', async () => {
      const test = await hb();
      const v = await openVisit();
      const [a, b] = [(await order(v.id, [test.id]))[0]!, (await order(v.id, [test.id]))[0]!];
      expect((await upload(a.id, pdf('before start'))).statusCode).toBe(201);
      expect(json(await as(t.doctor, 'POST', `/v1/orders/${a.id}/start`))).toMatchObject({ status: 'in_progress', reportCount: 1, lineCount: 0 });
      const done = await result(a.id, [{ analyteId: test.analytes[0].id, valueNumeric: 17 }]);
      expect(json(done)).toMatchObject({ status: 'resulted', lineCount: 1, flaggedCount: 1, reportCount: 1 });
      expect((await upload(b.id, pdf('before cancel'))).statusCode).toBe(201);
      expect(json(await as(t.doctor, 'POST', `/v1/orders/${b.id}/cancel`, { reason: 'Ordered by mistake' }))).toMatchObject({ status: 'cancelled', reportCount: 1 });
    });

    it('a line that is not one of the test’s measures carries its own name (a radiology finding)', async () => {
      const xr = await makeTest({ category: 'radiology', name: uniq('Chest X-ray ') });
      const v = await openVisit();
      const [o] = await order(v.id, [xr.id]);
      const done = await result(o!.id, [{ name: 'Impression', valueText: 'Right lower lobe consolidation', abnormal: true }, { name: 'Heart size', valueText: 'Normal', abnormal: false }]);
      expect(done.statusCode, done.body).toBe(200);
      const d = await view(o!.id);
      expect(d.results.map((r: any) => [r.name, r.flag])).toEqual([['Impression', 'abnormal'], ['Heart size', 'normal']]);
      expect(json(done).flaggedCount).toBe(1);
    });

    it('refuses a malformed result: no value, no name, a foreign or repeated measure, no lines at all', async () => {
      const test = await hb();
      const other = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const analyteId = test.analytes[0].id;
      expect((await result(o!.id, [{ analyteId }])).statusCode).toBe(400); // neither number nor text
      expect((await result(o!.id, [{ valueNumeric: 3 }])).statusCode).toBe(400); // no measure, no name
      expect((await result(o!.id, [{ analyteId, valueNumeric: 1e12 }])).statusCode).toBe(400);
      expect((await result(o!.id, [{ analyteId, valueNumeric: 1 }, { analyteId, valueNumeric: 2 }])).statusCode).toBe(400);
      const foreign = await result(o!.id, [{ analyteId: other.analytes[0].id, valueNumeric: 1 }]);
      expect(foreign.statusCode).toBe(400);
      expect(json(foreign).code).toBe('ANALYTE_INVALID');
      const empty = await result(o!.id, []);
      expect(empty.statusCode).toBe(400);
      expect(json(empty).code).toBe('RESULT_EMPTY');
      // Nothing of the above was kept: the order is still open and empty.
      const d = await view(o!.id);
      expect(d.order.status).toBe('ordered');
      expect(d.results).toEqual([]);
    });

    it('a resulted order takes no second result and is not cancelled; a cancelled one takes nothing', async () => {
      const test = await hb();
      const v = await openVisit();
      const [done] = await order(v.id, [test.id]);
      const [gone] = await order(v.id, [test.id]);
      const analyteId = test.analytes[0].id;
      expect((await result(done!.id, [{ analyteId, valueNumeric: 14 }])).statusCode).toBe(200);
      for (const call of [result(done!.id, [{ analyteId, valueNumeric: 15 }]), as(t.doctor, 'POST', `/v1/orders/${done!.id}/cancel`, { reason: 'Changed my mind' }), as(t.doctor, 'POST', `/v1/orders/${done!.id}/start`)]) {
        const r = await call;
        expect(r.statusCode).toBe(409);
        expect(json(r).code).toBe('ORDER_STATE');
      }
      expect((await view(done!.id)).results).toHaveLength(1);

      expect((await as(t.doctor, 'POST', `/v1/orders/${gone!.id}/cancel`, { reason: 'ab' })).statusCode).toBe(400); // a reason is more than two letters
      const cancelled = await as(t.doctor, 'POST', `/v1/orders/${gone!.id}/cancel`, { reason: 'Ordered on the wrong patient' });
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      const d = await view(gone!.id);
      expect(d.order).toMatchObject({ status: 'cancelled', cancelReason: 'Ordered on the wrong patient', cancelledByName: expect.any(String) });
      for (const call of [result(gone!.id, [{ analyteId, valueNumeric: 14 }]), as(t.doctor, 'POST', `/v1/orders/${gone!.id}/start`), as(t.doctor, 'POST', `/v1/orders/${gone!.id}/cancel`, { reason: 'Again please' }), as(t.doctor, 'POST', `/v1/orders/${gone!.id}/acknowledge`), upload(gone!.id, pdf('late'))]) {
        expect((await call).statusCode).toBe(409);
      }
    });
  });

  // ---- marked as read (FR-ORD-008) -------------------------------------------------------------

  describe('marked as read', () => {
    it('the doctor marks a result as read: who and when are kept, once; it leaves the unread list', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const before = json(await as(t.doctor, 'GET', `/v1/orders?unread=true&patientId=${v.patientId}`));
      expect(before.rows).toHaveLength(0);

      // Not before there is a result.
      const early = await as(t.doctor, 'POST', `/v1/orders/${o!.id}/acknowledge`);
      expect(early.statusCode).toBe(409);
      expect(json(early).code).toBe('ORDER_STATE');

      await result(o!.id, [{ analyteId: test.analytes[0].id, valueNumeric: 18 }]);
      const unread = json(await as(t.doctor, 'GET', `/v1/orders?unread=true&patientId=${v.patientId}`));
      expect(unread.rows.map((r: any) => r.id)).toEqual([o!.id]);
      expect(unread.rows[0]).toMatchObject({ unread: true, flaggedCount: 1 });
      expect(unread.unreadTotal).toBeGreaterThanOrEqual(1);

      const read = await as(t.doctor, 'POST', `/v1/orders/${o!.id}/acknowledge`);
      expect(read.statusCode, read.body).toBe(200);
      expect(json(read)).toMatchObject({ unread: false, acknowledgedAt: expect.any(String) });
      const d = await view(o!.id);
      expect(d.order.acknowledgedByName).toBeTruthy();
      expect(d.order.acknowledgedAt).toBeTruthy();

      const twice = await as(t.doctor, 'POST', `/v1/orders/${o!.id}/acknowledge`);
      expect(twice.statusCode).toBe(409);
      expect(json(twice).code).toBe('ALREADY_ACKNOWLEDGED');
      expect(json(await as(t.doctor, 'GET', `/v1/orders?unread=true&patientId=${v.patientId}`)).rows).toHaveLength(0);
      // The mark is in the trail: who, on which order.
      const trail = json(await as(t.admin, 'GET', `/v1/audit-events?action=order.acknowledged&limit=50`)) as unknown as any[];
      expect(trail.some((e) => e.resourceId === o!.id && e.actorUserId === t.doctor.userId)).toBe(true);
    });
  });

  // ---- the outside report (FR-ORD-007) ---------------------------------------------------------

  describe('outside report (PDF)', () => {
    it('attaches a PDF to the order, with the file kept as sent; downloaded as an attachment that is never trusted as a page', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const file = pdf(`report ${run}`, 2000);
      const up = await upload(o!.id, file, 'fileName=..%5C..%5Cetc%5Cna%C3%AFve%20%22lab%22.pdf');
      expect(up.statusCode, up.body).toBe(201);
      expect(json(up)).toMatchObject({ sizeBytes: file.length, sha256: createHash('sha256').update(file).digest('hex'), orderStatus: 'ordered' });
      expect(json(up).fileName).toBe('naïve lab.pdf'); // a path or a quote in the name never survives

      const d = await view(o!.id);
      expect(d.reports).toHaveLength(1);
      expect(d.order.reportCount).toBe(1);
      expect(d.reports[0].uploadedByName).toBeTruthy();

      const dl = await as(t.doctor, 'GET', `/v1/orders/${o!.id}/attachments/${d.reports[0].id}`);
      expect(dl.statusCode).toBe(200);
      expect(Buffer.compare(dl.rawPayload, file)).toBe(0);
      expect(dl.headers['content-type']).toBe('application/pdf');
      expect(String(dl.headers['content-disposition'])).toMatch(/^attachment; filename\*=UTF-8''/);
      expect(dl.headers['x-content-type-options']).toBe('nosniff');
      expect(String(dl.headers['content-security-policy'])).toContain('sandbox');
      expect(dl.headers['cache-control']).toBe('no-store');

      // The same report twice is refused; a report is only found under its own order.
      const dup = await upload(o!.id, file);
      expect(dup.statusCode).toBe(409);
      expect(json(dup).code).toBe('DUPLICATE_ATTACHMENT');
      const [other] = await order(v.id, [test.id]);
      expect((await as(t.doctor, 'GET', `/v1/orders/${other!.id}/attachments/${d.reports[0].id}`)).statusCode).toBe(404);
      expect((await as(t.doctor, 'GET', `/v1/orders/${o!.id}/attachments/${randomUUID()}`)).statusCode).toBe(404);
    });

    it('refuses what is not a PDF, what is empty, and what is too big', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const html = await upload(o!.id, Buffer.from('<html><script>alert(1)</script></html>'));
      expect(html.statusCode).toBe(400);
      expect(json(html).code).toBe('FILE_NOT_PDF');
      const renamed = await upload(o!.id, Buffer.from('MZ\x90\x00 not a pdf'), 'fileName=virus.pdf');
      expect(json(renamed).code).toBe('FILE_NOT_PDF');
      expect((await upload(o!.id, Buffer.alloc(0))).statusCode).toBe(400);
      const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024)]);
      const tooBig = await upload(o!.id, big);
      expect(tooBig.statusCode).toBe(400);
      expect(json(tooBig).code).toBe('FILE_TOO_LARGE');
      // As JSON instead of a file: not accepted.
      expect((await h.as(t.doctor, { method: 'POST', url: `/v1/orders/${o!.id}/attachments?fileName=x.pdf`, payload: { file: '%PDF-' } })).statusCode).toBeGreaterThanOrEqual(400);
      expect((await view(o!.id)).reports).toHaveLength(0);
    });

    it('with markResulted the report is the result: the order is resulted, unread, with no result lines; at most ten reports per order', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id], { destination: 'partner', partnerLabId: t.orders.labId });
      const up = await upload(o!.id, pdf('partner result'), 'fileName=partner.pdf&markResulted=true');
      expect(up.statusCode, up.body).toBe(201);
      expect(json(up).orderStatus).toBe('resulted');
      const d = await view(o!.id);
      expect(d.order).toMatchObject({ status: 'resulted', unread: true, lineCount: 0, reportCount: 1 });
      // A late second page of the same report may still be attached; the order stays resulted.
      expect(json(await upload(o!.id, pdf('page two'))).orderStatus).toBe('resulted');
      expect((await as(t.doctor, 'POST', `/v1/orders/${o!.id}/acknowledge`)).statusCode).toBe(200);

      const [p] = await order(v.id, [test.id]);
      for (let i = 0; i < 10; i++) expect((await upload(p!.id, pdf(`page ${i}`))).statusCode).toBe(201);
      const eleventh = await upload(p!.id, pdf('page 11'));
      expect(eleventh.statusCode).toBe(409);
      expect(json(eleventh).code).toBe('ATTACHMENT_LIMIT');
    });

    it('no report is attached after the result was marked as read — the doctor read it as it was', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      expect((await upload(o!.id, pdf('the report'), 'fileName=a.pdf&markResulted=true')).statusCode).toBe(201);
      expect((await as(t.doctor, 'POST', `/v1/orders/${o!.id}/acknowledge`)).statusCode).toBe(200);
      const late = await upload(o!.id, pdf('a late page'));
      expect(late.statusCode).toBe(409);
      expect(json(late).code).toBe('ORDER_STATE');
      expect(json(late).message).toMatch(/marked as read/);
      expect((await view(o!.id)).reports).toHaveLength(1);
      await expect(sqlAsTenant(`insert into diagnostic_attachment (organization_id, order_id, file_name, content_type, size_bytes, sha256, data, uploaded_by) values ($1, $2, 'late.pdf', 'application/pdf', 20, $3, $4, $5)`, [t.id, o!.id, createHash('sha256').update('late').digest('hex'), pdf('late'), t.doctor.userId])).rejects.toThrow(/marked as read/);
    });

    it('result lines may be left out when a report is already attached; not otherwise', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      expect(json(await result(o!.id, [])).code).toBe('RESULT_EMPTY');
      expect((await upload(o!.id, pdf('first'))).statusCode).toBe(201);
      const done = await result(o!.id, []);
      expect(done.statusCode, done.body).toBe(200);
      expect(json(done)).toMatchObject({ status: 'resulted' });
    });

    it('the audit trail names the file and its fingerprint, never its content or the values reported', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const secret = `SECRET-FINDING-${run}`;
      const file = pdf(secret);
      await upload(o!.id, file);
      await result(o!.id, [{ analyteId: test.analytes[0].id, valueNumeric: 13.37, valueText: secret }]);
      const att = (await view(o!.id)).reports[0];
      await as(t.doctor, 'GET', `/v1/orders/${o!.id}/attachments/${att.id}`);

      const events = async (action: string, category = 'change') => json(await as(t.admin, 'GET', `/v1/audit-events?category=${category}&action=${action}&limit=100`)) as unknown as any[];
      const attached = (await events('order.report_attached')).filter((e) => e.resourceId === o!.id);
      expect(attached).toHaveLength(1);
      expect(JSON.stringify(attached[0])).toContain(createHash('sha256').update(file).digest('hex'));
      const resulted = (await events('order.resulted')).filter((e) => e.resourceId === o!.id);
      expect(resulted).toHaveLength(1);
      for (const e of [...attached, ...resulted, ...(await events('order.report_downloaded', 'read')).filter((x) => x.resourceId === o!.id)]) {
        const text = JSON.stringify(e);
        expect(text).not.toContain(secret);
        expect(text).not.toContain('13.37');
        expect(text).not.toContain('%PDF');
      }
      expect((await events('order.report_downloaded', 'read')).some((e) => e.resourceId === o!.id)).toBe(true);
      expect((await events('order.created')).some((e) => e.resourceId === o!.id)).toBe(true);
    });
  });

  describe('audit trail', () => {
    it('a reader without clinical access (the manager) sees that an order changed, by whom and which fields — not the test, the reason or the file', async () => {
      const manager = await makeManager();
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id], { note: `Private note ${run}` });
      await as(t.doctor, 'POST', `/v1/orders/${o!.id}/cancel`, { reason: `Sensitive reason ${run}` });
      const rows = async (u: TestUser, action: string) => (json(await as(u, 'GET', `/v1/audit-events?action=${action}&limit=100`)) as unknown as any[]).filter((e) => e.resourceId === o!.id);

      const seenByManager = [...(await rows(manager, 'order.created')), ...(await rows(manager, 'order.cancelled'))];
      expect(seenByManager).toHaveLength(2);
      const text = JSON.stringify(seenByManager);
      expect(text).not.toContain(test.name);
      expect(text).not.toContain(`Sensitive reason ${run}`);
      expect(text).not.toContain(`Private note ${run}`);
      expect(seenByManager.every((e) => e.newValue?.redacted === true && e.actorUserId === t.doctor.userId)).toBe(true);

      // The administrator holds clinical.read: the values are there.
      const seenByAdmin = JSON.stringify(await rows(t.admin, 'order.cancelled'));
      expect(seenByAdmin).toContain(`Sensitive reason ${run}`);
    });
  });

  // ---- the worklist (FR-ORD-001, 004) ----------------------------------------------------------

  describe('worklist', () => {
    it('finds orders by patient, test, number, status, category and unread; unread results come first; it pages', async () => {
      const family = uniq('Worklist');
      const pt = await newPatient(family);
      const lab = await hb();
      const xr = await makeTest({ category: 'radiology', name: uniq('Wrist X-ray ') });
      const v = await openVisit(pt.id);
      const [o1, o2] = await order(v.id, [lab.id, xr.id]);
      const [o3] = await order(v.id, [lab.id]);
      await result(o3!.id, [{ analyteId: lab.analytes[0].id, valueNumeric: 14 }]);
      await as(t.doctor, 'POST', `/v1/orders/${o2!.id}/cancel`, { reason: 'Patient declined' });
      await as(t.doctor, 'POST', `/v1/orders/${o1!.id}/start`);

      const get = async (q: string) => json(await as(t.doctor, 'GET', `/v1/orders?${q}`));
      const byName = await get(`q=${encodeURIComponent(family)}`);
      expect(byName.total).toBe(3);
      expect(byName.rows[0].id).toBe(o3!.id); // unread result first
      expect(byName.rows[0]).toMatchObject({ patientName: expect.stringContaining(family), mrn: pt.mrn, orderedByName: expect.any(String), unread: true });
      expect((await get(`q=${encodeURIComponent(xr.name)}`)).rows.map((r: any) => r.id)).toEqual([o2!.id]);
      expect((await get(`q=${o1!.number}`)).rows.map((r: any) => r.id)).toContain(o1!.id);
      expect((await get(`patientId=${pt.id}&status=ordered,in_progress`)).rows.map((r: any) => r.id)).toEqual([o1!.id]);
      expect((await get(`patientId=${pt.id}&status=cancelled`)).rows.map((r: any) => r.id)).toEqual([o2!.id]);
      expect((await get(`patientId=${pt.id}&category=radiology`)).rows.map((r: any) => r.id)).toEqual([o2!.id]);
      expect((await get(`patientId=${pt.id}&unread=true`)).rows.map((r: any) => r.id)).toEqual([o3!.id]);
      expect((await get(`encounterId=${v.id}`)).total).toBe(3);
      const page = await get(`patientId=${pt.id}&pageSize=2&page=2`);
      expect(page).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(page.rows).toHaveLength(1);
      expect((await as(t.doctor, 'GET', '/v1/orders?status=bogus')).statusCode).toBe(400);
      expect((await as(t.doctor, 'GET', '/v1/orders?pageSize=500')).statusCode).toBe(400);
      expect((await as(t.doctor, 'GET', `/v1/orders?q=${encodeURIComponent('%_\\')}`)).statusCode).toBe(200); // wildcards are text
      // The visit lists them with their counts.
      const forVisit = json(await as(t.doctor, 'GET', `/v1/encounters/${v.id}/orders`)) as unknown as any[];
      expect(forVisit.find((o) => o.id === o3!.id)).toMatchObject({ lineCount: 1, flaggedCount: 0, reportCount: 0, unread: true });
    });

    it('never shows another clinic’s orders, and reading the list is recorded without the search text', async () => {
      const mark = h.tenantB.orders.resultedOrderId;
      // The search is fuzzy on names, so a marker one letter away from ours may find our own orders — never theirs.
      const all = json(await as(t.doctor, 'GET', `/v1/orders?pageSize=100&q=${encodeURIComponent(h.tenantB.marker)}`));
      const text = JSON.stringify(all);
      for (const secret of [h.tenantB.marker, mark, h.tenantB.orders.orderId, h.tenantB.orders.testId, h.tenantB.clinical.patientId, h.tenantB.clinical.signedEncounterId]) expect(text).not.toContain(secret);
      expect((await as(t.doctor, 'GET', `/v1/orders/${mark}`)).statusCode).toBe(404);
      expect((await as(t.doctor, 'POST', `/v1/orders/${mark}/acknowledge`)).statusCode).toBe(404);
      const needle = uniq('Needle');
      await as(t.doctor, 'GET', `/v1/orders?q=${needle}`);
      const trail = JSON.stringify(json(await as(t.admin, 'GET', '/v1/audit-events?category=read&action=order.worklist_viewed&limit=50')));
      expect(trail).toContain('order.worklist_viewed');
      expect(trail).not.toContain(needle);
    });
  });

  // ---- the database holds the same rules (migration 0017) --------------------------------------

  describe('database rules', () => {
    it('a result and a report are never edited or deleted; an order is never deleted', async () => {
      const { resultedOrderId, attachmentId, orderId } = t.orders;
      await expect(sqlAsTenant(`update diagnostic_result set value_text = 'edited' where order_id = $1`, [resultedOrderId])).rejects.toThrow(/permission denied/);
      await expect(sqlAsTenant(`delete from diagnostic_result where order_id = $1`, [resultedOrderId])).rejects.toThrow(/permission denied/);
      await expect(sqlAsTenant(`update diagnostic_attachment set file_name = 'edited.pdf' where id = $1`, [attachmentId])).rejects.toThrow(/permission denied/);
      await expect(sqlAsTenant(`delete from diagnostic_attachment where id = $1`, [attachmentId])).rejects.toThrow(/permission denied/);
      await expect(sqlAsTenant(`delete from diagnostic_order where id = $1`, [orderId])).rejects.toThrow(/permission denied/);
      await expect(sqlAsTenant(`delete from diagnostic_test where id = $1`, [t.orders.testId])).rejects.toThrow(/permission denied/);
    });

    it('what was ordered never changes; a resulted order is frozen but for the one mark of being read', async () => {
      await expect(sqlAsTenant(`update diagnostic_order set test_name = 'Something else' where id = $1`, [t.orders.orderId])).rejects.toThrow(/ORDER_LOCKED/);
      await expect(sqlAsTenant(`update diagnostic_order set patient_id = $2 where id = $1`, [t.orders.orderId, randomUUID()])).rejects.toThrow();
      await expect(sqlAsTenant(`update diagnostic_order set status = 'ordered' where id = $1`, [t.orders.resultedOrderId])).rejects.toThrow(/ORDER_/);
      await expect(sqlAsTenant(`update diagnostic_order set status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = 'late' where id = $1`, [t.orders.resultedOrderId, t.doctor.userId])).rejects.toThrow(/ORDER_/);
      await expect(sqlAsTenant(`update diagnostic_order set note = 'edited' where id = $1`, [t.orders.resultedOrderId])).rejects.toThrow(/ORDER_LOCKED/);
      // Only a result is marked as read, and with who and when.
      await expect(sqlAsTenant(`update diagnostic_order set acknowledged_at = now(), acknowledged_by = $2 where id = $1`, [t.orders.orderId, t.doctor.userId])).rejects.toThrow(/ORDER_STATE/);
    });

    it('a step is taken with its who and when; "resulted" needs a result line or a report', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      await expect(sqlAsTenant(`update diagnostic_order set status = 'in_progress' where id = $1`, [o!.id])).rejects.toThrow(/ORDER_STATE/);
      await expect(sqlAsTenant(`update diagnostic_order set status = 'resulted', resulted_at = now(), resulted_by = $2 where id = $1`, [o!.id, t.doctor.userId])).rejects.toThrow(/result line or an attached report/);
      await expect(sqlAsTenant(`update diagnostic_order set status = 'cancelled' where id = $1`, [o!.id])).rejects.toThrow(/ORDER_STATE/);
      await expect(sqlAsTenant(`update diagnostic_order set status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = 'x' where id = $1`, [o!.id, t.doctor.userId])).rejects.toThrow();
    });

    it('an order starts as ordered, for the patient and site of a visit that takes orders', async () => {
      const test = await hb();
      const v = await openVisit();
      const other = await openVisit();
      const base = `insert into diagnostic_order (organization_id, site_id, patient_id, encounter_id, test_id, number, category, test_code, test_name, destination, status, ordered_by)`;
      const sql = (status: string, patient: string, encounter: string) =>
        sqlAsTenant(`${base} select $1, e.site_id, $2, $3, $4, 'ORD-X-' || $5, 'laboratory', 'X', 'X', 'internal', $6, $7 from encounter e where e.id = $3`, [t.id, patient, encounter, test.id, randomUUID().slice(0, 8), status, t.doctor.userId]);
      await expect(sql('resulted', v.patientId, v.id)).rejects.toThrow(/an order starts as ordered/);
      await expect(sql('ordered', other.patientId, v.id)).rejects.toThrow(/belongs to the patient and the site of its visit/);
      expect((await sql('ordered', v.patientId, v.id)).rowCount).toBe(1);
      // A visit that was cancelled takes no orders, whatever the API says.
      expect((await as(t.doctor, 'POST', `/v1/encounters/${other.id}/cancel`, { reason: 'Registered in error' })).statusCode).toBe(200);
      await expect(sql('ordered', other.patientId, other.id)).rejects.toThrow(/ENCOUNTER_STATE/);
    });

    it('a result line belongs to an open order and to a measure of its test; a number outside the range is never "normal"', async () => {
      const test = await hb();
      const other = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const line = (analyte: string | null, value: number, flag: string | null, id = o!.id) =>
        sqlAsTenant(`insert into diagnostic_result (organization_id, order_id, analyte_id, name, value_numeric, ref_low, ref_high, flag, sort, created_by) values ($1, $2, $3, 'x', $4, 12, 16, $5, 0, $6)`, [t.id, id, analyte, value, flag, t.doctor.userId]);
      await expect(line(null, 3, 'normal')).rejects.toThrow(/check constraint/);
      await expect(line(null, 3, null)).rejects.toThrow(/check constraint/); // unflagged is no better than normal
      await expect(line(null, 20, null)).rejects.toThrow(/check constraint/);
      await expect(line(null, 20, 'low')).rejects.toThrow(/check constraint/);
      await expect(line(other.analytes[0].id, 14, 'normal')).rejects.toThrow(/measure of the ordered test/);
      expect((await line(null, 14, 'normal')).rowCount).toBe(1);
      // Once the order is resulted, a late line is refused too.
      await sqlAsTenant(`update diagnostic_order set status = 'resulted', resulted_at = now(), resulted_by = $2 where id = $1`, [o!.id, t.doctor.userId]);
      await expect(line(null, 14, 'normal')).rejects.toThrow(/while the order is open/);
      await expect(line(null, 14, 'normal', t.orders.resultedOrderId)).rejects.toThrow(/while the order is open/);
    });

    it('a report is a real PDF of a bounded size for an order that is not cancelled', async () => {
      const test = await hb();
      const v = await openVisit();
      const [o] = await order(v.id, [test.id]);
      const put = (data: Buffer, size = data.length) =>
        sqlAsTenant(`insert into diagnostic_attachment (organization_id, order_id, file_name, content_type, size_bytes, sha256, data, uploaded_by) values ($1, $2, 'r.pdf', 'application/pdf', $3, $4, $5, $6)`, [t.id, o!.id, size, createHash('sha256').update(data).digest('hex'), data, t.doctor.userId]);
      await expect(put(Buffer.from('<html>'))).rejects.toThrow(/check constraint/);
      await expect(put(pdf('lie'), 5)).rejects.toThrow(/check constraint/);
      await expect(put(Buffer.alloc(0))).rejects.toThrow(/check constraint/);
      expect((await put(pdf('ok'))).rowCount).toBe(1);
      await as(t.doctor, 'POST', `/v1/orders/${o!.id}/cancel`, { reason: 'Ordered by mistake' });
      await expect(put(pdf('late'))).rejects.toThrow(/not cancelled/);
    });

    it('without a tenant in the session nothing of the orders is visible', async () => {
      const c = appClient();
      await c.connect();
      try {
        for (const table of ['diagnostic_test', 'diagnostic_test_analyte', 'partner_lab', 'diagnostic_order', 'diagnostic_result', 'diagnostic_attachment']) {
          expect((await c.query(`select 1 from ${table} limit 1`)).rowCount, table).toBe(0);
        }
      } finally {
        await c.end();
      }
    });
  });
});
