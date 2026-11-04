import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fromMilli, milli } from '../../src/pharmacy/pharmacy-common.js';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Pharmacy MVP slice — UC-04 end to end over HTTP, plus what the database alone refuses.
 *   FR-PHM-001…009 · BR-016, BR-018, BR-024 · UAT-009
 */
describe('quantity arithmetic', () => {
  it('thousandths, both signs, never floating point', () => {
    expect(milli('12.5')).toBe(12500n);
    expect(milli('-0.001')).toBe(-1n);
    expect(fromMilli(12500n)).toBe('12.5');
    expect(fromMilli(-1500n)).toBe('-1.5');
    expect(fromMilli(milli('0.1') + milli('0.2'))).toBe('0.3');
    expect(() => milli('1.2345')).toThrow();
  });
});

describe('pharmacy flow (MVP slice)', () => {
  let h: Harness;
  let t: Tenant;
  let today: string;
  const run = Date.now().toString(36);

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const expectCode = (r: LightMyRequestResponse, status: number | number[], code: string) => {
    expect(Array.isArray(status) ? status : [status], r.body).toContain(r.statusCode);
    expect(json(r).code, r.body).toBe(code);
  };
  const setConfig = async (k: string, value: unknown) => {
    const r = await as(t.admin, 'PUT', `/v1/config/${k}`, { value });
    if (r.statusCode === 409 && json(r).code === 'CONFIG_UNCHANGED') return;
    expect(r.statusCode, r.body).toBeLessThan(300);
  };
  /** Several statements in one transaction as the app role, bound to tenant A. */
  const sqlTx = async (steps: [string, unknown[]?][]) => {
    const c = appClient();
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
      const out = [];
      for (const [text, params] of steps) out.push(await c.query(text, params ?? []));
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      await c.end();
    }
  };
  const newMed = async (name: string, priceMinor = 1000) => {
    const m = json(await as(t.admin, 'POST', '/v1/medications', { name: `${name} ${run}`, genericName: name.toLowerCase(), form: 'tablet', strength: '500 mg', dispenseUnit: 'tablet' }));
    expect(m.id).toBeTruthy();
    const p = await as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'medication', itemId: m.id, priceMinor });
    expect(p.statusCode, p.body).toBe(201);
    return m.id as string;
  };
  const receive = (medicationId: string, batchNo: string, expiryDate: string, quantity: number | string, extra: Record<string, unknown> = {}) =>
    as(t.pharmacist, 'POST', '/v1/pharmacy/receipts', { requestId: randomUUID(), supplierName: `PBF ${run}`, receivedOn: today, lines: [{ medicationId, batchNo, expiryDate, quantity, totalCostMinor: 1000 }], ...extra });
  const batchOf = async (medicationId: string, batchNo: string) => {
    const b = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/stock/${medicationId}`)).batches.find((x: { batchNo: string }) => x.batchNo === batchNo);
    expect(b, `batch ${batchNo}`).toBeTruthy();
    return b as { id: string; onHand: number; expired: boolean; nearExpiry: boolean };
  };
  /** A visit of the seed patient with a finalized prescription. */
  const visitRx = async (items: { medicationId?: string; medicationName?: string; quantity: number }[]) => {
    const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: t.clinical.patientId }));
    const rx = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: items.map((i) => ({ ...i, dose: 1, doseUnit: 'tablet', frequency: '2x daily' })) }));
    expect(rx.id, JSON.stringify(rx)).toBeTruthy();
    const fin = await as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion });
    expect(fin.statusCode, fin.body).toBe(200);
    return { encounterId: e.id as string, rxId: rx.id as string, itemIds: (rx.items as { id: string }[]).map((i) => i.id) };
  };
  const makeUser = async (roleKey: string, siteId?: string): Promise<TestUser> => {
    const email = `${roleKey}-${run}-${Math.random().toString(36).slice(2, 6)}@example.test`;
    const r = await as(t.admin, 'POST', '/v1/users', { email, displayName: `${roleKey} ${t.marker}`, roleIds: [t.roleIds[roleKey]] });
    const u: TestUser = { userId: json(r).user.id, email, password: json(r).temporaryPassword, roleKey, cookie: '' };
    if (siteId) expect((await as(t.admin, 'PATCH', `/v1/users/${u.userId}`, { assignments: [{ roleId: t.roleIds[roleKey], siteId }] })).statusCode).toBe(200);
    u.cookie = await h.login(t, u);
    expect((await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: `${roleKey}-Passphrase-${run}!` })).statusCode).toBe(204);
    return u;
  };
  const dispenseAs = (u: TestUser, rxId: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    as(u, 'POST', `/v1/pharmacy/prescriptions/${rxId}/dispense`, { requestId: randomUUID(), allergiesReviewed: true, lines, ...extra });
  const dispense = (rxId: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    as(t.pharmacist, 'POST', `/v1/pharmacy/prescriptions/${rxId}/dispense`, { requestId: randomUUID(), allergiesReviewed: true, lines, ...extra });

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    today = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/alerts')).today;
  });
  afterAll(async () => h.close());

  describe('goods receipt (FR-PHM-002, 005)', () => {
    it('the seed receipt put its batch in stock; dispensing and the adjustment took from it', async () => {
      const r = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/receipts/${t.pharmacy.receiptId}`));
      expect(r).toMatchObject({ supplierName: `PBF ${t.marker}`, supplierRef: `DO-${t.marker}`, totalCostMinor: 150000, currency: expect.any(String) });
      expect(r.number).toMatch(/^GRN-\d{6}$/);
      expect(r.lines[0]).toMatchObject({ batchNo: `B-${t.marker}`, expiryDate: '2030-12-31', quantity: 100 });
      const card = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/stock/${t.pharmacy.medicationId}?batchId=${t.pharmacy.batchId}`));
      expect(card.movements.map((m: { kind: string; quantity: number; batchBalance: number }) => [m.kind, m.quantity, m.batchBalance])).toEqual([
        ['adjustment', -1, 94],
        ['dispense', -5, 95],
        ['receipt', 100, 100],
      ]);
      expect(card.movements[1].reference).toMatchObject({ type: 'dispense', prescriptionId: t.pharmacy.prescriptionId });
      expect(card.movements[2].reference).toMatchObject({ type: 'receipt', id: t.pharmacy.receiptId, detail: `PBF ${t.marker}` });
    });

    it('receiving the same batch again (any letter case) adds to it; another expiry for it is refused', async () => {
      const med = await newMed('Cetirizine');
      expect((await receive(med, 'cz-01', '2029-05-31', 10)).statusCode).toBe(201);
      expect((await receive(med, 'CZ-01', '2029-05-31', 5)).statusCode).toBe(201);
      expect((await batchOf(med, 'cz-01')).onHand).toBe(15);
      expectCode(await receive(med, 'Cz-01', '2029-06-30', 1), 400, 'BATCH_EXPIRY_MISMATCH');
    });

    it('refuses an expired batch, a future receipt date, an unknown item', async () => {
      const med = await newMed('Loratadine');
      expectCode(await receive(med, 'L-OLD', '2020-01-31', 5), 400, 'BATCH_EXPIRED');
      expectCode(await receive(med, 'L-1', '2030-01-31', 5, { receivedOn: '2099-01-01' }), 400, 'RECEIPT_DATE_FUTURE');
      expectCode(await receive(randomUUID(), 'L-2', '2030-01-31', 5), 404, 'MEDICATION_NOT_FOUND');
      const bad = await receive(med, 'L-3', '2030-01-31', 1.2345);
      expect(bad.statusCode).toBe(400);
    });

    it('a replayed request posts once; a request id reused for something else is refused', async () => {
      const med = await newMed('Ranitidine');
      const body = { requestId: randomUUID(), supplierName: `PBF ${run}`, receivedOn: today, lines: [{ medicationId: med, batchNo: 'R-1', expiryDate: '2030-01-31', quantity: 7, totalCostMinor: 700 }] };
      const [a, b] = await Promise.all([as(t.pharmacist, 'POST', '/v1/pharmacy/receipts', body), as(t.pharmacist, 'POST', '/v1/pharmacy/receipts', body)]);
      expect([a.statusCode, b.statusCode], `${a.body} ${b.body}`).toEqual([201, 201]);
      expect(json(a).id).toBe(json(b).id);
      expect((await batchOf(med, 'R-1')).onHand).toBe(7);
      expectCode(await as(t.pharmacist, 'POST', '/v1/pharmacy/receipts', { ...body, lines: [{ ...body.lines[0], quantity: 8 }] }), 409, 'REQUEST_ID_REUSED');
      expectCode(await as(t.pharmacist, 'POST', '/v1/pharmacy/receipts', { ...body, lines: [{ ...body.lines[0], expiryDate: '2030-02-28' }] }), 409, 'REQUEST_ID_REUSED');
      expectCode(await as(t.pharmacist, 'POST', '/v1/pharmacy/receipts', { ...body, supplierRef: 'another delivery' }), 409, 'REQUEST_ID_REUSED');
    });

    it('roles: a cashier cannot receive or read stock; a doctor reads stock but cannot receive', async () => {
      expect((await as(t.cashier, 'GET', '/v1/pharmacy/stock')).statusCode).toBe(403);
      expect((await as(t.doctor, 'GET', '/v1/pharmacy/stock')).statusCode).toBe(200);
      expect((await as(t.doctor, 'POST', '/v1/pharmacy/receipts', { requestId: randomUUID(), supplierName: 'x', receivedOn: today, lines: [{ medicationId: t.pharmacy.medicationId, batchNo: 'D-1', expiryDate: '2030-01-01', quantity: 1, totalCostMinor: 0 }] })).statusCode).toBe(403);
    });
  });

  describe('the ledger is the only way stock moves (FR-PHM-006, BR-024)', () => {
    it('refuses a ledger row, a batch quantity or a document written directly, and any update or delete', async () => {
      await expect(sqlTx([[`insert into stock_movement (organization_id, site_id, medication_id, batch_id, kind, quantity, balance_after, adjustment_line_id) values ($1, $2, $3, $4, 'adjustment', 5, 0, gen_random_uuid())`, [t.id, t.siteId, t.pharmacy.medicationId, t.pharmacy.batchId]]])).rejects.toThrow(/STOCK_LEDGER/);
      await expect(sqlTx([[`update stock_batch set on_hand = on_hand + 1000 where id = $1`, [t.pharmacy.batchId]]])).rejects.toThrow(/STOCK_LEDGER/);
      await expect(sqlTx([[`update stock_batch set expiry_date = '2099-01-01' where id = $1`, [t.pharmacy.batchId]]])).rejects.toThrow(/BATCH_LOCKED/);
      await expect(sqlTx([[`insert into stock_batch (organization_id, site_id, medication_id, batch_no, expiry_date, on_hand) values ($1, $2, $3, 'FREE', '2030-01-01', 50)`, [t.id, t.siteId, t.pharmacy.medicationId]]])).rejects.toThrow(/STOCK_LEDGER/);
      await expect(sqlTx([[`update stock_movement set quantity = 1`]])).rejects.toThrow(/permission denied/);
      await expect(sqlTx([[`delete from stock_movement`]])).rejects.toThrow(/permission denied/);
      await expect(sqlTx([[`update dispense_line set quantity = 1`]])).rejects.toThrow(/permission denied/);
      await expect(sqlTx([[`delete from goods_receipt_line`]])).rejects.toThrow(/permission denied/);
      await expect(sqlTx([[`delete from stock_batch`]])).rejects.toThrow(/permission denied/);
      // A line added to an old receipt later is refused.
      await expect(sqlTx([[`insert into goods_receipt_line (organization_id, receipt_id, batch_id, medication_id, quantity, total_cost_minor) values ($1, $2, $3, $4, 1000, 0)`, [t.id, t.pharmacy.receiptId, t.pharmacy.batchId, t.pharmacy.medicationId]]])).rejects.toThrow(/RECEIPT_LOCKED/);
      expect((await batchOf(t.pharmacy.medicationId, `B-${t.marker}`)).onHand).toBe(94);
    });

    it('the application role cannot create the temporary objects a trigger-depth bypass needs', async () => {
      await expect(sqlTx([[`create temp table pwn (x int)`]])).rejects.toThrow(/permission denied to create temporary tables/);
      await expect(sqlTx([[`create function pg_temp.pwn() returns int language sql as 'select 1'`]])).rejects.toThrow(/permission denied/);
    });

    it('a substitution approved by someone who cannot prescribe is refused by the database too', async () => {
      const prescribed = await newMed('Doxycycline');
      const other = await newMed('Minocycline');
      expect((await receive(other, 'MC-1', '2030-01-31', 5)).statusCode).toBe(201);
      const ob = await batchOf(other, 'MC-1');
      const v = await visitRx([{ medicationId: prescribed, quantity: 2 }]);
      const header = `insert into dispense (organization_id, site_id, number, prescription_id, patient_id, encounter_id, request_id, dispensed_by)
                      select organization_id, site_id, 'RAW-' || gen_random_uuid(), id, patient_id, encounter_id, gen_random_uuid(), $2 from prescription where id = $1`;
      const line = (approver: string) => [`insert into dispense_line (organization_id, dispense_id, prescription_item_id, medication_id, batch_id, quantity, substitution, substitution_reason, substitution_approved_by)
                      select $1, d.id, $2, $3, $4, 1, true, 'phone approval', $6 from dispense d where d.prescription_id = $5`, [t.id, v.itemIds[0], other, ob.id, v.rxId, approver]] as [string, unknown[]];
      await expect(sqlTx([[header, [v.rxId, t.pharmacist.userId]], line(t.cashier.userId)])).rejects.toThrow(/APPROVER_INVALID/);
      await expect(sqlTx([[header, [v.rxId, t.pharmacist.userId]], line(t.doctor.userId)])).resolves.toBeDefined();
    });
  });

  describe('dispensing (UC-04, FR-PHM-003…005, 007)', () => {
    it('the worklist shows the partly dispensed prescription; review gives allergies and a FEFO plan', async () => {
      const wl = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/worklist'));
      const row = wl.prescriptions.find((x: { id: string }) => x.id === t.pharmacy.prescriptionId);
      expect(row).toMatchObject({ dispenseStatus: 'partially_dispensed', itemCount: 1, patient: { id: t.clinical.patientId } });

      // An earlier-expiring batch of the same item is suggested first.
      expect((await receive(t.pharmacy.medicationId, `EARLY-${run}`, '2028-01-31', 4)).statusCode).toBe(201);
      const d = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/prescriptions/${t.pharmacy.prescriptionId}`));
      expect(d.prescription).toMatchObject({ status: 'finalized', dispenseStatus: 'partially_dispensed', dispensable: true });
      expect(d.allergies.map((a: { substance: string }) => a.substance)).toContain('Penicillin');
      const item = d.items[0];
      expect(item).toMatchObject({ prescribed: 15, dispensed: 5, remaining: 10, open: true, shortfall: 0 });
      expect(item.how).toMatchObject({ dose: 500, doseUnit: 'mg', frequency: '3x daily', duration: 5, durationUnit: 'day' });
      const early = item.batches.find((b: { batchNo: string }) => b.batchNo === `EARLY-${run}`);
      expect(item.plan).toEqual([{ batchId: early.id, quantity: 4 }, { batchId: t.pharmacy.batchId, quantity: 6 }]);
      expect(d.approvers.map((a: { id: string }) => a.id)).toContain(t.doctor.userId);
      expect(d.dispenses).toHaveLength(1);
    });

    it('never more than prescribed, never more than the batch holds', async () => {
      const med = await newMed('Metformin');
      expect((await receive(med, 'MF-1', '2030-01-31', 3)).statusCode).toBe(201);
      const b = await batchOf(med, 'MF-1');
      const v = await visitRx([{ medicationId: med, quantity: 5 }]);
      expectCode(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 6 }]), 400, 'DISPENSE_EXCEEDS_PRESCRIBED');
      expectCode(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 4 }]), 409, 'STOCK_INSUFFICIENT');
      // Partial dispense (FR-PHM-004): what there is now, the rest later.
      const ok = await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 3 }]);
      expect(ok.statusCode, ok.body).toBe(201);
      expect(json(ok)).toMatchObject({ dispenseStatus: 'partially_dispensed', invoice: null });
      expect(json(ok).number).toMatch(/^DSP-\d{6}$/);
      expect((await batchOf(med, 'MF-1')).onHand).toBe(0);
      const detail = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/prescriptions/${v.rxId}`));
      expect(detail.items[0]).toMatchObject({ dispensed: 3, remaining: 2, shortfall: 2, plan: [] });
    });

    it('the database refuses the same even when the service is bypassed', async () => {
      const med = await newMed('Glibenclamide');
      expect((await receive(med, 'GB-1', '2030-01-31', 10)).statusCode).toBe(201);
      const b = await batchOf(med, 'GB-1');
      const v = await visitRx([{ medicationId: med, quantity: 4 }]);
      const header = `insert into dispense (organization_id, site_id, number, prescription_id, patient_id, encounter_id, request_id, dispensed_by)
                      select organization_id, site_id, 'RAW-' || gen_random_uuid(), id, patient_id, encounter_id, gen_random_uuid(), $2 from prescription where id = $1`;
      const line = (q: number, batch = b.id, med2 = med) => [`insert into dispense_line (organization_id, dispense_id, prescription_item_id, medication_id, batch_id, quantity)
                      select $1, d.id, $2, $3, $4, ${q} from dispense d where d.prescription_id = $5 order by d.created_at desc limit 1`, [t.id, v.itemIds[0], med2, batch, v.rxId]] as [string, unknown[]];
      await expect(sqlTx([[header, [v.rxId, t.pharmacist.userId]], line(5)])).rejects.toThrow(/DISPENSE_EXCEEDS_PRESCRIBED/);
      // Another item than prescribed without a recorded approval.
      const other = await newMed('Gliclazide');
      expect((await receive(other, 'GZ-1', '2030-01-31', 10)).statusCode).toBe(201);
      const ob = await batchOf(other, 'GZ-1');
      await expect(sqlTx([[header, [v.rxId, t.pharmacist.userId]], line(1, ob.id, other)])).rejects.toThrow(/SUBSTITUTION_APPROVAL_REQUIRED/);
      // A batch of another item.
      await expect(sqlTx([[header, [v.rxId, t.pharmacist.userId]], line(1, ob.id)])).rejects.toThrow(/DISPENSE_INVALID/);
      // A draft prescription is not dispensed.
      const e = json(await as(t.doctor, 'POST', '/v1/encounters', { patientId: t.clinical.patientId }));
      const draft = json(await as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [{ medicationId: med, dose: 1, frequency: 'daily', quantity: 1 }] }));
      await expect(sqlTx([[header, [draft.id, t.pharmacist.userId]]])).rejects.toThrow(/PRESCRIPTION_NOT_FINAL/);
      expect((await batchOf(med, 'GB-1')).onHand).toBe(10);
    });

    it('two counters dispensing the same line at once: one wins, the stock moves once', async () => {
      const med = await newMed('Captopril');
      expect((await receive(med, 'CP-1', '2030-01-31', 50)).statusCode).toBe(201);
      const b = await batchOf(med, 'CP-1');
      const v = await visitRx([{ medicationId: med, quantity: 10 }]);
      const rs = await Promise.all([1, 2, 3].map(() => dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 10 }])));
      expect(rs.filter((r) => r.statusCode === 201)).toHaveLength(1);
      for (const r of rs.filter((x) => x.statusCode !== 201)) expect(['DISPENSE_EXCEEDS_PRESCRIBED', 'CONCURRENT_UPDATE'], r.body).toContain(json(r).code);
      expect((await batchOf(med, 'CP-1')).onHand).toBe(40);
    });

    it('two prescriptions racing for the last units of a batch: stock never goes below zero', async () => {
      const med = await newMed('Amlodipine');
      expect((await receive(med, 'AM-1', '2030-01-31', 5)).statusCode).toBe(201);
      const b = await batchOf(med, 'AM-1');
      const v1 = await visitRx([{ medicationId: med, quantity: 5 }]);
      const v2 = await visitRx([{ medicationId: med, quantity: 5 }]);
      const rs = await Promise.all([dispense(v1.rxId, [{ prescriptionItemId: v1.itemIds[0], batchId: b.id, quantity: 5 }]), dispense(v2.rxId, [{ prescriptionItemId: v2.itemIds[0], batchId: b.id, quantity: 5 }])]);
      expect(rs.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(json(rs.find((r) => r.statusCode === 409)!).code).toBe('STOCK_INSUFFICIENT');
      const card = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/stock/${med}`));
      expect(card.onHand).toBe(0);
      expect(card.movements.every((m: { batchBalance: number }) => m.batchBalance >= 0)).toBe(true);
    });

    it('two lines of one item share its batches in the plan; the plan as suggested is dispensable', async () => {
      const med = await newMed('Paracetamol');
      expect((await receive(med, 'PC-1', '2030-01-31', 15)).statusCode).toBe(201);
      const b = await batchOf(med, 'PC-1');
      const v = await visitRx([{ medicationId: med, quantity: 10 }, { medicationId: med, quantity: 10 }]);
      const d = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/prescriptions/${v.rxId}`));
      expect(d.items.map((i: { plan: unknown; shortfall: number }) => [i.plan, i.shortfall])).toEqual([[[{ batchId: b.id, quantity: 10 }], 0], [[{ batchId: b.id, quantity: 5 }], 5]]);
      const lines = d.items.flatMap((i: { id: string; plan: { batchId: string; quantity: number }[] }) => i.plan.map((p) => ({ prescriptionItemId: i.id, ...p })));
      const r = await dispense(v.rxId, lines);
      expect(r.statusCode, r.body).toBe(201);
      expect(json(r).dispenseStatus).toBe('partially_dispensed');
    });

    it('the doctor cancelling while the pharmacist dispenses: one waits for the other, never a deadlock', async () => {
      const med = await newMed('Metronidazole');
      expect((await receive(med, 'MZ-1', '2030-01-31', 100)).statusCode).toBe(201);
      const b = await batchOf(med, 'MZ-1');
      for (let n = 0; n < 4; n++) {
        const v = await visitRx([{ medicationId: med, quantity: 6 }]);
        const [c, d] = await Promise.all([
          as(t.doctor, 'POST', `/v1/prescriptions/${v.rxId}/cancel`, { reason: 'Changed therapy' }),
          dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 3 }]),
        ]);
        expect([c.statusCode, d.statusCode], `${c.body} ${d.body}`).not.toContain(500);
        expect([json(c).code, json(d).code]).not.toContain('CONCURRENT_UPDATE');
        if (d.statusCode !== 201) expect(json(d).code).toBe('PRESCRIPTION_CANCELLED');
        expect(c.statusCode, c.body).toBe(200);
      }
    });

    it('labels, receipts and adjustments of a site are not shown to staff of another site', async () => {
      const branch = (json(await as(t.admin, 'GET', '/v1/sites')) as unknown as { id: string; code: string }[]).find((x) => x.code === 'BR2')!;
      const elsewhere = await makeUser('pharmacy', branch.id);
      expect(json(await as(elsewhere, 'GET', `/v1/pharmacy/dispenses/${t.pharmacy.dispenseId}/label`)).code).toBe('SITE_FORBIDDEN');
      expect(json(await as(elsewhere, 'GET', `/v1/pharmacy/receipts/${t.pharmacy.receiptId}`)).code).toBe('SITE_FORBIDDEN');
      expect(json(await as(elsewhere, 'GET', `/v1/pharmacy/adjustments/${t.pharmacy.adjustmentId}`)).code).toBe('SITE_FORBIDDEN');
      expect(json(await as(elsewhere, 'GET', `/v1/pharmacy/prescriptions/${t.pharmacy.prescriptionId}`)).code).toBe('SITE_FORBIDDEN');
      expect(json(await dispenseAs(elsewhere, t.pharmacy.prescriptionId, [{ prescriptionItemId: t.pharmacy.prescriptionItemId, batchId: t.pharmacy.batchId, quantity: 1 }])).code).toBe('SITE_FORBIDDEN');
    });

    it('a replayed dispensing happens once', async () => {
      const med = await newMed('Simvastatin');
      expect((await receive(med, 'SV-1', '2030-01-31', 20)).statusCode).toBe(201);
      const b = await batchOf(med, 'SV-1');
      const v = await visitRx([{ medicationId: med, quantity: 6 }]);
      const body = { requestId: randomUUID(), allergiesReviewed: true, lines: [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 6 }] };
      const [a, c] = await Promise.all([as(t.pharmacist, 'POST', `/v1/pharmacy/prescriptions/${v.rxId}/dispense`, body), as(t.pharmacist, 'POST', `/v1/pharmacy/prescriptions/${v.rxId}/dispense`, body)]);
      expect([a.statusCode, c.statusCode], `${a.body} ${c.body}`).toEqual([201, 201]);
      expect(json(a).id).toBe(json(c).id);
      expect(json(a).dispenseStatus).toBe('dispensed');
      expect((await batchOf(med, 'SV-1')).onHand).toBe(14);
      expectCode(await as(t.pharmacist, 'POST', `/v1/pharmacy/prescriptions/${v.rxId}/dispense`, { ...body, lines: [{ ...body.lines[0], quantity: 5 }] }), 409, 'REQUEST_ID_REUSED');
    });

    it('substitution needs a prescriber\'s approval and re-checks allergies (UC-04)', async () => {
      const prescribed = await newMed('Cefadroxil');
      const sub = await newMed('Penicillin V');
      expect((await receive(sub, 'PV-1', '2030-01-31', 10)).statusCode).toBe(201);
      const sb = await batchOf(sub, 'PV-1');
      const v = await visitRx([{ medicationId: prescribed, quantity: 4 }]);
      const line = { prescriptionItemId: v.itemIds[0], batchId: sb.id, quantity: 4, medicationId: sub };
      expectCode(await dispense(v.rxId, [line]), 400, 'SUBSTITUTION_APPROVAL_REQUIRED');
      expectCode(await dispense(v.rxId, [{ ...line, substitution: { reason: 'Out of stock', approvedBy: t.pharmacist.userId } }]), 400, 'APPROVER_INVALID');
      const warned = await dispense(v.rxId, [{ ...line, substitution: { reason: 'Out of stock', approvedBy: t.doctor.userId } }]);
      expectCode(warned, 409, 'ALLERGY_WARNING');
      expect(json(warned).matches[0]).toMatchObject({ substance: 'Penicillin' });
      const ok = await dispense(v.rxId, [{ ...line, substitution: { reason: 'Out of stock, approved by phone', approvedBy: t.doctor.userId } }], { allergyOverrideReason: 'Prescriber confirmed tolerance' });
      expect(ok.statusCode, ok.body).toBe(201);
      const d = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/prescriptions/${v.rxId}`));
      expect(d.dispenses[0].lines[0]).toMatchObject({ substitution: true, substitutionReason: 'Out of stock, approved by phone', approvedByName: `Dr ${t.marker}` });
      expect(d.dispenses[0].allergyOverrideReason).toBe('Prescriber confirmed tolerance');
      // The prescribed item itself is never a "substitution".
      expect((await receive(prescribed, 'CF-1', '2030-01-31', 5)).statusCode).toBe(201);
      const cb = await batchOf(prescribed, 'CF-1');
      const v2 = await visitRx([{ medicationId: prescribed, quantity: 1 }]);
      expectCode(await dispense(v2.rxId, [{ prescriptionItemId: v2.itemIds[0], batchId: cb.id, quantity: 1, substitution: { reason: 'x'.repeat(5), approvedBy: t.doctor.userId } }]), 400, 'DISPENSE_INVALID');
    });

    it('a free-text line is dispensed as a catalog item the pharmacist chooses', async () => {
      const med = await newMed('Antacid');
      expect((await receive(med, 'AN-1', '2030-01-31', 10)).statusCode).toBe(201);
      const b = await batchOf(med, 'AN-1');
      const v = await visitRx([{ medicationName: `Antacid syrup ${run}`, quantity: 2 }]);
      expectCode(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 2 }]), 400, 'MEDICATION_REQUIRED');
      const ok = await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 2, medicationId: med }]);
      expect(ok.statusCode, ok.body).toBe(201);
      expect(json(ok).dispenseStatus).toBe('dispensed');
    });

    it('closing the rest: off the worklist, nothing more dispensed, nothing left to cancel', async () => {
      const med = await newMed('Omeprazole');
      expect((await receive(med, 'OM-1', '2030-01-31', 10)).statusCode).toBe(201);
      const b = await batchOf(med, 'OM-1');
      const v = await visitRx([{ medicationId: med, quantity: 8 }]);
      expectCode(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 8 }], { closeRemainder: { reason: 'nothing left' } }), 400, 'NOTHING_TO_CLOSE');
      const r = await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 3 }], { closeRemainder: { reason: 'Patient buys the rest elsewhere' } });
      expect(r.statusCode, r.body).toBe(201);
      expect(json(r)).toMatchObject({ dispenseStatus: 'dispensed', closesRemainder: true });
      const wl = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/worklist'));
      expect(wl.prescriptions.map((x: { id: string }) => x.id)).not.toContain(v.rxId);
      expectCode(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 1 }]), 409, 'PRESCRIPTION_CLOSED');
      expectCode(await as(t.doctor, 'POST', `/v1/prescriptions/${v.rxId}/cancel`, { reason: 'too late' }), 409, 'PRESCRIPTION_DISPENSED');
      // Clinicians see how far it was dispensed (BRD §7.1).
      const rx = json(await as(t.doctor, 'GET', `/v1/prescriptions/${v.rxId}`));
      expect(rx).toMatchObject({ dispenseStatus: 'dispensed', dispenseCloseReason: 'Patient buys the rest elsewhere' });
      expect(rx.items[0].dispensedQuantity).toBe(3);
      // Closing without dispensing anything.
      const v2 = await visitRx([{ medicationId: med, quantity: 1 }]);
      const c = await dispense(v2.rxId, [], { closeRemainder: { reason: 'Patient declined' } });
      expect(c.statusCode, c.body).toBe(201);
      expect(json(c).dispenseStatus).toBe('closed');
      expect((await as(t.pharmacist, 'POST', `/v1/pharmacy/prescriptions/${v2.rxId}/dispense`, { requestId: randomUUID(), allergiesReviewed: true, lines: [] })).statusCode).toBe(400);
    });

    it('a prescription cancelled by the doctor leaves the worklist and is not dispensed; a partly dispensed one can be cancelled', async () => {
      const med = await newMed('Ibuprofen');
      expect((await receive(med, 'IB-1', '2030-01-31', 10)).statusCode).toBe(201);
      const b = await batchOf(med, 'IB-1');
      const v = await visitRx([{ medicationId: med, quantity: 6 }]);
      expect((await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 2 }])).statusCode).toBe(201);
      const c = await as(t.doctor, 'POST', `/v1/prescriptions/${v.rxId}/cancel`, { reason: 'Changed therapy' });
      expect(c.statusCode, c.body).toBe(200);
      expect(json(await as(t.pharmacist, 'GET', '/v1/pharmacy/worklist')).prescriptions.map((x: { id: string }) => x.id)).not.toContain(v.rxId);
      expectCode(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 1 }]), 409, 'PRESCRIPTION_CANCELLED');
      const d = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/prescriptions/${v.rxId}`));
      expect(d.prescription).toMatchObject({ status: 'cancelled', dispenseStatus: 'cancelled', dispensable: false, cancelReason: 'Changed therapy' });
      expect(d.items[0].dispensed).toBe(2);
    });

    it('an expired batch is never dispensed — judged by the site\'s calendar', async () => {
      const site = (json(await as(t.admin, 'GET', '/v1/sites')) as unknown as { id: string; timezone: string | null }[]).find((s) => s.id === t.siteId)!;
      const med = await newMed('Vitamin C');
      try {
        // Receive a batch that expires "today" at UTC−12, then move the site to UTC+14: there
        // it is already a later day, and the batch has expired.
        expect((await as(t.admin, 'PATCH', `/v1/sites/${t.siteId}`, { timezone: 'Etc/GMT+12' })).statusCode).toBe(200);
        const west = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/alerts')).today;
        expect((await receive(med, 'VC-1', west, 10, { receivedOn: west })).statusCode).toBe(201);
        expect((await as(t.admin, 'PATCH', `/v1/sites/${t.siteId}`, { timezone: 'Pacific/Kiritimati' })).statusCode).toBe(200);
        const b = await batchOf(med, 'VC-1');
        expect(b.expired).toBe(true);
        const v = await visitRx([{ medicationId: med, quantity: 2 }]);
        expectCode(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 2 }]), 409, 'BATCH_EXPIRED');
        const header = `insert into dispense (organization_id, site_id, number, prescription_id, patient_id, encounter_id, request_id, dispensed_by)
                        select organization_id, site_id, 'RAW-' || gen_random_uuid(), id, patient_id, encounter_id, gen_random_uuid(), $2 from prescription where id = $1`;
        await expect(sqlTx([[header, [v.rxId, t.pharmacist.userId]], [`insert into dispense_line (organization_id, dispense_id, prescription_item_id, medication_id, batch_id, quantity)
              select $1, d.id, $2, $3, $4, 1 from dispense d where d.prescription_id = $5`, [t.id, v.itemIds[0], med, b.id, v.rxId]]])).rejects.toThrow(/BATCH_EXPIRED/);
        // The review shows it, never plans it; alerts list it; it can still be written off.
        const d = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/prescriptions/${v.rxId}`));
        expect(d.items[0]).toMatchObject({ plan: [], shortfall: 2 });
        expect(d.items[0].batches[0]).toMatchObject({ batchNo: 'VC-1', expired: true });
        const alerts = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/alerts'));
        expect(alerts.expired.map((x: { batchId: string }) => x.batchId)).toContain(b.id);
        const off = await as(t.pharmacist, 'POST', '/v1/pharmacy/adjustments', { requestId: randomUUID(), kind: 'adjustment', reason: 'Expired — destroyed', lines: [{ batchId: b.id, systemQuantity: 10, quantity: -10 }] });
        expect(off.statusCode, off.body).toBe(201);
      } finally {
        await as(t.admin, 'PATCH', `/v1/sites/${t.siteId}`, { timezone: site.timezone });
      }
    });

    it('the label carries the instructions, quantity and batches (UC-04 step 6)', async () => {
      const l = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/dispenses/${t.pharmacy.dispenseId}/label`));
      expect(l.number).toMatch(/^DSP-/);
      expect(l.patient).toMatchObject({ displayName: expect.stringContaining(t.marker) });
      expect(l.labels[0]).toMatchObject({ quantity: 5, unit: 'capsule', batches: [{ batchNo: `B-${t.marker}`, expiryDate: '2030-12-31', quantity: 5 }] });
      expect(l.labels[0].how).toMatchObject({ frequency: '3x daily', instructions: `After meals ${t.marker}` });
    });

    it('roles: a doctor reviews but does not dispense; registration sees nothing', async () => {
      expect((await as(t.doctor, 'GET', `/v1/pharmacy/prescriptions/${t.pharmacy.prescriptionId}`)).statusCode).toBe(200);
      expect((await as(t.doctor, 'POST', `/v1/pharmacy/prescriptions/${t.pharmacy.prescriptionId}/dispense`, { requestId: randomUUID(), allergiesReviewed: true, lines: [] })).statusCode).toBe(403);
      expect((await as(t.staff, 'GET', '/v1/pharmacy/worklist')).statusCode).toBe(403);
    });
  });

  describe('adjustments and stock counts (FR-PHM-009)', () => {
    it('an adjustment needs a reason and the quantity the person saw; never below zero', async () => {
      const med = await newMed('Zinc');
      expect((await receive(med, 'ZN-1', '2030-01-31', 10)).statusCode).toBe(201);
      const b = await batchOf(med, 'ZN-1');
      const post = (lines: unknown[], extra: Record<string, unknown> = {}) => as(t.pharmacist, 'POST', '/v1/pharmacy/adjustments', { requestId: randomUUID(), kind: 'adjustment', reason: 'Broken bottles', lines, ...extra });
      expect((await post([{ batchId: b.id, systemQuantity: 10, quantity: -2 }], { reason: '' })).statusCode).toBe(400);
      expectCode(await post([{ batchId: b.id, systemQuantity: 9, quantity: -2 }]), 409, 'STOCK_CHANGED');
      expectCode(await post([{ batchId: b.id, systemQuantity: 10, quantity: -11 }]), 409, 'STOCK_INSUFFICIENT');
      expectCode(await post([{ batchId: b.id, systemQuantity: 10, quantity: -1 }, { batchId: b.id, systemQuantity: 10, quantity: -1 }]), 400, 'DUPLICATE_BATCH');
      const ok = await post([{ batchId: b.id, systemQuantity: 10, quantity: -2 }]);
      expect(ok.statusCode, ok.body).toBe(201);
      expect(json(ok).number).toMatch(/^ADJ-/);
      expect((await batchOf(med, 'ZN-1')).onHand).toBe(8);
    });

    it('a stock count posts counted − system; a matching count is recorded without a movement', async () => {
      const med = await newMed('Folic acid');
      expect((await receive(med, 'FA-1', '2030-01-31', 30)).statusCode).toBe(201);
      expect((await receive(med, 'FA-2', '2031-01-31', 12)).statusCode).toBe(201);
      const b1 = await batchOf(med, 'FA-1');
      const b2 = await batchOf(med, 'FA-2');
      const r = await as(t.pharmacist, 'POST', '/v1/pharmacy/adjustments', { requestId: randomUUID(), kind: 'opname', reason: `Monthly count ${run}`, lines: [{ batchId: b1.id, systemQuantity: 30, countedQuantity: 27.5 }, { batchId: b2.id, systemQuantity: 12, countedQuantity: 12 }] });
      expect(r.statusCode, r.body).toBe(201);
      expect(json(r).number).toMatch(/^OPN-/);
      expect(json(r).lines.map((l: { quantity: number }) => l.quantity)).toEqual([-2.5, 0]);
      const card = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/stock/${med}`));
      expect(card.onHand).toBe(39.5);
      expect(card.movements.filter((m: { kind: string }) => m.kind === 'opname')).toHaveLength(1);
      expect(card.movements[0]).toMatchObject({ kind: 'opname', quantity: -2.5, itemBalance: 39.5, reference: { type: 'adjustment', detail: `Monthly count ${run}` } });
      // The database alone: a count whose change is not counted − system.
      await expect(sqlTx([
        [`insert into stock_adjustment (organization_id, site_id, number, kind, reason, request_id, created_by) values ($1, $2, 'RAW-${run}', 'opname', 'raw count', gen_random_uuid(), $3)`, [t.id, t.siteId, t.pharmacist.userId]],
        [`insert into stock_adjustment_line (organization_id, adjustment_id, batch_id, system_quantity, counted_quantity, quantity) select $1, id, $2, 12, 10, 5 from stock_adjustment where number = 'RAW-${run}'`, [t.id, b2.id]],
      ])).rejects.toThrow(/ADJUSTMENT_INVALID/);
    });
  });

  describe('stock overview and alerts (FR-PHM-008)', () => {
    it('quantities add up exactly (no floating point)', async () => {
      const med = await newMed('Lidocaine gel');
      expect((await receive(med, 'LG-1', '2030-01-31', '0.1')).statusCode).toBe(201);
      expect((await receive(med, 'LG-2', '2030-02-28', '0.2')).statusCode).toBe(201);
      expect(json(await as(t.pharmacist, 'GET', `/v1/pharmacy/stock/${med}`)).onHand).toBe(0.3);
    });

    it('a minimum of 0 alerts when the item runs out', async () => {
      const med = await newMed('Oral rehydration salts');
      expect((await as(t.admin, 'PATCH', `/v1/medications/${med}`, { minStock: 0 })).statusCode).toBe(200);
      expect(json(await as(t.pharmacist, 'GET', '/v1/pharmacy/alerts')).low.map((x: { medicationId: string }) => x.medicationId)).toContain(med);
      expect((await receive(med, 'ORS-1', '2030-01-31', 1)).statusCode).toBe(201);
      expect(json(await as(t.pharmacist, 'GET', '/v1/pharmacy/alerts')).low.map((x: { medicationId: string }) => x.medicationId)).not.toContain(med);
    });

    it('low stock at or below the minimum, batches near expiry', async () => {
      const med = await newMed('Salbutamol');
      expect((await as(t.admin, 'PATCH', `/v1/medications/${med}`, { minStock: 10, itemType: 'drug' })).statusCode).toBe(200);
      const soon = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
      expect((await receive(med, 'SB-1', soon, 10)).statusCode).toBe(201);
      const alerts = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/alerts'));
      expect(alerts.low.find((x: { medicationId: string }) => x.medicationId === med)).toMatchObject({ minStock: 10, usable: 10 });
      expect(alerts.nearExpiry.find((x: { medicationId: string }) => x.medicationId === med)).toMatchObject({ batchNo: 'SB-1', daysToExpiry: 30 });
      const low = json(await as(t.pharmacist, 'GET', '/v1/pharmacy/stock?filter=low'));
      expect(low.items.map((x: { medicationId: string }) => x.medicationId)).toContain(med);
      const all = json(await as(t.pharmacist, 'GET', `/v1/pharmacy/stock?q=${encodeURIComponent(`salbutamol ${run}`)}`));
      expect(all.items).toHaveLength(1);
      expect(all.items[0]).toMatchObject({ onHand: 10, usable: 10, low: true, nearExpiry: true, nearestExpiry: soon, minStock: 10 });
      // The seed item has 94 + 4 against a minimum of 20: not low.
      expect(alerts.low.map((x: { medicationId: string }) => x.medicationId)).not.toContain(t.pharmacy.medicationId);
      // A consumable is part of the same master (FR-PHM-001).
      const c = json(await as(t.admin, 'POST', '/v1/medications', { name: `Syringe 3 ml ${run}`, itemType: 'consumable', dispenseUnit: 'piece', minStock: 5 }));
      expect(c).toMatchObject({ itemType: 'consumable', minStock: 5 });
    });
  });

  describe('charges follow what is dispensed (FR-PHM-003, FR-BIL-003, UAT-009)', () => {
    afterAll(async () => setConfig('billing.prescription_charges', 'dispensed'));

    it('charging what is dispensed is the default', async () => {
      const cfg = json(await as(t.admin, 'GET', '/v1/config')) as unknown as { key: string; value: unknown; source?: string }[];
      expect(cfg.find((e) => e.key === 'billing.prescription_charges')?.value).toBe('dispensed');
    });

    it('"prescribed" mode: dispensing leaves invoices alone', async () => {
      await setConfig('billing.prescription_charges', 'prescribed');
      const med = await newMed('Domperidone', 300);
      expect((await receive(med, 'DP-1', '2030-01-31', 20)).statusCode).toBe(201);
      const b = await batchOf(med, 'DP-1');
      const v = await visitRx([{ medicationId: med, quantity: 10 }]);
      const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v.encounterId }));
      const before = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(before.lines.filter((l: { source: string }) => l.source === 'prescription')).toHaveLength(1);
      expect((await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 4 }])).statusCode).toBe(201);
      const after = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(after.invoice.totalMinor).toBe(before.invoice.totalMinor);
      expect(after.pendingDispense).toBe(0);
    });

    it('"dispensed" mode: lines arrive on the draft as dispensed, once; a final invoice gets a follow-up bill', async () => {
      await setConfig('billing.prescription_charges', 'dispensed');
      const med = await newMed('Ondansetron', 1200);
      expect((await receive(med, 'ON-1', '2030-01-31', 20)).statusCode).toBe(201);
      const b = await batchOf(med, 'ON-1');
      const v = await visitRx([{ medicationId: med, quantity: 10 }]);

      // Invoiced before the pharmacy: no medication yet, and the cashier is told it is pending.
      const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v.encounterId }));
      let view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(view.lines.filter((l: { itemKind: string }) => l.itemKind === 'medication')).toHaveLength(0);
      expect(view.pendingDispense).toBe(1);

      const d1 = await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 4 }]);
      expect(d1.statusCode, d1.body).toBe(201);
      expect(json(d1).invoice).toMatchObject({ id: inv.id, status: 'draft', followUp: false });
      view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      const meds = view.lines.filter((l: { source: string }) => l.source === 'dispense');
      expect(meds).toHaveLength(1);
      expect(meds[0]).toMatchObject({ medicationId: med, quantity: 4, unitPriceMinor: 1200, netMinor: 4800 });
      expect(view.pendingDispense).toBe(1);

      // Re-reading the visit keeps exactly one line per dispensed line.
      const rg = await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/regenerate`, { rowVersion: view.invoice.rowVersion });
      expect(rg.statusCode, rg.body).toBe(200);
      view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(view.lines.filter((l: { source: string }) => l.source === 'dispense')).toHaveLength(1);

      // The database refuses billing it twice, or for more than was dispensed.
      const lineId = view.lines.find((l: { source: string }) => l.source === 'dispense').id;
      await expect(sqlTx([[`insert into invoice_line (organization_id, invoice_id, source, source_id, item_kind, medication_id, description, quantity, price_source)
                             select organization_id, invoice_id, source, source_id, item_kind, medication_id, description, quantity, 'none' from invoice_line where id = $1`, [lineId]]])).rejects.toThrow(/CHARGE_DUPLICATE/);
      expectCode(await as(t.cashier, 'PATCH', `/v1/invoices/${inv.id}/lines/${lineId}`, { quantity: 5, rowVersion: view.invoice.rowVersion }), 409, 'CHARGE_INVALID');

      // The cashier finalizes; the rest is dispensed later → a follow-up draft for the patient.
      const fin = await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/finalize`, { rowVersion: view.invoice.rowVersion });
      expect(fin.statusCode, fin.body).toBe(200);
      const d2 = await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 6 }]);
      expect(d2.statusCode, d2.body).toBe(201);
      const follow = json(d2).invoice;
      expect(follow).toMatchObject({ status: 'draft', followUp: true });
      expect(follow.id).not.toBe(inv.id);
      const fv = json(await as(t.cashier, 'GET', `/v1/invoices/${follow.id}`));
      expect(fv.invoice).toMatchObject({ encounterId: null, patientId: t.clinical.patientId });
      expect(fv.lines.filter((l: { source: string }) => l.source === 'dispense').map((l: { quantity: number }) => l.quantity)).toContain(6);
      // Re-reading a bill without a visit keeps its lines.
      const rg2 = await as(t.cashier, 'POST', `/v1/invoices/${follow.id}/regenerate`, { rowVersion: fv.invoice.rowVersion });
      expect(rg2.statusCode, rg2.body).toBe(200);
      expect(json(await as(t.cashier, 'GET', `/v1/invoices/${follow.id}`)).lines.filter((l: { source: string }) => l.source === 'dispense').map((l: { quantity: number }) => l.quantity)).toContain(6);
    });

    it('switching the setting never charges a prescription line twice', async () => {
      await setConfig('billing.prescription_charges', 'prescribed');
      const med = await newMed('Ciprofloxacin', 500);
      expect((await receive(med, 'CI-1', '2030-01-31', 40)).statusCode).toBe(201);
      const b = await batchOf(med, 'CI-1');
      // (a) charged as prescribed on a final invoice, then dispensed after the switch: no follow-up bill.
      const v1 = await visitRx([{ medicationId: med, quantity: 10 }]);
      const i1 = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v1.encounterId }));
      const fin = await as(t.cashier, 'POST', `/v1/invoices/${i1.id}/finalize`, { rowVersion: json(await as(t.cashier, 'GET', `/v1/invoices/${i1.id}`)).invoice.rowVersion });
      expect(fin.statusCode, fin.body).toBe(200);
      await setConfig('billing.prescription_charges', 'dispensed');
      const d1 = await dispense(v1.rxId, [{ prescriptionItemId: v1.itemIds[0], batchId: b.id, quantity: 10 }]);
      expect(d1.statusCode, d1.body).toBe(201);
      expect(json(d1).invoice).toBeNull();
      // (b) a draft holding the prescribed line: dispensing adds nothing; re-reading the visit
      // replaces the prescribed line by what was dispensed.
      await setConfig('billing.prescription_charges', 'prescribed');
      const v2 = await visitRx([{ medicationId: med, quantity: 10 }]);
      const i2 = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v2.encounterId }));
      await setConfig('billing.prescription_charges', 'dispensed');
      expect((await dispense(v2.rxId, [{ prescriptionItemId: v2.itemIds[0], batchId: b.id, quantity: 4 }])).statusCode).toBe(201);
      let view = json(await as(t.cashier, 'GET', `/v1/invoices/${i2.id}`));
      expect(view.lines.filter((l: { itemKind: string }) => l.itemKind === 'medication').map((l: { source: string; quantity: number }) => [l.source, l.quantity])).toEqual([['prescription', 10]]);
      const presLine = view.lines.find((l: { source: string }) => l.source === 'prescription');
      const dl = (await sqlTx([[`select id from dispense_line where prescription_item_id = $1`, [v2.itemIds[0]]]]))[0]!.rows[0].id;
      await expect(sqlTx([[`insert into invoice_line (organization_id, invoice_id, source, source_id, item_kind, medication_id, description, quantity, price_source) values ($1, $2, 'dispense', $3, 'medication', $4, 'x', 1, 'none')`, [t.id, i2.id, dl, med]]])).rejects.toThrow(/already charged as prescribed/);
      expect(presLine).toBeTruthy();
      const rg = await as(t.cashier, 'POST', `/v1/invoices/${i2.id}/regenerate`, { rowVersion: view.invoice.rowVersion });
      expect(rg.statusCode, rg.body).toBe(200);
      view = json(await as(t.cashier, 'GET', `/v1/invoices/${i2.id}`));
      expect(view.lines.filter((l: { itemKind: string }) => l.itemKind === 'medication').map((l: { source: string; quantity: number }) => [l.source, l.quantity])).toEqual([['dispense', 4]]);
      // …and back: re-reading in "prescribed" mode charges the line the current way — once.
      await setConfig('billing.prescription_charges', 'prescribed');
      const rg2 = await as(t.cashier, 'POST', `/v1/invoices/${i2.id}/regenerate`, { rowVersion: view.invoice.rowVersion });
      expect(rg2.statusCode, rg2.body).toBe(200);
      view = json(await as(t.cashier, 'GET', `/v1/invoices/${i2.id}`));
      expect(view.lines.filter((l: { itemKind: string }) => l.itemKind === 'medication').map((l: { source: string; quantity: number }) => [l.source, l.quantity])).toEqual([['prescription', 10]]);
    });

    it('"prescribed" mode charges what was handed out when the rest was closed or the prescription cancelled', async () => {
      await setConfig('billing.prescription_charges', 'prescribed');
      const med = await newMed('Fluconazole', 700);
      expect((await receive(med, 'FZ-1', '2030-01-31', 40)).statusCode).toBe(201);
      const b = await batchOf(med, 'FZ-1');
      const v = await visitRx([{ medicationId: med, quantity: 10 }]);
      expect((await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 3 }])).statusCode).toBe(201);
      expect((await as(t.doctor, 'POST', `/v1/prescriptions/${v.rxId}/cancel`, { reason: 'Stopped after 3 days' })).statusCode).toBe(200);
      const v2 = await visitRx([{ medicationId: med, quantity: 10 }]);
      expect((await dispense(v2.rxId, [{ prescriptionItemId: v2.itemIds[0], batchId: b.id, quantity: 4 }], { closeRemainder: { reason: 'Patient has the rest at home' } })).statusCode).toBe(201);
      for (const [vv, qty] of [[v, 3], [v2, 4]] as const) {
        const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: vv.encounterId }));
        const view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
        expect(view.lines.filter((l: { itemKind: string }) => l.itemKind === 'medication').map((l: { source: string; quantity: number }) => [l.source, l.quantity])).toEqual([['prescription', qty]]);
      }
    });

    it('lines of a voided follow-up bill are billed again on the next one, never lost', async () => {
      await setConfig('billing.prescription_charges', 'dispensed');
      const med = await newMed('Azithromycin', 2000);
      expect((await receive(med, 'AZ-1', '2030-01-31', 40)).statusCode).toBe(201);
      const b = await batchOf(med, 'AZ-1');
      const v = await visitRx([{ medicationId: med, quantity: 10 }]);
      const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v.encounterId }));
      expect((await as(t.cashier, 'POST', `/v1/invoices/${inv.id}/finalize`, { rowVersion: json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`)).invoice.rowVersion })).statusCode).toBe(200);
      const f1 = json(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 4 }])).invoice;
      expect(f1).toMatchObject({ followUp: true, status: 'draft' });
      expect((await as(t.admin, 'POST', `/v1/invoices/${f1.id}/void`, { reason: 'Wrong bill, redo' })).statusCode).toBe(200);
      // A new bill for the patient collects them …
      const f2 = json(await as(t.cashier, 'POST', '/v1/invoices', { patientId: t.clinical.patientId }));
      const qty = (id: string) => as(t.cashier, 'GET', `/v1/invoices/${id}`).then((r) => json(r).lines.filter((l: { medicationId: string }) => l.medicationId === med).map((l: { quantity: number }) => l.quantity).sort());
      expect(await qty(f2.id)).toEqual([4]);
      // … and the next dispensing adds to that open bill.
      const f3 = json(await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 6 }])).invoice;
      expect(f3.id).toBe(f2.id);
      expect(await qty(f2.id)).toEqual([4, 6]);
    });

    it('"dispensed" mode: a visit invoiced after the pharmacy picks up what was dispensed', async () => {
      await setConfig('billing.prescription_charges', 'dispensed');
      const med = await newMed('Mebendazole', 800);
      expect((await receive(med, 'MB-1', '2030-01-31', 20)).statusCode).toBe(201);
      const b = await batchOf(med, 'MB-1');
      const v = await visitRx([{ medicationId: med, quantity: 6 }]);
      const d = await dispense(v.rxId, [{ prescriptionItemId: v.itemIds[0], batchId: b.id, quantity: 6 }]);
      expect(json(d).invoice).toBeNull();
      const inv = json(await as(t.cashier, 'POST', '/v1/invoices', { encounterId: v.encounterId }));
      const view = json(await as(t.cashier, 'GET', `/v1/invoices/${inv.id}`));
      expect(view.lines.filter((l: { source: string }) => l.source === 'dispense')).toEqual([expect.objectContaining({ medicationId: med, quantity: 6, netMinor: 4800 })]);
      expect(view.lines.filter((l: { source: string }) => l.source === 'prescription')).toHaveLength(0);
      expect(view.pendingDispense).toBe(0);
    });
  });
});
