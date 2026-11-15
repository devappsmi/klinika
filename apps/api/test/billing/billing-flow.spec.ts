import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { lineAmounts, quantityMilli } from '../../src/billing/money.js';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Cashier MVP slice — UC-05 end to end over HTTP, plus what the database alone refuses.
 *   FR-BIL-001…010, 012 · BR-009, BR-010, BR-011, BR-014, BR-018, BR-023 · UAT-011…013
 */
describe('money arithmetic (BR-014)', () => {
  it('exclusive tax: per line, half away from zero', () => {
    expect(lineAmounts('1', 15000, 1100, false)).toEqual({ netMinor: 15000, taxMinor: 1650, totalMinor: 16650 });
    expect(lineAmounts('3', 333, 1000, false)).toEqual({ netMinor: 999, taxMinor: 100, totalMinor: 1099 });
    expect(lineAmounts('0.5', 3, 0, false)).toEqual({ netMinor: 2, taxMinor: 0, totalMinor: 2 }); // 1.5 → 2
  });
  it('inclusive tax is carved out of the price; net + tax = price', () => {
    expect(lineAmounts('1', 11100, 1100, true)).toEqual({ netMinor: 10000, taxMinor: 1100, totalMinor: 11100 });
    const r = lineAmounts('7', 1999, 1100, true);
    expect(r.netMinor + r.taxMinor).toBe(7 * 1999);
  });
  it('quantities have at most three decimals and are positive', () => {
    expect(quantityMilli('1.25')).toBe(1250n);
    expect(() => quantityMilli('0')).toThrow();
    expect(() => quantityMilli('1.2345')).toThrow();
    expect(() => quantityMilli('-1')).toThrow();
  });
});

describe('billing flow (cashier MVP slice)', () => {
  let h: Harness;
  let t: Tenant;
  let cashier2: TestUser;
  const run = Date.now().toString(36);
  let seq = 0;
  const key = () => `k-${run}-${++seq}-${Math.random().toString(36).slice(2, 8)}`;

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const setConfig = async (k: string, value: unknown) => {
    const r = await as(t.admin, 'PUT', `/v1/config/${k}`, { value });
    if (r.statusCode === 409 && json(r).code === 'CONFIG_UNCHANGED') return;
    expect(r.statusCode, r.body).toBeLessThan(300);
  };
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
  /** Several statements in one transaction as the app role (deferred checks run at COMMIT). */
  const sqlTx = async (steps: [string, unknown[]?][]) => {
    const c = appClient();
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
      for (const [text, params] of steps) await c.query(text, params ?? []);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      await c.end();
    }
  };
  const makeUser = async (roleKey: string): Promise<TestUser> => {
    const email = `${roleKey}-${run}-${Math.random().toString(36).slice(2, 6)}@example.test`;
    const r = await as(t.admin, 'POST', '/v1/users', { email, displayName: `${roleKey} ${t.marker}`, roleIds: [t.roleIds[roleKey]] });
    const u: TestUser = { userId: json(r).user.id, email, password: json(r).temporaryPassword, roleKey, cookie: '' };
    u.cookie = await h.login(t, u);
    const pw = `${roleKey}-Passphrase-${run}!`;
    expect((await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: pw })).statusCode).toBe(204);
    return u;
  };
  const service = async (extra: Record<string, unknown> = {}, priceMinor: number | null = 10000) => {
    const s = json(await as(t.admin, 'POST', '/v1/billing/services', { code: `S${run}${++seq}`, name: `Service ${seq}`, ...extra }));
    expect(s.id).toBeDefined();
    if (priceMinor !== null) expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor })).statusCode).toBe(201);
    return s as { id: string; code: string };
  };
  const newPatient = async () => json(await as(t.staff, 'POST', '/v1/patients', { givenName: 'Bill', familyName: `Payer ${Math.random().toString(36).slice(2, 7)}`, sex: 'female', dateOfBirth: '1980-01-01', duplicatesReviewed: true })) as { id: string };
  /** Manual invoice with one priced line; returns ids and current row version. */
  const draftWith = async (serviceId: string, quantity: number | string = 1) => {
    const p = await newPatient();
    const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { patientId: p.id }));
    expect((await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/lines`, { serviceId, quantity })).statusCode).toBe(201);
    return { id: inv.id as string, patientId: p.id, view: json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`)) };
  };
  const finalized = async (serviceId: string, quantity: number | string = 1) => {
    const d = await draftWith(serviceId, quantity);
    const f = await as(t.cashier, 'POST', `/v1/invoices/${d.id}/finalize`, { rowVersion: d.view.invoice.rowVersion });
    expect(f.statusCode, f.body).toBe(200);
    return { ...d, number: json(f).number as string };
  };
  const pay = (invoiceId: string, amountMinor: number, extra: Record<string, unknown> = {}, by: TestUser = t.cashier) => as(by, 'POST', `/v1/invoices/${invoiceId}/payments`, { amountMinor, method: 'cash', idempotencyKey: key(), ...extra });

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    cashier2 = await makeUser('cashier');
    // This spec bills prescriptions as prescribed; charging what the pharmacy dispenses (the
    // default) is covered by test/pharmacy.
    await setConfig('billing.prescription_charges', 'prescribed');
  });
  afterAll(() => h.close());

  // ============================================================================================
  describe('price list (FR-BIL-002, BR-009)', () => {
    it('a new price starts at a date and closes the old one; never back-dated; history kept', async () => {
      const s = await service({}, 10000);
      const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
      expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: 12000, effectiveFrom: later })).statusCode).toBe(201);
      const past = await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: 9000, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString() });
      expect(json(past).code).toBe('TARIFF_PAST');
      const list = json(await as(t.admin, 'GET', '/v1/billing/services')) as unknown as { id: string; priceMinor: number; nextPrice: { priceMinor: number } | null }[];
      expect(list.find((x) => x.id === s.id)).toMatchObject({ priceMinor: 10000, nextPrice: { priceMinor: 12000 } });
      // A price set now, between the current and the scheduled one, is bounded by the scheduled one.
      expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: 11000 })).statusCode).toBe(201);
      const hist = json(await as(t.admin, 'GET', `/v1/billing/tariffs?itemKind=service&itemId=${s.id}`)) as unknown as { priceMinor: number; effectiveTo: string | null }[];
      expect(hist.map((x) => x.priceMinor)).toEqual([12000, 11000, 10000]);
      expect(hist[1]!.effectiveTo).not.toBeNull();
      expect(hist[2]!.effectiveTo).not.toBeNull();
    });

    it('the database refuses overlapping prices and edited prices', async () => {
      const s = await service({}, 5000);
      await expect(sqlAsTenant(`insert into tariff (organization_id, item_kind, service_id, price_minor, currency, currency_decimals, effective_from) values ($1, 'service', $2, 1, 'USD', 2, now() + interval '1 hour')`, [t.id, s.id])).rejects.toMatchObject({ code: '23P01' });
      await expect(sqlAsTenant(`update tariff set price_minor = 1 where service_id = $1`, [s.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`delete from tariff where service_id = $1`, [s.id])).rejects.toMatchObject({ code: '42501' });
    });

    it('never back-dated — not by the API, not by SQL; a start a few seconds ago means now', async () => {
      const s = await service({}, null);
      const r = await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: 100, effectiveFrom: new Date(Date.now() - 20_000).toISOString() });
      expect(r.statusCode, r.body).toBe(201);
      expect(new Date(json(r).effectiveFrom).getTime()).toBeGreaterThan(Date.now() - 10_000);
      await expect(sqlAsTenant(`insert into tariff (organization_id, item_kind, service_id, price_minor, currency, currency_decimals, effective_from, effective_to) values ($1, 'service', $2, 1, 'USD', 2, now() - interval '30 days', now() - interval '10 days')`, [t.id, s.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('TARIFF_PAST') });
      await expect(sqlAsTenant(`update tariff set effective_to = now() - interval '1 day' where service_id = $1`, [s.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('TARIFF_PAST') });
    });

    it('a price in another currency or at other decimals is not a price for this invoice', async () => {
      const cur = json(await as(t.cashier, 'GET', '/v1/billing/options'));
      const other = cur.currency === 'EUR' ? 'USD' : 'EUR';
      for (const [currency, decimals] of [[other, cur.currencyDecimals], [cur.currency, (cur.currencyDecimals + 1) % 4]] as const) {
        const s = await service({}, null);
        await sqlAsTenant(`insert into tariff (organization_id, item_kind, service_id, price_minor, currency, currency_decimals, effective_from) values ($1, 'service', $2, 777, $3, $4, now())`, [t.id, s.id, currency, decimals]);
        const d = await draftWith(s.id);
        expect(d.view.lines[0]).toMatchObject({ priceSource: 'none', unitPriceMinor: null });
        expect(d.view.problems.map((x: { code: string }) => x.code)).toEqual(['PRICE_MISSING']);
      }
    });

    it('once prices exist the currency and its decimals are fixed', async () => {
      const cur = json(await as(t.cashier, 'GET', '/v1/billing/options'));
      expect(json(await as(t.admin, 'PUT', '/v1/config/localization.currency_decimals', { value: (cur.currencyDecimals + 1) % 4 })).code).toBe('CONFIG_LOCKED_BY_BILLING');
      expect(json(await as(t.admin, 'PUT', '/v1/config/localization.currency', { value: cur.currency === 'EUR' ? 'USD' : 'EUR' })).code).toBe('CONFIG_LOCKED_BY_BILLING');
      // Stating the decimals already in force changes nothing and is allowed.
      const same = await as(t.admin, 'PUT', '/v1/config/localization.currency_decimals', { value: cur.currencyDecimals });
      expect([200, 409]).toContain(same.statusCode);
      if (same.statusCode === 409) expect(json(same).code).toBe('CONFIG_UNCHANGED');
    });

    it('only the configuration manager sets prices', async () => {
      const s = await service({}, null);
      expect((await as(t.cashier, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: 1 })).statusCode).toBe(403);
      expect((await as(t.cashier, 'POST', '/v1/billing/services', { code: 'NOPE', name: 'x' })).statusCode).toBe(403);
    });
  });

  // ============================================================================================
  describe('charges from the visit (FR-BIL-003, 005)', () => {
    it('default service + coded procedure + prescribed medication; unpriced items are flagged; tax applied', async () => {
      await setConfig('billing.tax_rates', [{ key: 'vat', label: 'VAT 11%', ratePercent: 11, inclusive: false, active: true }, { key: 'incl', label: 'Incl 10%', ratePercent: 10, inclusive: true, active: true }]);
      const consult = await service({ name: `Consult ${run}`, addToEveryEncounter: true, taxKey: 'vat' }, 20000);
      const swab = await service({ name: `Swab ${run}`, procedureSystem: 'proc-test', procedureCode: 'P01', taxKey: 'incl' }, 11000);
      expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'medication', itemId: t.clinical.medicationId, priceMinor: 700 })).statusCode).toBe(201);

      const p = await newPatient();
      await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' });
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      await as(t.doctor, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Sore throat', note: { objective: 'Red throat', plan: 'Antibiotic' }, rowVersion: e.rowVersion });
      await as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Pharyngitis' });
      const code = (json(await as(t.doctor, 'GET', '/v1/codes?kind=procedure&q=P01')) as unknown as { id: string }[])[0]!;
      await as(t.doctor, 'POST', `/v1/encounters/${e.id}/procedures`, { codeId: code.id });
      await as(t.doctor, 'POST', `/v1/encounters/${e.id}/procedures`, { display: 'Uncoded dressing' });
      const rx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [{ medicationId: t.clinical.medicationId, dose: 500, doseUnit: 'mg', frequency: '3x daily', quantity: 15 }, { medicationName: 'Herbal syrup', instructions: '1 spoon', quantity: 1 }] }));
      expect((await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion })).statusCode).toBe(200);
      const view0 = json(await as(t.doctor, 'GET', `/v1/encounters/${e.id}`));
      expect((await as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: view0.encounter.rowVersion })).statusCode).toBe(200);

      const wl = json(await as(t.cashier, 'GET', '/v1/billing/worklist'));
      expect(wl.toBill.map((x: { id: string }) => x.id)).toContain(e.id);

      const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id }));
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      const byDesc = (d: string) => v.lines.find((l: { description: string }) => l.description.includes(d));
      expect(byDesc(`Consult ${run}`)).toMatchObject({ source: 'encounter_default', unitPriceMinor: 20000, taxMinor: 2200, totalMinor: 22200 });
      expect(byDesc(`Swab ${run}`)).toMatchObject({ source: 'procedure', unitPriceMinor: 11000, netMinor: 10000, taxMinor: 1000, totalMinor: 11000 });
      expect(byDesc('Uncoded dressing')).toMatchObject({ source: 'procedure', itemKind: 'other', priceSource: 'none', unitPriceMinor: null });
      expect(byDesc('Amoxicillin')).toMatchObject({ source: 'prescription', itemKind: 'medication', quantity: 15, unitPriceMinor: 700, totalMinor: 10500 });
      expect(byDesc('Herbal syrup')).toMatchObject({ itemKind: 'other', priceSource: 'none' });
      expect(v.problems.map((x: { code: string }) => x.code)).toEqual(['PRICE_MISSING', 'PRICE_MISSING']);
      expect(v.taxSummary).toEqual(expect.arrayContaining([expect.objectContaining({ taxKey: 'vat', taxMinor: 2200 }), expect.objectContaining({ taxKey: 'incl', taxMinor: 1000 })]));
      expect(v.invoice.totalMinor).toBe(v.lines.reduce((s: number, l: { totalMinor: number }) => s + l.totalMinor, 0));
      expect(json(await as(t.cashier, 'GET', '/v1/billing/worklist')).toBill.map((x: { id: string }) => x.id)).not.toContain(e.id);
      expect(json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id })).code).toBe('INVOICE_EXISTS');

      // A missing price blocks finalization; only someone authorized sets an exception price.
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/finalize`, { rowVersion: v.invoice.rowVersion })).code).toBe('INVOICE_INCOMPLETE');
      const dressing = byDesc('Uncoded dressing');
      expect((await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/lines/${dressing.id}/price-exception`, { unitPriceMinor: 3000, reason: 'Clinic price', rowVersion: v.invoice.rowVersion })).statusCode).toBe(403);
      const ex = json(await as(t.admin, 'POST', `/v1/invoices/${inv.id}/lines/${dressing.id}/price-exception`, { unitPriceMinor: 3000, reason: 'Clinic dressing price', rowVersion: v.invoice.rowVersion }));
      // The cashier replaces the unpriced herbal syrup by removing it.
      const syrup = byDesc('Herbal syrup');
      expect(json(await as(t.cashier, 'DELETE', `/v1/invoices/${inv.id}/lines/${syrup.id}?rowVersion=${ex.rowVersion}`)).code).toBe('REASON_REQUIRED');
      const rm = await as(t.cashier, 'DELETE', `/v1/invoices/${inv.id}/lines/${syrup.id}?rowVersion=${ex.rowVersion}&reason=${encodeURIComponent('Patient brought their own')}`);
      expect(rm.statusCode, rm.body).toBe(200);
      const removed = json(await as(t.admin, 'GET', `/v1/audit-events?action=invoice.line_removed&resourceId=${inv.id}`)) as unknown as { metadata: { reason?: string } }[];
      expect(removed[0]!.metadata.reason).toBe('Patient brought their own');
      const fin = await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/finalize`, { rowVersion: json(rm).rowVersion });
      expect(fin.statusCode, fin.body).toBe(200);
      expect(json(fin).number).toMatch(/^INV-\d{4}-\d{6}$/);
      const done = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      // + the harness's own every-visit consultation (15000, no tax).
      expect(done.invoice).toMatchObject({ status: 'finalized', totalMinor: 15000 + 22200 + 11000 + 3000 + 10500, taxMinor: 3200 });
      await setConfig('billing.tax_rates', []);
    });

    it('a clinic that does not sell medication bills no prescriptions', async () => {
      await setConfig('billing.prescription_charges', 'none');
      try {
        const p = await newPatient();
        await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' });
        const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
        const rx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [{ medicationName: 'Paracetamol', instructions: 'as needed', quantity: 10 }] }));
        await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion });
        const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id }));
        const v = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
        expect(v.lines.filter((l: { source: string }) => l.source === 'prescription')).toEqual([]);
      } finally {
        await setConfig('billing.prescription_charges', 'prescribed');
      }
    });

    it('a cancelled visit is not billed', async () => {
      const p = await newPatient();
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      await as(t.doctor, 'POST', `/v1/encounters/${e.id}/cancel`, { reason: 'Opened by mistake' });
      expect(json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id })).code).toBe('ENCOUNTER_CANCELLED');
    });
  });

  // ============================================================================================
  describe('invoice lifecycle (FR-BIL-004, 009; BR-010)', () => {
    it('numbers are unique and sequential; a finalized invoice is never edited — not by API, not by SQL', async () => {
      const s = await service({}, 2500);
      const a = await finalized(s.id);
      const b = await finalized(s.id);
      const n = (x: string) => Number(x.split('-').at(-1));
      expect(n(b.number)).toBe(n(a.number) + 1);
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${a.id}`));
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${a.id}/lines`, { serviceId: s.id })).code).toBe('INVOICE_LOCKED');
      expect(json(await as(t.cashier, 'PATCH', `/v1/invoices/${a.id}/lines/${v.lines[0].id}`, { quantity: 5, rowVersion: v.invoice.rowVersion })).code).toBe('INVOICE_LOCKED');
      await expect(sqlAsTenant(`update invoice set total_minor = 1, subtotal_minor = 1 where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update invoice set status = 'draft' where id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`update invoice_line set quantity = 9 where invoice_id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`delete from invoice_line where invoice_id = $1`, [a.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`delete from invoice where id = $1`, [a.id])).rejects.toMatchObject({ code: '42501' });
    });

    it('the database finalizes only when stored totals equal the lines and every line is priced', async () => {
      const s = await service({}, 4000);
      const d = await draftWith(s.id);
      await expect(sqlAsTenant(`update invoice set subtotal_minor = 1, total_minor = 1, status = 'finalized', number = 'X-1', finalized_at = now(), finalized_by = $2 where id = $1`, [d.id, t.cashier.userId])).rejects.toMatchObject({ code: 'UC001' });
      const empty = json(await as(t.cashier, 'POST', '/v1/invoices', { patientId: d.patientId }));
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${empty.id}/finalize`, { rowVersion: empty.rowVersion })).code).toBe('INVOICE_INCOMPLETE');
    });

    it('quantity edits are re-priced and version-checked', async () => {
      const s = await service({}, 1234);
      const d = await draftWith(s.id);
      const line = d.view.lines[0];
      const up = json(await as(t.cashier, 'PATCH', `/v1/invoices/${d.id}/lines/${line.id}`, { quantity: '2.5', rowVersion: d.view.invoice.rowVersion }));
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${d.id}`));
      expect(v.lines[0]).toMatchObject({ quantity: 2.5, totalMinor: 3085 });
      expect(v.invoice.totalMinor).toBe(3085);
      const stale = await as(t.cashier, 'PATCH', `/v1/invoices/${d.id}/lines/${line.id}`, { quantity: 1, rowVersion: up.rowVersion - 1 });
      expect(json(stale).code).toBe('STALE_RECORD');
    });

    it('void needs authorization and a reason, and is refused while money is on the invoice', async () => {
      const s = await service({}, 8000);
      const f = await finalized(s.id);
      const p = json(await pay(f.id, 3000));
      expect((await as(t.cashier, 'POST', `/v1/invoices/${f.id}/void`, { reason: 'Wrong patient' })).statusCode).toBe(403);
      expect(json(await as(t.admin, 'POST', `/v1/invoices/${f.id}/void`, { reason: 'Wrong patient' })).code).toBe('INVOICE_HAS_PAYMENTS');
      expect((await as(t.admin, 'POST', `/v1/payments/${p.id}/refund`, { amountMinor: 3000, reason: 'Invoice raised for the wrong patient', idempotencyKey: key(), paidOutBy: t.cashier.userId })).statusCode).toBe(201);
      expect(json(await as(t.admin, 'POST', `/v1/invoices/${f.id}/void`, { reason: 'Wrong patient' })).status).toBe('void');
      expect(json(await pay(f.id, 1000)).code).toBe('INVOICE_LOCKED');
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${f.id}`));
      expect(v).toMatchObject({ invoice: { status: 'void', voidReason: 'Wrong patient', number: f.number }, balanceMinor: 0, paidMinor: 0 });
      expect(v.payments).toHaveLength(2); // the history stays
    });
  });

  // ============================================================================================
  describe('payments (FR-BIL-006…009; UAT-011, UAT-012)', () => {
    it('partial payments; the balance is always total − payments + refunds; overpayment refused', async () => {
      const s = await service({}, 10000);
      const f = await finalized(s.id, 3);
      const p1 = json(await pay(f.id, 12000));
      expect(p1).toMatchObject({ balanceMinor: 18000, deposit: false });
      expect(p1.receiptNumber).toMatch(/^RCP-\d{4}-\d{6}$/);
      expect(json(await pay(f.id, 18001))).toMatchObject({ code: 'OVERPAYMENT', balanceMinor: 18000 });
      const p2 = json(await pay(f.id, 18000, { method: 'card', reference: 'EDC-778812' }));
      expect(p2.balanceMinor).toBe(0);
      expect(p2.receiptNumber).not.toBe(p1.receiptNumber);
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${f.id}`));
      expect(v).toMatchObject({ paidMinor: 30000, balanceMinor: 0 });
      const r = json(await as(t.cashier, 'GET', `/v1/payments/${p1.id}/receipt`));
      expect(r).toMatchObject({ paidAfterMinor: 12000, balanceAfterMinor: 18000, invoice: { number: f.number }, patient: { mrn: expect.any(String) } });
    });

    it('a retried request is the same payment — even for the whole balance; a reused key for something else is refused', async () => {
      const s = await service({}, 5000);
      const f = await finalized(s.id);
      const k = key();
      // Five clicks paying the full balance at once: one payment, five identical answers.
      const res = await Promise.all(Array.from({ length: 5 }, () => pay(f.id, 5000, { idempotencyKey: k })));
      expect(res.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
      expect(new Set(res.map((r) => json(r).id)).size).toBe(1);
      for (const r of res) expect(json(r)).toMatchObject({ balanceMinor: 0, deposit: false, receiptNumber: json(res[0]!).receiptNumber });
      expect(res.filter((r) => json(r).replayed === false)).toHaveLength(1);
      expect(json(await pay(f.id, 5000, { idempotencyKey: k }))).toMatchObject({ replayed: true, balanceMinor: 0 });
      expect(json(await pay(f.id, 2500, { idempotencyKey: k })).code).toBe('IDEMPOTENCY_CONFLICT');
      expect(json(await pay(f.id, 5000, { idempotencyKey: k, method: 'card', reference: 'EDC-9' })).code).toBe('IDEMPOTENCY_CONFLICT');
      expect(json(await pay(f.id, 5000, { idempotencyKey: k }, cashier2)).code).toBe('IDEMPOTENCY_CONFLICT');
      expect(json(await as(t.cashier, 'GET', `/v1/invoices/${f.id}`)).paidMinor).toBe(5000);
      // The same for a full refund clicked twice.
      const rk = key();
      const refund = () => as(t.admin, 'POST', `/v1/payments/${json(res[0]!).id}/refund`, { amountMinor: 5000, reason: 'Paid twice by mistake', idempotencyKey: rk, paidOutBy: t.cashier.userId });
      const rr = await Promise.all([refund(), refund(), refund()]);
      expect(rr.map((r) => r.statusCode)).toEqual([201, 201, 201]);
      expect(new Set(rr.map((r) => json(r).id)).size).toBe(1);
      expect(json(await as(t.cashier, 'GET', `/v1/invoices/${f.id}`))).toMatchObject({ paidMinor: 0, balanceMinor: 5000 });
    });

    it('two cashiers paying the same balance at once: exactly one wins', async () => {
      const s = await service({}, 7000);
      const f = await finalized(s.id);
      const res = await Promise.all([pay(f.id, 7000), pay(f.id, 7000, {}, cashier2)]);
      expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(json(await as(t.cashier, 'GET', `/v1/invoices/${f.id}`)).paidMinor).toBe(7000);
    });

    it('deposits on a draft count towards the total; a deposit above the final total blocks finalization', async () => {
      const s = await service({}, 6000);
      const d = await draftWith(s.id);
      const dep = json(await pay(d.id, 10000));
      expect(dep).toMatchObject({ deposit: true });
      // Shown as a problem of the draft (the database refuses it too: OVERPAYMENT).
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${d.id}/finalize`, { rowVersion: d.view.invoice.rowVersion }))).toMatchObject({ code: 'INVOICE_INCOMPLETE', problems: [{ lineId: null, code: 'DEPOSIT_EXCEEDS_PATIENT_PART' }] });
      const up = json(await as(t.cashier, 'PATCH', `/v1/invoices/${d.id}/lines/${d.view.lines[0].id}`, { quantity: 2, rowVersion: d.view.invoice.rowVersion }));
      expect((await as(t.cashier, 'POST', `/v1/invoices/${d.id}/finalize`, { rowVersion: up.rowVersion })).statusCode).toBe(200);
      expect(json(await as(t.cashier, 'GET', `/v1/invoices/${d.id}`))).toMatchObject({ paidMinor: 10000, balanceMinor: 2000 });
    });

    it('methods come from configuration; a reference is required where the clinic says so', async () => {
      const s = await service({}, 1000);
      const f = await finalized(s.id);
      expect(json(await pay(f.id, 100, { method: 'bitcoin' })).code).toBe('PAYMENT_METHOD_UNKNOWN');
      expect(json(await pay(f.id, 100, { method: 'card' })).code).toBe('PAYMENT_REFERENCE_REQUIRED');
      expect((await pay(f.id, 100, { method: 'qr', reference: 'QRIS-1' })).statusCode).toBe(201);
    });

    it('refunds: authorized only, never more than the payment, kept as their own receipts; payments are never edited', async () => {
      const s = await service({}, 9000);
      const f = await finalized(s.id);
      const p = json(await pay(f.id, 9000));
      const r = (amountMinor: number, by: TestUser = t.admin, paidOutBy: string | null = t.cashier.userId) => as(by, 'POST', `/v1/payments/${p.id}/refund`, { amountMinor, reason: 'Service not delivered', idempotencyKey: key(), paidOutBy: paidOutBy ?? undefined });
      expect((await r(1000, t.cashier)).statusCode).toBe(403);
      // The money leaves a drawer: whoever authorizes without closing one (a custom role; the administrator holds `billing.closing`
      // since 15 Nov 2026, so their own drawer is the default) names the cashier, and the one named must close a drawer.
      const role = await as(t.admin, 'POST', '/v1/roles', { key: `refund_auth_${run}`, name: `Refund authorizer ${run}`, permissions: ['billing.void_refund.authorize', 'billing.invoice.read'] });
      expect(role.statusCode, role.body).toBe(201);
      const authEmail = `refund-auth-${run}@example.test`;
      const made = await as(t.admin, 'POST', '/v1/users', { email: authEmail, displayName: `Refund authorizer ${t.marker}`, roleIds: [json(role).id] });
      expect(made.statusCode, made.body).toBe(201);
      const authorizer: TestUser = { userId: json(made).user.id, email: authEmail, password: json(made).temporaryPassword, roleKey: 'refund_auth', cookie: '' };
      authorizer.cookie = await h.login(t, authorizer);
      expect((await as(authorizer, 'POST', '/v1/auth/password/change', { currentPassword: authorizer.password, newPassword: `Authorizer-Passphrase-${run}!` })).statusCode).toBe(204);
      expect(json(await r(1000, authorizer, null)).code).toBe('REFUND_CASHIER_REQUIRED');
      expect(json(await r(1000, authorizer, t.doctor.userId)).code).toBe('REFUND_CASHIER_REQUIRED');
      expect(json(await r(1000, t.admin, t.doctor.userId)).code).toBe('REFUND_CASHIER_REQUIRED');
      expect((await r(4000)).statusCode).toBe(201);
      expect(json(await r(5001))).toMatchObject({ code: 'REFUND_TOO_LARGE', refundableMinor: 5000 });
      expect((await r(5000)).statusCode).toBe(201);
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${f.id}`));
      expect(v).toMatchObject({ paidMinor: 0, balanceMinor: 9000 });
      expect(v.payments.find((x: { id: string }) => x.id === p.id).refundedMinor).toBe(9000);
      await expect(sqlAsTenant(`update payment set amount_minor = 1 where id = $1`, [p.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlAsTenant(`delete from payment where id = $1`, [p.id])).rejects.toMatchObject({ code: '42501' });
      await expect(sqlAsTenant(`insert into payment (organization_id, site_id, invoice_id, patient_id, kind, amount_minor, currency, method, refund_of, reason, receipt_number, idempotency_key, received_by) select organization_id, site_id, invoice_id, patient_id, 'refund', 1, currency, method, id, 'sneaky', 'R-X', 'sneaky-key-1', received_by from payment where id = $1`, [p.id])).rejects.toMatchObject({ code: 'UC001' });
    });
  });

  // ============================================================================================
  describe('cashier closing (FR-BIL-010, UAT-013)', () => {
    it('expected per method from my own payments, declared, difference; each payment closed once; immutable', async () => {
      const c = await makeUser('cashier');
      const s = await service({}, 10000);
      const f = await finalized(s.id, 5);
      await pay(f.id, 20000, {}, c);
      await pay(f.id, 15000, { method: 'card', reference: 'EDC-1' }, c);
      const other = json(await pay(f.id, 1000, {}, cashier2));
      const pv = json(await as(c, 'GET', '/v1/billing/closing/preview'));
      expect(pv).toMatchObject({ count: 2, expected: { cash: 20000, card: 15000 } });
      expect(json(await as(c, 'POST', '/v1/billing/closings', { declared: { cash: 19500 } }))).toMatchObject({ code: 'CLOSING_INCOMPLETE', missing: ['card'] });
      const cl = json(await as(c, 'POST', '/v1/billing/closings', { declared: { cash: 19500, card: 15000 }, note: 'Short by 500' }));
      expect(cl).toMatchObject({ paymentCount: 2, paymentsMinor: 35000, expected: { cash: 20000, card: 15000 }, difference: { cash: -500, card: 0 } });
      expect(cl.number).toMatch(/^CLS-\d{4}-\d{6}$/);
      expect(json(await as(c, 'POST', '/v1/billing/closings', { declared: {} })).code).toBe('NOTHING_TO_CLOSE');
      const detail = json(await as(c, 'GET', `/v1/billing/closings/${cl.id}`));
      expect(detail.payments).toHaveLength(2);
      expect((await as(cashier2, 'GET', `/v1/billing/closings/${cl.id}`)).statusCode).toBe(404); // not mine
      await expect(sqlAsTenant(`update cashier_closing set note = 'edited' where id = $1`, [cl.id])).rejects.toMatchObject({ code: '42501' });
      await expect(sqlAsTenant(`update payment set closing_id = $1 where id = $2`, [cl.id, other.id])).rejects.toMatchObject({ code: 'UC001' });
      const audit = json(await as(t.admin, 'GET', `/v1/audit-events?action=billing.cashier_closed&resourceId=${cl.id}`)) as unknown as { metadata: { hasDifference: boolean } }[];
      expect(audit[0]!.metadata.hasDifference).toBe(true);
    });
  });

  // ============================================================================================
  describe('taxes follow configuration; nothing is finalized at a stale rate (FR-BIL-005)', () => {
    it('a rate added or changed after drafting blocks finalization until the charges are re-read', async () => {
      await setConfig('billing.tax_rates', []);
      try {
        const s = await service({ taxKey: 'vatlate' }, 10000);
        const d = await draftWith(s.id);
        expect(d.view.lines[0]).toMatchObject({ taxRateBp: 0, taxMinor: 0 });
        expect(d.view.problems.map((x: { code: string }) => x.code)).toEqual(['TAX_RATE_UNKNOWN']);
        await setConfig('billing.tax_rates', [{ key: 'vatlate', label: 'VAT', ratePercent: 11, inclusive: false, active: true }]);
        const v1 = json(await as(t.cashier, 'GET', `/v1/invoices/${d.id}`));
        expect(v1.problems.map((x: { code: string }) => x.code)).toEqual(['TAX_RATE_CHANGED']);
        expect(json(await as(t.cashier, 'POST', `/v1/invoices/${d.id}/finalize`, { rowVersion: v1.invoice.rowVersion })).code).toBe('INVOICE_INCOMPLETE');
        const re = json(await as(t.cashier, 'POST', `/v1/invoices/${d.id}/regenerate`, { rowVersion: v1.invoice.rowVersion }));
        const v2 = json(await as(t.cashier, 'GET', `/v1/invoices/${d.id}`));
        expect(v2.lines[0]).toMatchObject({ taxRateBp: 1100, taxMinor: 1100, totalMinor: 11100 });
        expect(v2.problems).toEqual([]);
        // The rate changes again (11% → 12%) before the cashier finalizes.
        await setConfig('billing.tax_rates', [{ key: 'vatlate', label: 'VAT', ratePercent: 12, inclusive: false, active: true }]);
        expect(json(await as(t.cashier, 'POST', `/v1/invoices/${d.id}/finalize`, { rowVersion: re.rowVersion })).problems).toEqual([{ lineId: v2.lines[0].id, code: 'TAX_RATE_CHANGED' }]);
        const re2 = json(await as(t.cashier, 'POST', `/v1/invoices/${d.id}/regenerate`, { rowVersion: re.rowVersion }));
        const fin = json(await as(t.cashier, 'POST', `/v1/invoices/${d.id}/finalize`, { rowVersion: re2.rowVersion }));
        expect(fin.status).toBe('finalized');
        expect(json(await as(t.cashier, 'GET', `/v1/invoices/${d.id}`)).invoice).toMatchObject({ taxMinor: 1200, totalMinor: 11200 });
      } finally {
        await setConfig('billing.tax_rates', []);
      }
    });
  });

  // ============================================================================================
  describe('bad input is a clear error, never a 500', () => {
    it('quantities and amounts beyond the limits are refused; an oversized visit charge is flagged, the visit still billable', async () => {
      const s = await service({}, 1_000_000_000_000);
      const d = await draftWith(s.id);
      const line = d.view.lines[0];
      for (const quantity of [1_000_001, '12345678901', '1.2345', 0]) {
        const r = await as(t.cashier, 'POST', `/v1/invoices/${d.id}/lines`, { serviceId: s.id, quantity });
        expect(r.statusCode, `${quantity}: ${r.body}`).toBe(400);
      }
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${d.id}/lines`, { serviceId: s.id, quantity: 2 })).code).toBe('AMOUNT_TOO_LARGE');
      expect(json(await as(t.cashier, 'PATCH', `/v1/invoices/${d.id}/lines/${line.id}`, { quantity: 10_000, rowVersion: d.view.invoice.rowVersion })).code).toBe('AMOUNT_TOO_LARGE');

      // A prescription of 1,000,000 units of a 2,000,000-priced medication: 2·10^12, beyond one line.
      const med = json(await as(t.admin, 'POST', '/v1/medications', { name: `Bulk ${run}`, genericName: 'bulk', form: 'tablet', strength: '1 mg', dispenseUnit: 'tablet', defaultRoute: 'oral' }));
      expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'medication', itemId: med.id, priceMinor: 2_000_000 })).statusCode).toBe(201);
      const p = await newPatient();
      await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' });
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      const rx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [{ medicationId: med.id, dose: 1, doseUnit: 'mg', frequency: 'daily', quantity: 1_000_000 }] }));
      expect((await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion })).statusCode).toBe(200);
      const inv = await as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id });
      expect(inv.statusCode, inv.body).toBe(201);
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${json(inv).id}`));
      const bulk = v.lines.find((l: { medicationId: string | null }) => l.medicationId === med.id);
      expect(v.problems).toContainEqual({ lineId: bulk.id, code: 'AMOUNT_TOO_LARGE' });
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${json(inv).id}/finalize`, { rowVersion: v.invoice.rowVersion })).code).toBe('INVOICE_INCOMPLETE');
    });
  });

  // ============================================================================================
  describe('charges the cashier edits (FR-BIL-003, 016)', () => {
    it('lowering a visit charge needs a reason; an authorized exception price survives re-reading the visit; a later price is used for a later line', async () => {
      const p = await newPatient();
      await as(t.doctor, 'POST', `/v1/patients/${p.id}/allergy-status`, { status: 'no_known' });
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: p.id }));
      await as(t.doctor, 'POST', `/v1/encounters/${e.id}/procedures`, { display: `Uncoded splint ${run}` });
      const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id }));
      let v = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      const consult = v.lines.find((l: { source: string }) => l.source === 'encounter_default');
      const splint = v.lines.find((l: { description: string }) => l.description.includes('Uncoded splint'));
      // A quantity increase is fine; a decrease of a visit charge needs a reason.
      const up = json(await as(t.cashier, 'PATCH', `/v1/invoices/${inv.id}/lines/${consult.id}`, { quantity: 2, rowVersion: v.invoice.rowVersion }));
      expect(json(await as(t.cashier, 'PATCH', `/v1/invoices/${inv.id}/lines/${consult.id}`, { quantity: 1, rowVersion: up.rowVersion })).code).toBe('REASON_REQUIRED');
      const down = json(await as(t.cashier, 'PATCH', `/v1/invoices/${inv.id}/lines/${consult.id}`, { quantity: 1, reason: 'Entered twice', rowVersion: up.rowVersion }));
      const ex = json(await as(t.admin, 'POST', `/v1/invoices/${inv.id}/lines/${splint.id}/price-exception`, { unitPriceMinor: 4200, reason: 'Clinic splint price', rowVersion: down.rowVersion }));
      const re = json(await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/regenerate`, { rowVersion: ex.rowVersion }));
      v = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      const splints = v.lines.filter((l: { description: string }) => l.description.includes('Uncoded splint'));
      expect(splints).toHaveLength(1);
      expect(splints[0]).toMatchObject({ id: splint.id, priceSource: 'exception', unitPriceMinor: 4200, priceExceptionReason: 'Clinic splint price' });
      // A service priced only after the invoice was drafted is charged at its price now.
      const late = await service({}, null);
      expect((await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: late.id, priceMinor: 900 })).statusCode).toBe(201);
      expect((await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/lines`, { serviceId: late.id })).statusCode).toBe(201);
      v = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(v.lines.find((l: { serviceId: string }) => l.serviceId === late.id)).toMatchObject({ priceSource: 'tariff', unitPriceMinor: 900 });
      expect(v.problems.filter((x: { code: string }) => x.code === 'PRICE_MISSING')).toEqual([]);
      expect(re.rowVersion).toBeLessThan(v.invoice.rowVersion);
    });
  });

  // ============================================================================================
  describe('the database alone keeps the books straight', () => {
    it('a line cannot slip into an invoice while another transaction finalizes it', async () => {
      const s = await service({}, 4000);
      const d = await draftWith(s.id);
      const a = appClient();
      const b = appClient();
      await a.connect();
      await b.connect();
      try {
        for (const c of [a, b]) {
          await c.query('BEGIN');
          await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
        }
        await a.query(`select id from invoice where id = $1 for update`, [d.id]);
        await a.query(`update invoice set status = 'finalized', number = $2, finalized_at = now(), finalized_by = $3 where id = $1`, [d.id, `RACE-${run}`, t.cashier.userId]);
        const insert = b.query(`insert into invoice_line (organization_id, invoice_id, source, item_kind, description, quantity, unit_price_minor, price_source, price_exception_reason, net_minor, tax_minor, total_minor) values ($1, $2, 'manual', 'other', 'sneaky', 1, 999, 'exception', 'sneak', 999, 0, 999)`, [t.id, d.id]);
        const outcome = insert.then(() => 'inserted', (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
        await new Promise((r) => setTimeout(r, 300));
        await a.query('COMMIT');
        expect(await outcome).toMatch(/^UC001: INVOICE_LOCKED/);
        await b.query('ROLLBACK');
      } finally {
        await a.end();
        await b.end();
      }
      const v = json(await as(t.cashier, 'GET', `/v1/invoices/${d.id}`));
      expect(v.invoice.totalMinor).toBe(v.lines.reduce((x: number, l: { totalMinor: number }) => x + l.totalMinor, 0));
    });

    it('finalizing checks every line is its quantity × price with its tax', async () => {
      const s = await service({}, 4000);
      const d = await draftWith(s.id);
      await expect(sqlTx([
        [`update invoice_line set net_minor = 3000, total_minor = 3000 where invoice_id = $1`, [d.id]],
        [`update invoice set subtotal_minor = 3000, total_minor = 3000 where id = $1`, [d.id]],
        [`update invoice set status = 'finalized', number = $2, finalized_at = now(), finalized_by = $3 where id = $1`, [d.id, `CHEAT-${run}`, t.cashier.userId]],
      ])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('quantity times its price') });
      const unpriced = await service({}, null);
      const u = await draftWith(unpriced.id);
      await expect(sqlAsTenant(`update invoice set status = 'finalized', number = $2, finalized_at = now(), finalized_by = $3 where id = $1`, [u.id, `UNP-${run}`, t.cashier.userId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('INVOICE_INCOMPLETE') });
      await expect(sqlAsTenant(`update invoice set status = 'finalized' where id = $1`, [d.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('INVOICE_STATE') });
    });
  });

  // ============================================================================================
  describe('refunds are paid out of a cashier\'s drawer (FR-BIL-009, 010)', () => {
    it('the refund reduces the paying-out cashier\'s closing: expected = payments − refunds', async () => {
      const c = await makeUser('cashier');
      const s = await service({}, 9000);
      const f = await finalized(s.id);
      const p = json(await pay(f.id, 9000, {}, c));
      const o = json(await as(t.admin, 'GET', '/v1/billing/options'));
      expect(o.cashiers.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([c.userId, t.cashier.userId]));
      expect(o.cashiers.map((x: { id: string }) => x.id)).not.toContain(t.doctor.userId);
      expect(json(await as(c, 'GET', '/v1/billing/options')).cashiers).toEqual([]);
      const r = json(await as(t.admin, 'POST', `/v1/payments/${p.id}/refund`, { amountMinor: 3000, reason: 'Lab test not done', idempotencyKey: key(), paidOutBy: c.userId }));
      expect(r).toMatchObject({ kind: 'refund', receivedBy: c.userId, authorizedBy: t.admin.userId, balanceMinor: 3000 });
      const rc = json(await as(c, 'GET', `/v1/payments/${r.id}/receipt`));
      expect(rc.payment).toMatchObject({ receivedByName: expect.any(String), authorizedByName: expect.any(String) });
      const pv = json(await as(c, 'GET', '/v1/billing/closing/preview'));
      expect(pv).toMatchObject({ count: 2, expected: { cash: 6000 }, refunds: 3000 });
      const cl = json(await as(c, 'POST', '/v1/billing/closings', { declared: { cash: 6000 } }));
      expect(cl).toMatchObject({ paymentCount: 2, paymentsMinor: 9000, refundsMinor: 3000, expected: { cash: 6000 }, difference: { cash: 0 } });
      // A later payment never joins that closed shift, and a closing's figures are its payments.
      const later = json(await pay(f.id, 1000, {}, c));
      await expect(sqlAsTenant(`update payment set closing_id = $1 where id = $2`, [cl.id, later.id])).rejects.toMatchObject({ code: 'UC001' });
      await expect(sqlTx([
        [`insert into cashier_closing (id, organization_id, site_id, cashier_user_id, number, currency, currency_decimals, period_start, period_end, payment_count, payments_minor, refunds_minor, expected, declared, difference) select gen_random_uuid(), organization_id, site_id, received_by, $2, currency, 2, received_at, clock_timestamp(), 1, 1, 0, '{"cash": 1}', '{"cash": 1}', '{"cash": 0}' from payment where id = $1`, [later.id, `CLS-CHEAT-${run}`]],
        [`update payment set closing_id = (select id from cashier_closing where number = $2) where id = $1`, [later.id, `CLS-CHEAT-${run}`]],
      ])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CLOSING_TOTALS') });
    });
  });

  // ============================================================================================
  describe('who may do what (RBAC §3.1)', () => {
    it('registration reads invoices but cannot create, pay or close; the doctor cannot pay', async () => {
      const s = await service({}, 1000);
      const f = await finalized(s.id);
      expect((await as(t.staff, 'GET', `/v1/invoices/${f.id}`)).statusCode).toBe(200);
      expect((await as(t.staff, 'POST', '/v1/invoices', { patientId: f.patientId })).statusCode).toBe(403);
      expect((await pay(f.id, 100, {}, t.staff)).statusCode).toBe(403);
      expect((await pay(f.id, 100, {}, t.doctor)).statusCode).toBe(403);
      expect((await as(t.staff, 'GET', '/v1/billing/closing/preview')).statusCode).toBe(403);
    });

    it('options give the cashier the methods and taxes without configuration access', async () => {
      const o = json(await as(t.cashier, 'GET', '/v1/billing/options'));
      expect(o.methods.map((m: { key: string }) => m.key)).toEqual(['cash', 'card', 'bank_transfer', 'qr']);
      expect(o).toMatchObject({ currency: expect.stringMatching(/^[A-Z]{3}$/), currencyDecimals: expect.any(Number) });
      expect((await as(t.cashier, 'GET', '/v1/config')).statusCode).toBe(403);
    });
  });
});
