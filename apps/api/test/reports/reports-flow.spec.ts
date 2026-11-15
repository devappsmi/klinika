import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { migratorClient } from '../support/db.js';

/**
 * Dashboard, core reports and export over HTTP (migration 0012).
 *   FR-ADM-008 dashboard · FR-ADM-015 core reports · FR-ADM-009 export · FR-LAP-16 reproducible
 *
 * The figures that must be exact are made at the tenant's second site (BR2), where nothing else
 * happens; clinic-wide figures are checked against other views of the same data.
 */
describe('dashboard & core reports', () => {
  let h: Harness;
  let t: Tenant;
  let manager: TestUser;
  let br2 = '';
  let today = '';
  const run = Date.now().toString(36);
  let seq = 0;
  const uniq = () => `${run}${++seq}`;
  const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const ok = async (p: Promise<LightMyRequestResponse>, code = 200) => {
    const r = await p;
    expect(r.statusCode, r.body).toBe(code);
    return json(r);
  };
  const report = (u: TestUser, key: string, q: Record<string, string> = {}) => ok(as(u, 'GET', `/v1/reports/${key}?${new URLSearchParams(q)}`));
  const summary = (r: Record<string, any>) => Object.fromEntries((r.summary as { key: string; value: number }[]).map((s) => [s.key, s.value]));
  const table = (r: Record<string, any>, key: string) => (r.tables as { key: string; rows: Record<string, any>[]; totals?: Record<string, number> }[]).find((x) => x.key === key)!;

  /**
   * Moves recorded moments into the past — what a real clinic has and a test cannot wait for.
   * One migrator transaction with the tables' guards and row security off; no other session
   * ever sees them off.
   */
  const asMigrator = async (tables: string[], statements: [string, unknown[]][]) => {
    const c = migratorClient();
    await c.connect();
    try {
      await c.query('BEGIN');
      for (const tb of tables) await c.query(`ALTER TABLE ${tb} DISABLE TRIGGER USER; ALTER TABLE ${tb} NO FORCE ROW LEVEL SECURITY`);
      for (const [text, params] of statements) expect((await c.query(text, params)).rowCount).toBeGreaterThan(0);
      for (const tb of tables) await c.query(`ALTER TABLE ${tb} FORCE ROW LEVEL SECURITY; ALTER TABLE ${tb} ENABLE TRIGGER USER`);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      await c.end();
    }
  };
  const backdateFinalized = (invoiceId: string, days: number) =>
    asMigrator(['invoice'], [[`update invoice set finalized_at = finalized_at - make_interval(days => $2) where id = $1`, [invoiceId, days]]]);
  /** A visit started `startedDays` ago, signed (if it was) `signedDays` ago — with its signed version. */
  const backdateVisit = (encounterId: string, startedDays: number, signedDays = 0) =>
    asMigrator(['encounter', 'encounter_version'], [
      [`update encounter set started_at = started_at - make_interval(days => $2), finalized_at = finalized_at - make_interval(days => $3) where id = $1`, [encounterId, startedDays, signedDays]],
      ...(signedDays ? [[`update encounter_version set signed_at = signed_at - make_interval(days => $2) where encounter_id = $1`, [encounterId, signedDays]] as [string, unknown[]]] : []),
    ]);
  const newUser = async (roleKey: string, displayName: string, assignments?: { roleId: string; siteId: string | null }[]) => {
    const email = `${roleKey}-${uniq()}@example.test`;
    const created = await ok(as(t.admin, 'POST', '/v1/users', { email, displayName, ...(assignments ? { assignments } : { roleIds: [t.roleIds[roleKey]] }) }), 201);
    const u: TestUser = { userId: created.user.id, email, password: created.temporaryPassword, roleKey, cookie: '' };
    u.cookie = await h.login(t, u);
    const pw = `Figures-${t.marker}-${uniq()}-overview!`;
    const changed = await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: pw });
    expect(changed.statusCode, changed.body).toBe(204);
    u.password = pw;
    return u;
  };

  const service = async (category: string, priceMinor: number, taxKey?: string) => {
    const s = await ok(as(t.admin, 'POST', '/v1/billing/services', { code: `R${uniq()}`, name: `Report ${category} ${seq}`, category, ...(taxKey ? { taxKey } : {}) }), 201);
    await ok(as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor }), 201);
    return s as { id: string; code: string; name: string };
  };
  const familyName = `Reportable${run}`;
  let patientId = '';
  const invoiceAt = async (serviceIds: string[]) => {
    const inv = await ok(as(t.cashier, 'POST', '/v1/invoices', { patientId, siteId: br2 }), 201);
    for (const serviceId of serviceIds) await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/lines`, { serviceId }), 201);
    const v = await ok(as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
    await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/finalize`, { rowVersion: v.invoice.rowVersion }));
    return { id: inv.id as string, totalMinor: v.invoice.totalMinor as number };
  };
  const voidInvoice = (id: string) => ok(as(t.admin, 'POST', `/v1/invoices/${id}/void`, { reason: 'Report test void' }));
  const pay = (invoiceId: string, amountMinor: number) => ok(as(t.cashier, 'POST', `/v1/invoices/${invoiceId}/payments`, { amountMinor, method: 'cash', idempotencyKey: `r-${uniq()}` }), 201);

  /** A visit at BR2 by the doctor: signed with these diagnoses, or left open. */
  const visit = async (diagnoses: Record<string, unknown>[], sign: boolean) => {
    const e = await ok(as(t.doctor, 'POST', '/v1/encounters', { patientId, siteId: br2 }), 201);
    let rv = (await ok(as(t.doctor, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Report visit', note: { objective: 'Well', plan: 'Review' }, rowVersion: e.rowVersion }))).rowVersion as number;
    for (const d of diagnoses) rv = (await ok(as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, d), 201)).rowVersion as number;
    if (sign) await ok(as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: rv }));
    return e.id as string;
  };

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    today = (await ok(as(t.admin, 'GET', '/v1/dashboard'))).today;
    const sites = (await ok(as(t.admin, 'GET', '/v1/sites'))) as unknown as { id: string; code: string }[];
    br2 = sites.find((s) => s.code === 'BR2')!.id;
    // A manager: aggregate reports, no patient records.
    manager = await newUser('manager', `Manager ${t.marker}`);
    const r = await as(t.admin, 'PUT', '/v1/config/billing.tax_rates', { value: [{ key: 'vat', label: 'VAT 11%', ratePercent: 11, inclusive: false, active: true }] });
    expect(r.statusCode, r.body).toBeLessThan(300);
    patientId = (await ok(as(t.staff, 'POST', '/v1/patients', { givenName: 'Rita', familyName, sex: 'female', dateOfBirth: '1984-04-04', siteId: br2, duplicatesReviewed: true }), 201)).id;
  });
  afterAll(async () => {
    await as(t.admin, 'PUT', '/v1/config/billing.tax_rates', { value: [] });
  });

  describe('who sees which report (BRD §3.1)', () => {
    it('lists each caller\'s reports with the scope they see them in', async () => {
      const scopes = async (u: TestUser) => Object.fromEntries(((await ok(as(u, 'GET', '/v1/reports'))).reports as { key: string; scope: string }[]).map((r) => [r.key, r.scope]));
      const all = { visits: 'all', revenue: 'all', tax: 'all', receivables: 'all', diagnoses: 'all', stock: 'all', payments: 'all' };
      expect(await scopes(t.admin)).toEqual(all);
      expect(await scopes(manager)).toEqual(all);
      expect(await scopes(t.doctor)).toEqual({ visits: 'own', diagnoses: 'own' });
      expect(await scopes(t.cashier)).toEqual({ payments: 'own' });
      expect(await scopes(t.pharmacist)).toEqual({ stock: 'all' });
      expect((await as(t.staff, 'GET', '/v1/reports')).statusCode).toBe(403);
    });

    it('refuses a report outside the caller\'s role, an unknown one, and a bad period', async () => {
      expect((await as(t.doctor, 'GET', '/v1/reports/revenue')).statusCode).toBe(403);
      expect((await as(t.cashier, 'GET', '/v1/reports/visits')).statusCode).toBe(403);
      expect((await as(t.pharmacist, 'GET', '/v1/reports/payments/export')).statusCode).toBe(403);
      expect((await as(t.admin, 'GET', '/v1/reports/salaries')).statusCode).toBe(404);
      expect(json(await as(t.admin, 'GET', `/v1/reports/visits?from=${today}&to=${day(-1)}`))).toMatchObject({ code: 'PERIOD_INVALID' });
      expect(json(await as(t.admin, 'GET', `/v1/reports/visits?from=${day(-400)}&to=${today}`))).toMatchObject({ code: 'PERIOD_TOO_LONG' });
      expect((await as(t.admin, 'GET', '/v1/reports/visits?from=2026-02-30')).statusCode).toBe(400);
      expect((await as(t.admin, 'GET', `/v1/reports/visits?siteId=${h.tenantB.siteId}`)).statusCode).toBe(404);
    });

    it('defaults to this month so far', async () => {
      const r = await report(t.admin, 'visits');
      expect(r).toMatchObject({ from: `${today.slice(0, 8)}01`, to: today, scope: 'all', asOfNow: false });
      expect(table(r, 'byDay').rows.map((x) => x.day)).toEqual(Array.from({ length: Number(today.slice(8)) }, (_, i) => `${today.slice(0, 8)}${String(i + 1).padStart(2, '0')}`));
    });
  });

  describe('visits and diagnoses', () => {
    beforeAll(async () => {
      await visit([{ codeId: t.clinical.diagnosisCodeId }], true);
      await visit([{ display: 'Low back pain' }, { display: 'Possible kidney stone', certainty: 'differential' }], true);
      await visit([], false);
      const cancelled = await visit([], false);
      await ok(as(t.doctor, 'POST', `/v1/encounters/${cancelled}/cancel`, { reason: 'Opened by mistake' }));
    });

    it('counts the period\'s visits at a site: signed, not signed, cancelled, patients, new patients', async () => {
      const r = await report(t.admin, 'visits', { siteId: br2, from: today, to: today });
      expect(summary(r)).toMatchObject({ visits: 3, signed: 2, open: 1, cancelled: 1, patients: 1, newPatients: 1 });
      expect(table(r, 'byDay').rows).toEqual([expect.objectContaining({ day: today, visits: 3, signed: 2, open: 1, cancelled: 1, patients: 1, newPatients: 1 })]);
      expect(table(r, 'byPractitioner').rows).toEqual([expect.objectContaining({ practitioner: `Dr ${t.marker}`, visits: 3, signed: 2 })]);
      // A day without visits is a row of zeros, and a past period does not see today.
      const before = await report(t.admin, 'visits', { siteId: br2, from: day(-2), to: day(-1) });
      expect(summary(before)).toMatchObject({ visits: 0, patients: 0 });
      expect(table(before, 'byDay').rows).toHaveLength(2);
    });

    it('ranks the diagnoses of signed visits; a differential is not a finding; one patient\'s free text is not listed', async () => {
      const r = await report(t.admin, 'diagnoses', { siteId: br2, from: today, to: today });
      expect(summary(r)).toMatchObject({ signedVisits: 2, visitsWithDiagnosis: 2, distinctDiagnoses: 2, diagnosisEntries: 2, uncodedUnlisted: 1 });
      const top = table(r, 'top').rows;
      expect(top).toEqual([expect.objectContaining({ code: 'J06.9', visits: 1, patients: 1, share: 50, primary: 1, diagnosis: expect.stringContaining('Acute upper respiratory infection') })]);
      expect(JSON.stringify(r)).not.toContain('kidney stone');
      expect(JSON.stringify(r)).not.toContain('Low back pain');
      // The practitioner's own view lists their own patients' text.
      const own = await report(t.doctor, 'diagnoses', { siteId: br2, from: today, to: today });
      expect(table(own, 'top').rows.map((x) => x.diagnosis)).toContain('Low back pain');
      expect(summary(own).uncodedUnlisted).toBeUndefined();
    });

    it('a practitioner sees their own visits — the same numbers the clinic view gives them', async () => {
      const own = await report(t.doctor, 'visits', { from: today, to: today });
      expect(own.scope).toBe('own');
      expect(summary(own).newPatients).toBeUndefined();
      const clinic = await report(t.admin, 'visits', { from: today, to: today });
      const mine = table(clinic, 'byPractitioner').rows.find((x) => x.practitioner === `Dr ${t.marker}`)!;
      expect(summary(own)).toMatchObject({ visits: mine.visits, signed: mine.signed, open: mine.open, patients: mine.patients });
      expect(table(own, 'byPractitioner').rows).toHaveLength(1);
      expect((await report(t.doctor, 'diagnoses', { from: today, to: today })).scope).toBe('own');
    });

    it('names no patient', async () => {
      for (const key of ['visits', 'diagnoses']) {
        const body = JSON.stringify(await report(manager, key, { from: today, to: today }));
        expect(body).not.toContain(familyName);
        expect(body).not.toContain(t.clinical.patientId);
      }
    });

    it('another practitioner\'s visit never shows in a practitioner\'s own view', async () => {
      const before = summary(await report(t.doctor, 'visits', { from: today, to: today }));
      const clinicBefore = summary(await report(t.admin, 'visits', { from: today, to: today }));
      const doctor2 = await newUser('doctor', `Dr Second ${t.marker}`);
      await ok(as(t.admin, 'PUT', `/v1/practitioners/${doctor2.userId}`, { profession: 'physician', licenseNumber: `LIC2-${uniq()}`, licenseExpiresOn: '2099-12-31' }));
      const e = await ok(as(doctor2, 'POST', '/v1/encounters', { patientId: t.clinical.patientId }), 201);
      const u = await ok(as(doctor2, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Second opinion', note: { objective: 'Well', plan: 'Review' }, rowVersion: e.rowVersion }));
      const dx = await ok(as(doctor2, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Tension headache' }), 201);
      await ok(as(doctor2, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: dx.rowVersion ?? u.rowVersion }));
      expect(summary(await report(t.doctor, 'visits', { from: today, to: today }))).toEqual(before);
      expect(summary(await report(t.admin, 'visits', { from: today, to: today })).visits).toBe(clinicBefore.visits! + 1);
      const theirs = await report(doctor2, 'visits', { from: today, to: today });
      expect(summary(theirs)).toMatchObject({ visits: 1, signed: 1 });
      expect(table(await report(doctor2, 'diagnoses', { from: today, to: today }), 'top').rows.map((x) => x.diagnosis)).toEqual(['Tension headache']);
    });
  });

  describe('the same numbers for a past period, whatever happened later (FR-LAP-16)', () => {
    let x = '';
    let i10 = '';
    beforeAll(async () => {
      // The same code set, a newer version, with the same code.
      const sys = await ok(as(t.admin, 'POST', '/v1/code-systems', { kind: 'diagnosis', key: 'icd-test', name: `Diagnoses 2027 ${t.marker}`, version: '2027' }), 201);
      await ok(as(t.admin, 'POST', `/v1/code-systems/${sys.id}/codes`, { rows: [{ code: 'J06.9', display: 'Acute upper respiratory infection (2027)' }] }));
      const codes = (await ok(as(t.doctor, 'GET', '/v1/codes?kind=diagnosis&q=J06'))) as unknown as { id: string; code: string; version: string }[];
      const j069v2027 = codes.find((c) => c.code === 'J06.9' && c.version === '2027')!.id;
      i10 = ((await ok(as(t.doctor, 'GET', '/v1/codes?kind=diagnosis&q=I10'))) as unknown as { id: string; version: string }[]).find((c) => c.version === '2026')!.id;
      x = await visit([{ codeId: j069v2027 }], true);
      const y = await visit([{ codeId: t.clinical.diagnosisCodeId }], true);
      await backdateVisit(x, 5, 5);
      await backdateVisit(y, 5, 5);
      // Started six days ago, signed only today.
      const z = await visit([{ display: 'Late note' }], true);
      await backdateVisit(z, 6, 0);
    });

    it('one code is one row, whichever version of the code set it was picked from', async () => {
      const r = await report(manager, 'diagnoses', { siteId: br2, from: day(-5), to: day(-5) });
      expect(summary(r)).toMatchObject({ signedVisits: 2, distinctDiagnoses: 1 });
      expect(table(r, 'top').rows).toEqual([expect.objectContaining({ code: 'J06.9', visits: 2, share: 100 })]);
    });

    it('a visit signed after the period ended is "not signed" in that period', async () => {
      const r = await report(manager, 'visits', { siteId: br2, from: day(-6), to: day(-6) });
      expect(summary(r)).toMatchObject({ visits: 1, signed: 0, open: 1 });
      expect(summary(await report(manager, 'diagnoses', { siteId: br2, from: day(-6), to: day(-6) }))).toMatchObject({ signedVisits: 0 });
      // Over the whole span: today's two, the two signed five days ago, and this one.
      expect(summary(await report(manager, 'visits', { siteId: br2, from: day(-6), to: today }))).toMatchObject({ signed: 5 });
    });

    it('a correction counts from when it was signed — the earlier period keeps the diagnosis as first signed', async () => {
      const set = await as(t.admin, 'PUT', '/v1/config/regulatory.correction_window_hours', { value: 240 });
      expect(set.statusCode, set.body).toBeLessThan(300);
      const enc = await ok(as(t.doctor, 'GET', `/v1/encounters/${x}`));
      await ok(as(t.doctor, 'POST', `/v1/encounters/${x}/corrections`, { reason: 'Wrong diagnosis picked', rowVersion: enc.encounter.rowVersion, diagnoses: [{ codeId: i10 }] }));
      await as(t.admin, 'PUT', '/v1/config/regulatory.correction_window_hours', { value: 0 });
      const past = await report(manager, 'diagnoses', { siteId: br2, from: day(-5), to: day(-1) });
      expect(table(past, 'top').rows).toEqual([expect.objectContaining({ code: 'J06.9', visits: 2 })]);
      const now = await report(manager, 'diagnoses', { siteId: br2, from: day(-5), to: today });
      const rows = table(now, 'top').rows;
      expect(rows.find((r) => r.code === 'I10')).toMatchObject({ visits: 1 });
      expect(rows.find((r) => r.code === 'J06.9')).toMatchObject({ visits: 2 }); // y, and today's coded visit
    });
  });

  describe('revenue, tax and payments', () => {
    let a: { id: string; totalMinor: number };
    let c: { id: string; totalMinor: number };
    let consult: { id: string; code: string };
    let late: { id: string; code: string };
    beforeAll(async () => {
      consult = await service('consultation', 10000, 'vat'); // 11 100 with tax
      const lab = await service('laboratory', 5000); // untaxed
      late = await service('procedure', 2000, 'vat'); // 2 220 with tax
      a = await invoiceAt([consult.id, lab.id]);
      await pay(a.id, a.totalMinor);
      const b = await invoiceAt([lab.id]);
      await voidInvoice(b.id);
      // A draft voided before it was ever final was never revenue.
      const draft = await ok(as(t.cashier, 'POST', '/v1/invoices', { patientId, siteId: br2 }), 201);
      await ok(as(t.cashier, 'POST', `/v1/invoices/${draft.id}/lines`, { serviceId: lab.id }), 201);
      await voidInvoice(draft.id);
      // Finalized three days ago, voided today: + in its own period, − in today's.
      c = await invoiceAt([late.id]);
      await backdateFinalized(c.id, 3);
      await voidInvoice(c.id);
    });

    it('counts finalized invoices and takes voids away in the period of the void', async () => {
      expect(a.totalMinor).toBe(16100);
      expect(c.totalMinor).toBe(2220);
      const r = await report(manager, 'revenue', { siteId: br2, from: today, to: today });
      expect(summary(r)).toEqual({ net: 13880, collected: 16100, invoiced: 21100, voided: 7220, tax: 880, patientPart: 13880, payerPart: 0, invoices: 2, voids: 2 });
      const items = table(r, 'byService');
      expect(items.rows.find((x) => x.code === late.code)).toMatchObject({ quantity: -1, net: -2000, tax: -220, total: -2220, category: 'procedure' });
      expect(items.rows.find((x) => x.code === consult.code)).toMatchObject({ quantity: 1, total: 11100, category: 'consultation' });
      expect(items.totals).toMatchObject({ total: 13880, tax: 880 });
      expect(table(r, 'byCategory').rows).toEqual(expect.arrayContaining([expect.objectContaining({ category: 'laboratory', total: 5000 }), expect.objectContaining({ category: 'procedure', total: -2220 })]));
      expect(table(r, 'byPayer').rows).toEqual([expect.objectContaining({ party: 'patient', payer: null, total: 13880 })]);
      expect(table(r, 'byMethod').rows).toEqual([expect.objectContaining({ method: 'Cash', party: 'patient', payments: 1, received: 16100, refunded: 0, net: 16100 })]);
      expect(table(r, 'byDay').rows).toEqual([{ day: today, invoiced: 13880, collected: 16100 }]);
    });

    it('a past period keeps what it had — the later void does not rewrite it (FR-LAP-16)', async () => {
      const past = await report(manager, 'revenue', { siteId: br2, from: day(-3), to: day(-3) });
      expect(summary(past)).toMatchObject({ net: 2220, invoiced: 2220, voided: 0, tax: 220, collected: 0, invoices: 1, voids: 0 });
      const span = await report(manager, 'revenue', { siteId: br2, from: day(-3), to: today });
      expect(summary(span)).toMatchObject({ net: 16100, invoiced: 23320, voided: 7220, tax: 1100 });
      expect(table(span, 'byDay').rows.map((x) => x.invoiced)).toEqual([2220, 0, 0, 13880]);
    });

    it('summarizes tax by rate', async () => {
      const r = await report(manager, 'tax', { siteId: br2, from: day(-3), to: today });
      expect(summary(r)).toEqual({ tax: 1100, taxableNet: 10000, untaxedNet: 5000, total: 16100 });
      expect(table(r, 'byRate').rows).toEqual([
        expect.objectContaining({ taxName: 'VAT 11%', treatment: 'exclusive', rate: 11, lines: 1, net: 10000, tax: 1100, total: 11100 }),
        expect.objectContaining({ taxName: null, treatment: 'untaxed', rate: 0, lines: 1, net: 5000, tax: 0, total: 5000 }),
      ]);
    });

    it('shows payments by method, day and cashier; a cashier sees exactly their own', async () => {
      const r = await report(manager, 'payments', { siteId: br2, from: today, to: today });
      expect(summary(r)).toMatchObject({ net: 16100, received: 16100, refunded: 0, payments: 1, refunds: 0 });
      expect(table(r, 'byCashier').rows).toEqual([expect.objectContaining({ cashier: `Cashier ${t.marker}`, net: 16100 })]);
      const clinic = await report(manager, 'payments', { from: today, to: today });
      const theirs = table(clinic, 'byCashier').rows.find((x) => x.cashier === `Cashier ${t.marker}`)!;
      const own = await report(t.cashier, 'payments', { from: today, to: today });
      expect(own.scope).toBe('own');
      expect(own.tables.map((x: { key: string }) => x.key)).toEqual(['byMethod', 'byDay', 'closings']);
      expect(summary(own)).toMatchObject({ net: theirs.net, received: theirs.received, payments: theirs.payments });
      // The seeded cashier closing is in today's period, with its difference.
      expect(table(own, 'closings').rows.length).toBeGreaterThan(0);
    });
    it('splits revenue between patients and each payer (the seeded insured visit)', async () => {
      const r = await report(manager, 'revenue', { from: today, to: today });
      expect(summary(r).payerPart).toBeGreaterThan(0);
      const payerRow = table(r, 'byPayer').rows.find((x) => x.party === 'payer')!;
      expect(payerRow).toMatchObject({ payer: expect.stringContaining(t.marker), invoicesNet: 1 });
      expect(payerRow.total).toBe(summary(r).payerPart);
      expect(table(r, 'byMethod').rows).toEqual(expect.arrayContaining([expect.objectContaining({ party: 'payer', received: 2000 })]));
      const aging = table(await report(manager, 'receivables'), 'aging').rows;
      expect(aging.find((x) => x.party === 'payer')).toMatchObject({ payer: expect.stringContaining(t.marker), items: 1, submitted: expect.any(Number) });
    });

    it('a refund is money out on the day it is paid back', async () => {
      const before = summary(await report(manager, 'payments', { from: today, to: today }));
      await ok(as(t.admin, 'POST', `/v1/payments/${t.billing.paymentId}/refund`, { amountMinor: 1000, reason: 'Overcharged', paidOutBy: t.cashier.userId, idempotencyKey: `rf-${uniq()}` }), 201);
      const after = summary(await report(manager, 'payments', { from: today, to: today }));
      expect(after).toMatchObject({ refunded: before.refunded! + 1000, net: before.net! - 1000, refunds: before.refunds! + 1, received: before.received });
    });

    it('a payment a second before the clinic\'s midnight is yesterday\'s; at midnight, today\'s', async () => {
      const svc = await service('consultation', 777);
      const inv = await ok(as(t.cashier, 'POST', '/v1/invoices', { patientId: t.clinical.patientId }), 201);
      await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/lines`, { serviceId: svc.id }), 201);
      const v = await ok(as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/finalize`, { rowVersion: v.invoice.rowVersion }));
      const payment = await pay(inv.id, 777);
      const { timezone } = await report(manager, 'payments', { from: today, to: today });
      const at = (seconds: number) => asMigrator(['payment'], [[`update payment set received_at = ($2::date)::timestamp at time zone $3 + make_interval(secs => $4) where id = $1`, [payment.id, today, timezone, seconds]]]);
      const received = async (d: string) => summary(await report(manager, 'payments', { from: d, to: d })).received!;
      const [y0, t0] = [await received(day(-1)), await received(today)];
      await at(-1);
      expect([await received(day(-1)), await received(today)]).toEqual([y0 + 777, t0 - 777]);
      await at(0);
      expect([await received(day(-1)), await received(today)]).toEqual([y0, t0]);
    });
  });

  describe('outstanding balances and stock', () => {
    it('ages what patients and payers owe now, matching the receivables screen', async () => {
      const lab = await service('laboratory', 5000);
      const d = await invoiceAt([lab.id]);
      await pay(d.id, 2000);
      const site = await report(manager, 'receivables', { siteId: br2 });
      expect(site).toMatchObject({ asOfNow: true, from: today, to: today });
      expect(summary(site)).toMatchObject({ patientOutstanding: 3000, payerOutstanding: 0, openPatientInvoices: 1, outstanding: 3000 });
      expect(table(site, 'aging').rows).toEqual([expect.objectContaining({ party: 'patient', items: 1, outstanding: 3000, d0_30: 3000, d90_plus: 0, oldest: 0 })]);
      const clinic = summary(await report(t.admin, 'receivables'));
      const screen = await ok(as(t.admin, 'GET', '/v1/billing/receivables'));
      expect(clinic).toMatchObject({ patientOutstanding: screen.patientTotalMinor, payerOutstanding: screen.payerTotalMinor });
      expect((clinic.payerSubmitted ?? 0) + (clinic.payerNotSubmitted ?? 0)).toBe(clinic.payerOutstanding);
      expect(JSON.stringify(await report(manager, 'receivables'))).not.toContain(familyName);
    });

    it('rolls stock forward: opening + received − dispensed + adjusted = closing', async () => {
      const r = await report(t.pharmacist, 'stock', { from: today, to: today });
      const row = table(r, 'byItem').rows.find((x) => String(x.item).startsWith(`Amoxicillin ${t.marker}`))!;
      expect(row).toMatchObject({ opening: 0, received: 100, dispensed: 5, adjusted: -1, closing: 94, itemType: 'drug', unit: 'capsule' });
      for (const x of table(r, 'byItem').rows) expect(x.opening + x.received - x.dispensed + x.adjusted).toBeCloseTo(x.closing, 3);
      // Tomorrow opens with today's closing.
      const next = table(await report(t.pharmacist, 'stock', { from: day(1), to: day(1) }), 'byItem').rows.find((x) => String(x.item).startsWith(`Amoxicillin ${t.marker}`));
      expect(next).toMatchObject({ opening: 94, received: 0, dispensed: 0, closing: 94 });
      expect((await as(t.cashier, 'GET', '/v1/reports/stock')).statusCode).toBe(403);
    });
  });

  describe('export (FR-ADM-009)', () => {
    /** The entries of a ZIP (stored names, deflated data) — enough to read an .xlsx back. */
    const unzip = (buf: Buffer) => {
      const files: Record<string, string> = {};
      for (let i = 0; buf.readUInt32LE(i) === 0x04034b50; ) {
        const size = buf.readUInt32LE(i + 18);
        const nameLen = buf.readUInt16LE(i + 26);
        const extra = buf.readUInt16LE(i + 28);
        const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8');
        const start = i + 30 + nameLen + extra;
        files[name] = inflateRawSync(buf.subarray(start, start + size)).toString('utf8');
        i = start + size;
      }
      return files;
    };

    it('writes the whole report as CSV: heading, summary, tables, money in major units', async () => {
      const r = await as(manager, 'GET', `/v1/reports/revenue/export?format=csv&siteId=${br2}&from=${today}&to=${today}`);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.headers['content-type']).toContain('text/csv');
      expect(r.headers['content-disposition']).toBe(`attachment; filename="report-revenue_${today}_${today}.csv"`);
      expect(r.body.startsWith('﻿Revenue\r\n')).toBe(true);
      expect(r.body).toContain('Net revenue,188.80');
      expect(r.body).toContain('Invoices finalized,3');
      // A negative amount is a number, not text guarded against formulas.
      expect(r.body).toMatch(/,-1,-20\.00,-2\.20,-22\.20\r\n/);
      expect(r.body).not.toMatch(/'-/);
      expect(r.body).not.toContain('report.');
    });

    it('writes one table alone for loading elsewhere, and refuses an unknown one', async () => {
      const r = await as(manager, 'GET', `/v1/reports/revenue/export?format=csv&table=byService&siteId=${br2}&from=${today}&to=${today}`);
      expect(r.statusCode, r.body).toBe(200);
      const lines = r.body.replace('﻿', '').trim().split('\r\n');
      expect(lines[0]).toBe('Code,Item,Category,Quantity,Net,Tax,Total');
      expect(lines.at(-1)).toBe('Total,,,,180.00,8.80,188.80');
      expect(json(await as(manager, 'GET', '/v1/reports/revenue/export?format=csv&table=salaries'))).toMatchObject({ code: 'REPORT_TABLE_UNKNOWN' });
      expect((await as(manager, 'GET', '/v1/reports/revenue/export?format=pdf')).statusCode).toBe(400);
    });

    it('writes an XLSX workbook: a summary sheet, then a sheet per table, numbers as numbers', async () => {
      const r = await as(manager, 'GET', `/v1/reports/revenue/export?format=xlsx&siteId=${br2}&from=${today}&to=${today}`);
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const files = unzip(r.rawPayload);
      expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet6.xml']));
      expect(files['xl/workbook.xml']).toContain('<sheet name="Summary"');
      expect(files['xl/workbook.xml']).toContain('<sheet name="Revenue by service and item"');
      expect(files['xl/worksheets/sheet1.xml']).toContain('<v>188.8</v>');
      expect(files['xl/worksheets/sheet3.xml']).toContain('<v>-22.2</v>');
      // The same report is the same file.
      const again = await as(manager, 'GET', `/v1/reports/revenue/export?format=xlsx&siteId=${br2}&from=${today}&to=${today}`);
      expect(unzip(again.rawPayload)['xl/worksheets/sheet3.xml']).toBe(files['xl/worksheets/sheet3.xml']);
    });

    it('a name that looks like a spreadsheet formula is written as text', async () => {
      const s = await ok(as(t.admin, 'POST', '/v1/billing/services', { code: `F${uniq()}`, name: '=HYPERLINK("http://example.test","click")', category: 'administrative' }), 201);
      await ok(as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: 100 }), 201);
      const inv = await ok(as(t.cashier, 'POST', '/v1/invoices', { patientId: t.clinical.patientId }), 201);
      await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/lines`, { serviceId: s.id }), 201);
      const v = await ok(as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/finalize`, { rowVersion: v.invoice.rowVersion }));
      const csv = (await as(manager, 'GET', `/v1/reports/revenue/export?format=csv&table=byService&from=${today}&to=${today}`)).body;
      expect(csv).toContain(`"'=HYPERLINK(""http://example.test"",""click"")"`);
      expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
    });

    it('one table as XLSX is a workbook of that table alone', async () => {
      const r = await as(manager, 'GET', `/v1/reports/revenue/export?format=xlsx&table=byCategory&siteId=${br2}&from=${today}&to=${today}`);
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-disposition']).toContain('report-revenue-byCategory_');
      const files = unzip(r.rawPayload);
      expect(Object.keys(files).filter((f) => f.startsWith('xl/worksheets/'))).toEqual(['xl/worksheets/sheet1.xml']);
      expect(files['xl/workbook.xml']).toContain('<sheet name="Revenue by category"');
    });

    it('the print view is recorded as an export', async () => {
      await ok(as(manager, 'GET', `/v1/reports/tax?print=true&from=${today}&to=${today}`));
      const rows = (await ok(as(t.admin, 'GET', `/v1/audit-events?action=report.exported&actorUserId=${manager.userId}&limit=1`))) as unknown as { metadata: Record<string, unknown> }[];
      expect(rows[0]!.metadata).toMatchObject({ key: 'tax', format: 'print' });
    });

    it('every report exports with every label in place, and each export is audited', async () => {
      for (const key of ['visits', 'diagnoses', 'revenue', 'tax', 'receivables', 'stock', 'payments']) {
        for (const format of ['csv', 'xlsx']) {
          const r = await as(t.admin, 'GET', `/v1/reports/${key}/export?format=${format}`);
          expect(r.statusCode, `${key} ${format}: ${r.body.slice(0, 200)}`).toBe(200);
          const text = format === 'csv' ? r.body : Object.values(unzip(r.rawPayload)).join('\n');
          expect(text, `${key} ${format} has an unlabelled key`).not.toMatch(/report\.[a-z]/);
        }
      }
      const rows = (await ok(as(t.admin, 'GET', `/v1/audit-events?action=report.exported&actorUserId=${manager.userId}&limit=50`))) as unknown as { action: string; category: string; metadata: Record<string, unknown> }[];
      expect(rows.length).toBeGreaterThanOrEqual(4);
      expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'report.exported', category: 'read', metadata: expect.objectContaining({ key: 'revenue', format: 'xlsx', table: null }) })]));
      const viewed = (await ok(as(t.admin, 'GET', `/v1/audit-events?action=report.viewed&actorUserId=${manager.userId}&limit=5`))) as unknown as unknown[];
      expect(viewed.length).toBeGreaterThan(0);
    });
  });

  describe('dashboard (FR-ADM-008)', () => {
    it('opens the sections the caller\'s role works in', async () => {
      const keys = async (u: TestUser) => Object.keys(await ok(as(u, 'GET', '/v1/dashboard'))).filter((k) => ['front', 'clinical', 'pharmacy', 'cashier', 'finance'].includes(k)).sort();
      expect(await keys(t.staff)).toEqual(['front']);
      expect(await keys(t.doctor)).toEqual(['clinical', 'front']);
      expect(await keys(t.pharmacist)).toEqual(['pharmacy']);
      expect(await keys(t.cashier)).toEqual(['cashier']);
      expect(await keys(manager)).toEqual(['finance', 'front']);
      // The administrator holds every permission (15 Nov 2026): every role's section at once.
      expect(await keys(t.admin)).toEqual(['cashier', 'clinical', 'finance', 'front', 'pharmacy']);
    });

    it('counts today\'s work without naming anyone', async () => {
      const doc = await ok(as(t.doctor, 'GET', '/v1/dashboard'));
      expect(doc.clinical.openCharts).toBeGreaterThanOrEqual(1);
      const ph = await ok(as(t.pharmacist, 'GET', '/v1/dashboard'));
      expect(ph.pharmacy).toMatchObject({ prescriptionsOpen: expect.any(Number), dispensedToday: expect.any(Number) });
      expect(ph.pharmacy.prescriptionsOpen).toBeGreaterThanOrEqual(1);
      expect(ph.pharmacy.dispensedToday).toBeGreaterThanOrEqual(1);
      const cash = await ok(as(t.cashier, 'GET', `/v1/dashboard?siteId=${br2}`));
      // A cashier sees what they took; the site's takings are the manager's figure.
      expect(cash.cashier).toMatchObject({ myCollectedTodayMinor: 18100, openBalances: 1, openBalancesMinor: 3000 });
      expect(cash.cashier.collectedTodayMinor).toBeUndefined();
      expect((await ok(as(t.admin, 'GET', `/v1/dashboard?siteId=${br2}`))).cashier).toMatchObject({ collectedTodayMinor: 18100 });
      for (const u of [t.admin, t.doctor, t.cashier, t.pharmacist, manager, t.staff]) {
        const body = JSON.stringify(await ok(as(u, 'GET', '/v1/dashboard')));
        expect(body).not.toContain(familyName);
        expect(body).not.toContain(t.clinical.patientId);
      }
      expect((await as(t.cashier, 'GET', `/v1/dashboard?siteId=${h.tenantB.siteId}`)).statusCode).toBe(404);
    });

    it('gives the manager today, the month and a 15-day trend (two whole weeks and today) — the reports\' own numbers', async () => {
      const dash = await ok(as(manager, 'GET', `/v1/dashboard?siteId=${br2}`));
      const rev = summary(await report(manager, 'revenue', { siteId: br2, from: today, to: today }));
      const month = summary(await report(manager, 'revenue', { siteId: br2 }));
      const recv = summary(await report(manager, 'receivables', { siteId: br2 }));
      expect(dash.finance.today).toMatchObject({ invoicedMinor: rev.net, collectedMinor: rev.collected, visits: 3, newPatients: 1 });
      expect(dash.finance.month).toMatchObject({ from: `${today.slice(0, 8)}01`, invoicedMinor: month.net, collectedMinor: month.collected });
      expect(dash.finance.receivables).toEqual({ patientMinor: recv.patientOutstanding, payerMinor: recv.payerOutstanding });
      expect(dash.finance.trend).toHaveLength(15);
      expect(dash.finance.trend.at(-1)).toEqual({ day: today, visits: 3, invoicedMinor: rev.net, collectedMinor: rev.collected });
      expect(dash.finance.trend.at(-4)).toMatchObject({ day: day(-3), invoicedMinor: 2220 });
    });
  });

  describe('a user who works at one site only', () => {
    it('sees that site\'s figures as "all sites", is refused another site, and gets that site\'s home screen', async () => {
      const branchManager = await newUser('manager', `Branch manager ${t.marker}`, [{ roleId: t.roleIds.manager!, siteId: br2 }]);
      for (const key of ['visits', 'revenue', 'payments', 'receivables', 'diagnoses', 'stock']) {
        const mine = await report(branchManager, key, { from: day(-6), to: today });
        const site = await report(t.admin, key, { siteId: br2, from: day(-6), to: today });
        expect(mine.siteIds).toEqual([br2]);
        expect(summary(mine), key).toEqual(summary(site));
      }
      expect((await as(branchManager, 'GET', `/v1/reports/visits?siteId=${t.siteId}`)).statusCode).toBe(403);
      const dash = await ok(as(branchManager, 'GET', '/v1/dashboard'));
      expect(dash.siteId).toBe(br2);
      expect(dash.finance.today.invoicedMinor).toBe(summary(await report(t.admin, 'revenue', { siteId: br2, from: today, to: today })).net);
      expect((await as(branchManager, 'GET', `/v1/dashboard?siteId=${t.siteId}`)).statusCode).toBe(403);
    });
  });
});
