import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * Payers, guarantors, split billing, claims and receivables over HTTP, plus what the database
 * alone refuses (migration 0011).
 *   FR-BIL-002, 013, 014, 015, 017 · FR-PAT-013 · UC-05 · BR-018, BR-023
 */
describe('payers & split billing', () => {
  let h: Harness;
  let t: Tenant;
  const run = Date.now().toString(36);
  let seq = 0;
  const key = () => `p-${run}-${++seq}-${Math.random().toString(36).slice(2, 8)}`;
  const uniq = () => `${run}${++seq}`;

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const ok = async (p: Promise<LightMyRequestResponse>, code = 200) => {
    const r = await p;
    expect(r.statusCode, r.body).toBe(code);
    return json(r);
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

  /** The clinic's calendar day (the API's), not the test machine's. */
  let clinicToday = '';
  const today = () => clinicToday;
  const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  const service = async (category: string, priceMinor: number | null, payerPrices: Record<string, number> = {}) => {
    const s = await ok(as(t.admin, 'POST', '/v1/billing/services', { code: `P${uniq()}`, name: `Svc ${category} ${seq}`, category }), 201);
    if (priceMinor !== null) await ok(as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor }), 201);
    for (const [priceList, p] of Object.entries(payerPrices)) await ok(as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: p, priceList }), 201);
    return s as { id: string };
  };
  const newPayer = async (covered: string[] = ['consultation', 'laboratory', 'medication'], priceList = `pl_${uniq()}`, contract: Record<string, unknown> = {}) => {
    const p = await ok(as(t.admin, 'POST', '/v1/billing/payers', { code: `PY${uniq()}`, name: `Payer ${seq} ${t.marker}`, kind: 'insurer', priceList }), 201);
    const c = await ok(as(t.admin, 'POST', `/v1/billing/payers/${p.id}/contracts`, { contractNumber: `C-${seq}`, validFrom: '2020-01-01', covered, ...contract }), 201);
    return { id: p.id as string, priceList, contractId: c.id as string };
  };
  const newPatient = async () => (await ok(as(t.staff, 'POST', '/v1/patients', { givenName: 'Ida', familyName: `Insured ${Math.random().toString(36).slice(2, 7)}`, sex: 'female', dateOfBirth: '1985-03-03', duplicatesReviewed: true }), 201)) as { id: string };
  const enrol = async (patientId: string, payerId: string, extra: Record<string, unknown> = {}) =>
    (await ok(as(t.staff, 'POST', `/v1/patients/${patientId}/payers`, { payerId, memberId: `M-${uniq()}`, validFrom: '2020-01-01', ...extra }), 201)) as { id: string; memberId: string };
  const view = async (id: string) => ok(as(t.cashier, 'GET', `/v1/invoices/${id}`));
  /** A manual invoice of the patient with these services. */
  const invoiceWith = async (patientId: string, serviceIds: string[]) => {
    const inv = await ok(as(t.cashier, 'POST', '/v1/invoices', { patientId }), 201);
    for (const serviceId of serviceIds) await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/lines`, { serviceId }), 201);
    return view(inv.id);
  };
  const finalize = async (v: Record<string, any>) => ok(as(t.cashier, 'POST', `/v1/invoices/${v.invoice.id}/finalize`, { rowVersion: v.invoice.rowVersion }));
  const pay = (invoiceId: string, amountMinor: number, extra: Record<string, unknown> = {}) => as(t.cashier, 'POST', `/v1/invoices/${invoiceId}/payments`, { amountMinor, method: 'cash', idempotencyKey: key(), ...extra });
  const lineOf = (v: Record<string, any>, serviceId: string) => v.lines.find((l: { serviceId: string }) => l.serviceId === serviceId);

  /** A split invoice, finalized: consultation (covered, payer price) + administrative (patient). */
  const splitFinal = async () => {
    const py = await newPayer();
    const cons = await service('consultation', 10000, { [py.priceList]: 8000 });
    const adm = await service('administrative', 2000);
    const pt = await newPatient();
    const en = await enrol(pt.id, py.id);
    const v = await invoiceWith(pt.id, [cons.id, adm.id]);
    const f = await finalize(v);
    return { py, cons, adm, pt, en, invoiceId: v.invoice.id as string, claimId: f.claimId as string };
  };

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    clinicToday = (await ok(as(t.cashier, 'GET', '/v1/billing/claims?limit=1'))).today as string;
  });
  afterAll(() => h.close());

  // ============================================================================================
  describe('payer master and contracts (FR-BIL-013)', () => {
    it('a payer has a unique code, a kind and a price list; it is made inactive, never deleted', async () => {
      const code = `UNQ${uniq()}`;
      const p = await ok(as(t.admin, 'POST', '/v1/billing/payers', { code, name: 'Asuransi Sehat', kind: 'insurer', priceList: 'asuransi_sehat', email: 'claims@sehat.test' }), 201);
      expect(p).toMatchObject({ kind: 'insurer', priceList: 'asuransi_sehat', active: true });
      expect(json(await as(t.admin, 'POST', '/v1/billing/payers', { code: code.toLowerCase(), name: 'Dup', kind: 'tpa' })).code).toBe('PAYER_CODE_TAKEN');
      expect(json(await as(t.admin, 'POST', '/v1/billing/payers', { code: `X${uniq()}`, name: 'Bad list', kind: 'other', priceList: 'Self Pay' })).code).toBe('VALIDATION_FAILED');
      expect(await ok(as(t.admin, 'PATCH', `/v1/billing/payers/${p.id}`, { active: false, phone: '+62 21 555' }))).toMatchObject({ active: false, phone: '+62 21 555' });
      const list = (await ok(as(t.cashier, 'GET', '/v1/billing/payers'))).payers as { id: string }[];
      expect(list.map((x) => x.id)).not.toContain(p.id);
      expect(((await ok(as(t.admin, 'GET', '/v1/billing/payers?all=true'))).payers as { id: string }[]).map((x) => x.id)).toContain(p.id);
      await expect(sqlAsTenant(`delete from payer where id = $1`, [p.id])).rejects.toMatchObject({ code: '42501' });
    });

    it('a new contract ends the open one the day before; overlaps are refused; only the end of a contract changes', async () => {
      const py = await newPayer(['consultation'], `pl_${uniq()}`, { validFrom: '2024-01-01' });
      const next = await ok(as(t.admin, 'POST', `/v1/billing/payers/${py.id}/contracts`, { contractNumber: 'C-2', validFrom: '2025-07-01', covered: ['consultation', 'laboratory'] }), 201);
      expect(next.endedContractId).toBe(py.contractId);
      const detail = await ok(as(t.admin, 'GET', `/v1/billing/payers/${py.id}`));
      expect(detail.contracts.map((c: { validFrom: string; validTo: string | null }) => [c.validFrom, c.validTo])).toEqual([['2025-07-01', null], ['2024-01-01', '2025-06-30']]);
      expect(json(await as(t.admin, 'POST', `/v1/billing/payers/${py.id}/contracts`, { validFrom: '2025-01-01', validTo: '2025-12-31', covered: ['other'] })).code).toBe('CONTRACT_OVERLAP');
      expect(json(await as(t.admin, 'PATCH', `/v1/billing/payer-contracts/${py.contractId}`, { validTo: '2025-08-01' })).code).toBe('CONTRACT_OVERLAP');
      expect(await ok(as(t.admin, 'PATCH', `/v1/billing/payer-contracts/${next.id}`, { validTo: '2030-12-31' }))).toMatchObject({ validTo: '2030-12-31' });
      expect(json(await as(t.admin, 'POST', `/v1/billing/payers/${py.id}/contracts`, { validFrom: '2026-01-01', validTo: '2025-01-01', covered: ['other'] })).code).toBe('VALIDATION_FAILED');
      // A contract with an end does not end the open one (the time after it would be uncovered).
      const other = await newPayer(['consultation'], `pl_${uniq()}`, { validFrom: '2024-01-01' });
      expect(json(await as(t.admin, 'POST', `/v1/billing/payers/${other.id}/contracts`, { validFrom: '2025-07-01', validTo: '2025-12-31', covered: ['laboratory'] })).code).toBe('CONTRACT_OVERLAP');
      expect((await ok(as(t.admin, 'GET', `/v1/billing/payers/${other.id}`))).contracts).toHaveLength(1);
      await expect(sqlAsTenant(`update payer_contract set covered = '{other}' where id = $1`, [next.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CONTRACT_LOCKED') });
      await expect(sqlAsTenant(`delete from payer_contract where id = $1`, [next.id])).rejects.toMatchObject({ code: '42501' });
    });

    it('only the configuration manager keeps payers; front desk and cashier read them', async () => {
      expect((await as(t.cashier, 'POST', '/v1/billing/payers', { code: `C${uniq()}`, name: 'x', kind: 'other' })).statusCode).toBe(403);
      expect((await as(t.staff, 'POST', '/v1/billing/payers', { code: `C${uniq()}`, name: 'x', kind: 'other' })).statusCode).toBe(403);
      expect((await as(t.staff, 'GET', '/v1/billing/payers')).statusCode).toBe(200);
      expect((await as(t.pharmacist, 'GET', '/v1/billing/payers')).statusCode).toBe(403);
    });
  });

  // ============================================================================================
  describe('guarantors of a patient (FR-PAT-013)', () => {
    it('member id and validity; one active member id per payer; judged on a date', async () => {
      const py = await newPayer();
      const a = await newPatient();
      const b = await newPatient();
      const en = await enrol(a.id, py.id, { memberId: 'GOLD-001', plan: 'Gold', validTo: dayOffset(-1) });
      expect(json(await as(t.staff, 'POST', `/v1/patients/${b.id}/payers`, { payerId: py.id, memberId: 'gold-001', validFrom: '2020-01-01' })).code).toBe('MEMBER_ID_TAKEN');
      const list = await ok(as(t.staff, 'GET', `/v1/patients/${a.id}/payers`));
      expect(list.enrolments[0]).toMatchObject({ patientPayerId: en.id, memberId: 'GOLD-001', plan: 'Gold', valid: false, problem: 'ENROLMENT_EXPIRED' });
      const past = await ok(as(t.staff, 'GET', `/v1/patients/${a.id}/payers?on=2021-06-01`));
      expect(past.enrolments[0]).toMatchObject({ valid: true, covered: ['consultation', 'laboratory', 'medication'] });
      // Renewed: the end moves; a deactivated enrolment frees its member id.
      expect(await ok(as(t.staff, 'PATCH', `/v1/patient-payers/${en.id}`, { validTo: null }))).toMatchObject({ validTo: null });
      expect((await ok(as(t.staff, 'GET', `/v1/patients/${a.id}/payers`))).enrolments[0].valid).toBe(true);
      await ok(as(t.staff, 'PATCH', `/v1/patient-payers/${en.id}`, { active: false }));
      expect((await ok(as(t.staff, 'GET', `/v1/patients/${a.id}/payers`))).enrolments[0]).toMatchObject({ valid: false, problem: 'ENROLMENT_INACTIVE' });
      await enrol(b.id, py.id, { memberId: 'GOLD-001' });
      expect(json(await as(t.staff, 'PATCH', `/v1/patient-payers/${en.id}`, { validFrom: '2030-01-01', validTo: '2029-01-01' })).code).toBe('INPUT_INVALID');
      await expect(sqlAsTenant(`update patient_payer set patient_id = $2 where id = $1`, [en.id, b.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('ENROLMENT_LOCKED') });
      await expect(sqlAsTenant(`delete from patient_payer where id = $1`, [en.id])).rejects.toMatchObject({ code: '42501' });
    });

    it('an inactive payer takes no new enrolments; a payer without a contract covers nothing', async () => {
      const py = await newPayer();
      const pt = await newPatient();
      await ok(as(t.admin, 'PATCH', `/v1/billing/payers/${py.id}`, { active: false }));
      expect(json(await as(t.staff, 'POST', `/v1/patients/${pt.id}/payers`, { payerId: py.id, memberId: 'X1', validFrom: '2020-01-01' })).code).toBe('PAYER_INACTIVE');
      const bare = await ok(as(t.admin, 'POST', '/v1/billing/payers', { code: `BARE${uniq()}`, name: 'No contract', kind: 'corporate' }), 201);
      await enrol(pt.id, bare.id);
      expect((await ok(as(t.staff, 'GET', `/v1/patients/${pt.id}/payers`))).enrolments[0]).toMatchObject({ valid: false, problem: 'NO_CONTRACT' });
    });

    it('the pharmacy and the doctor do not change guarantors', async () => {
      const py = await newPayer();
      const pt = await newPatient();
      expect((await as(t.pharmacist, 'POST', `/v1/patients/${pt.id}/payers`, { payerId: py.id, memberId: 'Z', validFrom: '2020-01-01' })).statusCode).toBe(403);
      expect((await as(t.doctor, 'POST', `/v1/patients/${pt.id}/payers`, { payerId: py.id, memberId: 'Z', validFrom: '2020-01-01' })).statusCode).toBe(403);
    });
  });

  // ============================================================================================
  describe('price list by payer (FR-BIL-002)', () => {
    it('a payer list has its own prices, history and overlap rule; items without one fall back to self-pay', async () => {
      const list = `pl_${uniq()}`;
      const s = await service('laboratory', 7000, { [list]: 5500 });
      const plain = await service('laboratory', 4000);
      const onList = (await ok(as(t.admin, 'GET', `/v1/billing/services?priceList=${list}`))) as unknown as { id: string; priceMinor: number | null; selfPayMinor: number | null }[];
      expect(onList.find((x) => x.id === s.id)).toMatchObject({ priceMinor: 5500, selfPayMinor: 7000 });
      expect(onList.find((x) => x.id === plain.id)).toMatchObject({ priceMinor: null, selfPayMinor: 4000 });
      expect(((await ok(as(t.admin, 'GET', '/v1/billing/services'))) as unknown as { id: string; priceMinor: number }[]).find((x) => x.id === s.id)!.priceMinor).toBe(7000);
      const hist = (await ok(as(t.admin, 'GET', `/v1/billing/tariffs?itemKind=service&itemId=${s.id}&priceList=${list}`))) as unknown as { payerType: string; priceMinor: number }[];
      expect(hist.map((x) => [x.payerType, x.priceMinor])).toEqual([[list, 5500]]);
      // A second price on the same list closes the first; the self-pay list is untouched.
      await ok(as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: s.id, priceMinor: 5000, priceList: list }), 201);
      const all = (await ok(as(t.admin, 'GET', `/v1/billing/tariffs?itemKind=service&itemId=${s.id}`))) as unknown as { payerType: string; effectiveTo: string | null }[];
      expect(all.filter((x) => x.payerType === 'self_pay' && x.effectiveTo === null)).toHaveLength(1);
      expect(all.filter((x) => x.payerType === list && x.effectiveTo === null)).toHaveLength(1);
      const lists = (await ok(as(t.admin, 'GET', '/v1/billing/price-lists'))) as unknown as { key: string }[];
      expect(lists.map((x) => x.key)).toEqual(expect.arrayContaining(['self_pay', list]));
    });
  });

  // ============================================================================================
  describe('split billing (FR-BIL-014, UC-05, BR-023)', () => {
    it('the only valid guarantor is taken; covered lines to the payer at its prices, the rest to the patient', async () => {
      const py = await newPayer(['consultation', 'medication']);
      const cons = await service('consultation', 10000, { [py.priceList]: 8000 });
      const lab = await service('laboratory', 6000, { [py.priceList]: 5000 });
      const pt = await newPatient();
      const en = await enrol(pt.id, py.id);
      const v = await invoiceWith(pt.id, [cons.id, lab.id]);
      expect(v.invoice).toMatchObject({ payerId: py.id, patientPayerId: en.id });
      expect(v.guarantor).toMatchObject({ patientPayerId: en.id, memberId: en.memberId, valid: true, priceList: py.priceList });
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'payer', unitPriceMinor: 8000, priceList: py.priceList, payerOverrideReason: null });
      // Laboratory is not covered by this contract: the patient pays the self-pay price, not the payer's.
      expect(lineOf(v, lab.id)).toMatchObject({ payer: 'patient', unitPriceMinor: 6000, priceList: 'self_pay' });
      expect(v).toMatchObject({ payerPortionMinor: 8000, patientPortionMinor: 6000, patientBalanceMinor: 6000, payerBalanceMinor: 8000, problems: [] });
      // A covered medication without a payer price is billed to the payer at the self-pay price.
      const med = await ok(as(t.cashier, 'POST', `/v1/invoices/${v.invoice.id}/lines`, { medicationId: t.pharmacy.medicationId, quantity: 2 }), 201);
      const v2 = await view(med.id);
      expect(v2.lines.find((l: { medicationId: string }) => l.medicationId === t.pharmacy.medicationId)).toMatchObject({ payer: 'payer', unitPriceMinor: 2500, priceList: py.priceList });
      const f = await finalize(v2);
      const v3 = await view(v.invoice.id);
      expect(v3.claim).toMatchObject({ id: f.claimId, amountMinor: 13000, memberId: en.memberId, status: 'open', outstandingMinor: 13000 });
      expect(v3).toMatchObject({ patientBalanceMinor: 6000, payerBalanceMinor: 13000, balanceMinor: 19000 });
      const audit = (await ok(as(t.admin, 'GET', `/v1/audit-events?action=invoice.finalized&resourceId=${v.invoice.id}`))) as unknown as { newValue: { claimMinor: number } }[];
      expect(audit[0]!.newValue.claimMinor).toBe(13000);
    });

    it('the patient pays only the patient\'s part; the payer pays its claim, after finalization, never more', async () => {
      const x = await splitFinal();
      expect(json(await pay(x.invoiceId, 2001)).code).toBe('OVERPAYMENT');
      const p = json(await pay(x.invoiceId, 2000));
      expect(p).toMatchObject({ party: 'patient', partyBalanceMinor: 0, balanceMinor: 8000 });
      expect(json(await pay(x.invoiceId, 8001, { party: 'payer', method: 'bank_transfer', reference: 'TRF-1' })).code).toBe('OVERPAYMENT');
      const yp = json(await pay(x.invoiceId, 5000, { party: 'payer', method: 'bank_transfer', reference: 'TRF-1' }));
      expect(yp).toMatchObject({ party: 'payer', partyBalanceMinor: 3000, balanceMinor: 3000 });
      const rc = await ok(as(t.cashier, 'GET', `/v1/payments/${yp.id}/receipt`));
      expect(rc).toMatchObject({ portionMinor: 8000, balanceAfterMinor: 3000, payer: { name: expect.stringContaining('Payer') } });
      const prc = await ok(as(t.cashier, 'GET', `/v1/payments/${p.id}/receipt`));
      expect(prc).toMatchObject({ portionMinor: 2000, balanceAfterMinor: 0, payer: null });
      // A payer refund returns the payer's money; the claim is owed again.
      const rf = await ok(as(t.admin, 'POST', `/v1/payments/${yp.id}/refund`, { amountMinor: 1000, reason: 'Paid twice by insurer', idempotencyKey: key(), paidOutBy: t.cashier.userId }), 201);
      expect(rf).toMatchObject({ party: 'payer', partyBalanceMinor: 4000 });
      // The database: a party never pays more than its part; a refund goes back to who paid.
      await expect(sqlAsTenant(`insert into payment (organization_id, site_id, invoice_id, patient_id, kind, party, amount_minor, currency, method, receipt_number, idempotency_key, received_by) select organization_id, site_id, id, patient_id, 'payment', 'payer', 4001, currency, 'cash', $2, $3, $4 from invoice where id = $1`, [x.invoiceId, `R-${uniq()}`, key(), t.cashier.userId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('OVERPAYMENT') });
      await expect(sqlAsTenant(`insert into payment (organization_id, site_id, invoice_id, patient_id, kind, party, amount_minor, currency, method, receipt_number, idempotency_key, received_by) select organization_id, site_id, id, patient_id, 'payment', 'patient', 1, currency, 'cash', $2, $3, $4 from invoice where id = $1`, [x.invoiceId, `R-${uniq()}`, key(), t.cashier.userId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('OVERPAYMENT') });
      await expect(sqlAsTenant(`insert into payment (organization_id, site_id, invoice_id, patient_id, kind, party, amount_minor, currency, method, refund_of, reason, receipt_number, idempotency_key, received_by, authorized_by) select organization_id, site_id, invoice_id, patient_id, 'refund', 'patient', 1, currency, method, id, 'wrong party', $2, $3, received_by, received_by from payment where id = $1`, [yp.id, `R-${uniq()}`, key()])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('REFUND_INVALID') });
    });

    it('a payer cannot pay a draft; deposits never exceed the patient\'s part at finalization', async () => {
      const py = await newPayer();
      const cons = await service('consultation', 10000, { [py.priceList]: 9000 });
      const adm = await service('administrative', 1000);
      const pt = await newPatient();
      await enrol(pt.id, py.id);
      const v = await invoiceWith(pt.id, [cons.id, adm.id]);
      expect(json(await pay(v.invoice.id, 100, { party: 'payer' })).code).toBe('CLAIM_REQUIRED');
      expect(json(await pay(v.invoice.id, 5000))).toMatchObject({ deposit: true });
      // The screen is told before the database refuses.
      const after = await view(v.invoice.id);
      expect(after.problems).toEqual([{ lineId: null, code: 'DEPOSIT_EXCEEDS_PATIENT_PART' }]);
      expect(after.patientBalanceMinor).toBe(-4000);
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${v.invoice.id}/finalize`, { rowVersion: after.invoice.rowVersion })).code).toBe('INVOICE_INCOMPLETE');
      await expect(sqlAsTenant(`update invoice set status = 'finalized', number = $2, finalized_at = now(), finalized_by = $3 where id = $1`, [v.invoice.id, `X-${uniq()}`, t.cashier.userId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('OVERPAYMENT') });
    });

    it('a line billed against the contract needs a reason, takes that party\'s price, and goes back on request', async () => {
      const py = await newPayer(['consultation']);
      const cons = await service('consultation', 10000, { [py.priceList]: 8000 });
      const adm = await service('administrative', 2000);
      const pt = await newPatient();
      await enrol(pt.id, py.id);
      let v = await invoiceWith(pt.id, [cons.id, adm.id]);
      const c = lineOf(v, cons.id);
      expect(json(await as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/lines/${c.id}/payer`, { payer: 'patient', rowVersion: v.invoice.rowVersion })).code).toBe('REASON_REQUIRED');
      await ok(as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/lines/${c.id}/payer`, { payer: 'patient', reason: 'Patient prefers to pay privately', rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'patient', unitPriceMinor: 10000, priceList: 'self_pay', payerOverrideReason: 'Patient prefers to pay privately' });
      // The choice survives re-reading and re-allocating the invoice.
      await ok(as(t.cashier, 'POST', `/v1/invoices/${v.invoice.id}/allocate`, { rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'patient', payerOverrideReason: 'Patient prefers to pay privately' });
      // An uncovered line billed to the payer (agreed exceptionally) is an authorized decision; it
      // takes the payer's list and names who decided.
      const a = lineOf(v, adm.id);
      expect(json(await as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/lines/${a.id}/payer`, { payer: 'payer', reason: 'Insurer approved by phone, ref 77', rowVersion: v.invoice.rowVersion }))).toMatchObject({ code: 'AUTHORIZATION_REQUIRED' });
      await ok(as(t.admin, 'PUT', `/v1/invoices/${v.invoice.id}/lines/${a.id}/payer`, { payer: 'payer', reason: 'Insurer approved by phone, ref 77', rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(lineOf(v, adm.id)).toMatchObject({ payer: 'payer', unitPriceMinor: 2000, priceList: py.priceList, payerOverrideBy: t.admin.userId });
      expect(lineOf(v, cons.id)).toMatchObject({ payerOverrideBy: t.cashier.userId });
      // Back to the contract: the reason goes.
      await ok(as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/lines/${c.id}/payer`, { payer: 'payer', rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'payer', unitPriceMinor: 8000, payerOverrideReason: null });
      expect(v).toMatchObject({ payerPortionMinor: 10000, patientPortionMinor: 0, problems: [] });
      const audit = (await ok(as(t.admin, 'GET', `/v1/audit-events?action=invoice.line_payer_set&resourceId=${v.invoice.id}`))) as unknown as { metadata: { reason?: string } }[];
      expect(audit.map((e) => e.metadata.reason).filter(Boolean)).toEqual(expect.arrayContaining(['Patient prefers to pay privately', 'Insurer approved by phone, ref 77']));
      const f = await finalize(v);
      expect(f.claimId).toEqual(expect.any(String));
    });

    it('a guarantor that does not cover the service date: no default, refused when chosen, blocks finalization (UC-05)', async () => {
      const py = await newPayer();
      const cons = await service('consultation', 10000, { [py.priceList]: 8000 });
      const pt = await newPatient();
      const old = await enrol(pt.id, py.id, { validTo: dayOffset(-10) });
      let v = await invoiceWith(pt.id, [cons.id]);
      expect(v.invoice.payerId).toBeNull();
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'patient', unitPriceMinor: 10000 });
      expect(v.enrolments[0]).toMatchObject({ patientPayerId: old.id, valid: false, problem: 'ENROLMENT_EXPIRED' });
      expect(json(await as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/payer`, { patientPayerId: old.id, rowVersion: v.invoice.rowVersion }))).toMatchObject({ code: 'PAYER_COVERAGE_INVALID', problem: 'ENROLMENT_EXPIRED' });
      // A valid enrolment is chosen; then it is deactivated before the invoice is final.
      const cur = await enrol(pt.id, py.id, { validFrom: dayOffset(-9) });
      const set = await ok(as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/payer`, { patientPayerId: cur.id, rowVersion: v.invoice.rowVersion }));
      expect(set.moved).toBe(1);
      v = await view(v.invoice.id);
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'payer', unitPriceMinor: 8000 });
      await ok(as(t.staff, 'PATCH', `/v1/patient-payers/${cur.id}`, { active: false }));
      v = await view(v.invoice.id);
      expect(v.guarantor).toMatchObject({ valid: false, problem: 'ENROLMENT_INACTIVE' });
      expect(v.problems.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['PAYER_COVERAGE_INVALID', 'PAYER_ALLOCATION']));
      expect(json(await as(t.cashier, 'POST', `/v1/invoices/${v.invoice.id}/finalize`, { rowVersion: v.invoice.rowVersion })).code).toBe('INVOICE_INCOMPLETE');
      // The patient pays instead: every line back to the patient at self-pay prices.
      await ok(as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/payer`, { patientPayerId: null, rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(v.invoice.payerId).toBeNull();
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'patient', unitPriceMinor: 10000, priceList: 'self_pay' });
      const f = await finalize(v);
      expect(f.claimId).toBeNull();
    });

    it('two valid guarantors: the cashier chooses; another patient\'s enrolment is not a guarantor', async () => {
      const a = await newPayer();
      const b = await newPayer();
      const cons = await service('consultation', 10000, { [a.priceList]: 9000, [b.priceList]: 7000 });
      const pt = await newPatient();
      await enrol(pt.id, a.id);
      const eb = await enrol(pt.id, b.id);
      let v = await invoiceWith(pt.id, [cons.id]);
      expect(v.invoice.payerId).toBeNull();
      expect(v.enrolments.filter((e: { valid: boolean }) => e.valid)).toHaveLength(2);
      await ok(as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/payer`, { patientPayerId: eb.id, rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'payer', unitPriceMinor: 7000 });
      const stranger = await newPatient();
      const se = await enrol(stranger.id, a.id);
      expect((await as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/payer`, { patientPayerId: se.id, rowVersion: v.invoice.rowVersion })).statusCode).toBe(404);
      await expect(sqlAsTenant(`update invoice set payer_id = $2, patient_payer_id = $3 where id = $1`, [v.invoice.id, a.id, se.id])).rejects.toMatchObject({ code: '23503' });
    });

    it('charges generated from the visit and from dispensing are allocated too; re-reading keeps the cashier\'s choices', async () => {
      const py = await newPayer(['consultation', 'medication']);
      await ok(as(t.admin, 'POST', '/v1/billing/tariffs', { itemKind: 'service', itemId: t.billing.serviceId, priceMinor: 11000, priceList: py.priceList }), 201);
      const pt = await newPatient();
      await enrol(pt.id, py.id);
      await ok(as(t.doctor, 'POST', `/v1/patients/${pt.id}/allergy-status`, { status: 'no_known' }));
      const e = await ok(as(t.doctor, 'POST', '/v1/encounters', { patientId: pt.id }), 201);
      await ok(as(t.doctor, 'PATCH', `/v1/encounters/${e.id}`, { chiefComplaint: 'Cough', note: { objective: 'Clear chest', plan: 'Antibiotic' }, rowVersion: e.rowVersion }));
      const rx = await ok(as(t.doctor, 'POST', `/v1/encounters/${e.id}/prescriptions`, { items: [{ medicationId: t.pharmacy.medicationId, dose: 500, doseUnit: 'mg', frequency: '3x daily', quantity: 6 }] }), 201);
      await ok(as(t.doctor, 'POST', `/v1/prescriptions/${rx.id}/finalize`, { allergiesReviewed: true, rowVersion: rx.rowVersion }));
      const dx = await ok(as(t.doctor, 'POST', `/v1/encounters/${e.id}/diagnoses`, { display: 'Bronchitis' }), 201);
      await ok(as(t.doctor, 'POST', `/v1/encounters/${e.id}/finalize`, { rowVersion: dx.rowVersion }));
      const inv = await ok(as(t.cashier, 'POST', '/v1/invoices', { encounterId: e.id }), 201);
      let v = await view(inv.id);
      expect(lineOf(v, t.billing.serviceId)).toMatchObject({ source: 'encounter_default', payer: 'payer', unitPriceMinor: 11000 });
      // Dispensed after the draft exists (medications are charged as dispensed): onto the payer.
      await ok(as(t.pharmacist, 'POST', `/v1/pharmacy/prescriptions/${rx.id}/dispense`, { requestId: crypto.randomUUID(), allergiesReviewed: true, lines: [{ prescriptionItemId: rx.items[0].id, batchId: t.pharmacy.batchId, quantity: 6 }] }), 201);
      v = await view(inv.id);
      expect(v.lines.find((l: { source: string }) => l.source === 'dispense')).toMatchObject({ payer: 'payer', unitPriceMinor: 2500, quantity: 6 });
      // The cashier moves the consultation to the patient; re-reading the visit keeps that.
      const c = lineOf(v, t.billing.serviceId);
      await ok(as(t.cashier, 'PUT', `/v1/invoices/${inv.id}/lines/${c.id}/payer`, { payer: 'patient', reason: 'Second opinion, not covered', rowVersion: v.invoice.rowVersion }));
      v = await view(inv.id);
      await ok(as(t.cashier, 'POST', `/v1/invoices/${inv.id}/regenerate`, { rowVersion: v.invoice.rowVersion }));
      v = await view(inv.id);
      // The visit charge is generated again — and keeps who pays it and why.
      expect(lineOf(v, t.billing.serviceId)).toMatchObject({ payer: 'patient', payerOverrideReason: 'Second opinion, not covered', payerOverrideBy: t.cashier.userId, unitPriceMinor: 15000, priceList: 'self_pay' });
      expect(v.lines.find((l: { source: string }) => l.source === 'dispense')).toMatchObject({ payer: 'payer' });
      expect(v.problems).toEqual([]);
      // A choice made for one service does not follow the line to another service.
      const other = await service('consultation', 9000);
      const cl = lineOf(v, t.billing.serviceId);
      await ok(as(t.cashier, 'PATCH', `/v1/invoices/${inv.id}/lines/${cl.id}`, { serviceId: other.id, rowVersion: v.invoice.rowVersion }));
      v = await view(inv.id);
      expect(lineOf(v, other.id)).toMatchObject({ payer: 'payer', payerOverrideReason: null, payerOverrideBy: null });
    });

    it('an exception price stays with its party: a line that changes party is priced from the new party\'s list', async () => {
      const py = await newPayer(['consultation']);
      const cons = await service('consultation', 10000, { [py.priceList]: 8000 });
      const pt = await newPatient();
      await enrol(pt.id, py.id);
      let v = await invoiceWith(pt.id, [cons.id]);
      const l = lineOf(v, cons.id);
      await ok(as(t.admin, 'POST', `/v1/invoices/${v.invoice.id}/lines/${l.id}/price-exception`, { unitPriceMinor: 5000, reason: 'Agreed with the insurer for this case', rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'payer', priceSource: 'exception', unitPriceMinor: 5000 });
      await ok(as(t.cashier, 'PUT', `/v1/invoices/${v.invoice.id}/lines/${l.id}/payer`, { payer: 'patient', reason: 'Insurer declined after all', rowVersion: v.invoice.rowVersion }));
      v = await view(v.invoice.id);
      expect(lineOf(v, cons.id)).toMatchObject({ payer: 'patient', priceSource: 'tariff', unitPriceMinor: 10000, priceExceptionReason: null });
    });

    it('the database: payer lines need a guarantor; finalization checks the contract and the payer\'s prices', async () => {
      const py = await newPayer(['consultation']);
      const cons = await service('consultation', 10000, { [py.priceList]: 8000 });
      const adm = await service('administrative', 2000);
      const pt = await newPatient();
      await enrol(pt.id, py.id);
      const self = await invoiceWith((await newPatient()).id, [adm.id]);
      await expect(sqlAsTenant(`update invoice_line set payer = 'payer' where invoice_id = $1`, [self.invoice.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('PAYER_REQUIRED') });
      const v = await invoiceWith(pt.id, [cons.id, adm.id]);
      await expect(sqlAsTenant(`update invoice set payer_id = null, patient_payer_id = null where id = $1`, [v.invoice.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('PAYER_REQUIRED') });
      // An uncovered line slipped onto the payer without a reason: refused at finalization.
      await sqlAsTenant(`update invoice_line set payer = 'payer' where id = $1`, [lineOf(v, adm.id).id]);
      const fin = (n: string) => sqlAsTenant(`update invoice set status = 'finalized', number = $2, finalized_at = now(), finalized_by = $3 where id = $1`, [v.invoice.id, n, t.cashier.userId]);
      await expect(fin(`X-${uniq()}`)).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('PAYER_ALLOCATION') });
      // The payer's negotiated price moved to the patient (with a reason): still refused.
      await sqlAsTenant(`update invoice_line set payer = 'patient' where id = $1`, [lineOf(v, adm.id).id]);
      await sqlAsTenant(`update invoice_line set payer = 'patient', payer_override_reason = 'sneaky move', payer_override_by = $2 where id = $1`, [lineOf(v, cons.id).id, t.cashier.userId]);
      await expect(fin(`X-${uniq()}`)).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining("payer's price") });
      expect((await view(v.invoice.id)).problems.map((p: { code: string }) => p.code)).toContain('PAYER_ALLOCATION');
      // Back as the contract says; then a payer line's price is inflated by hand: refused.
      await sqlAsTenant(`update invoice_line set payer = 'payer', payer_override_reason = null, payer_override_by = null where id = $1`, [lineOf(v, cons.id).id]);
      await sqlAsTenant(`update invoice_line set unit_price_minor = 99000, net_minor = 99000, total_minor = 99000 where id = $1`, [lineOf(v, cons.id).id]);
      await sqlAsTenant(`update invoice set subtotal_minor = 101000, total_minor = 101000 where id = $1`, [v.invoice.id]);
      await expect(fin(`X-${uniq()}`)).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining("tariff's price") });
      // …or priced at the self-pay tariff although the payer's list has a price.
      const selfPay = (await sqlAsTenant(`select id from tariff where service_id = $1 and payer_type = 'self_pay'`, [cons.id])).rows[0].id;
      await sqlAsTenant(`update invoice_line set tariff_id = $2, unit_price_minor = 10000, net_minor = 10000, total_minor = 10000 where id = $1`, [lineOf(v, cons.id).id, selfPay]);
      await sqlAsTenant(`update invoice set subtotal_minor = 12000, total_minor = 12000 where id = $1`, [v.invoice.id]);
      await expect(fin(`X-${uniq()}`)).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining("payer's own price") });
      // The service date and the pricing instant decide coverage and prices: they never move.
      await expect(sqlAsTenant(`update invoice set service_date = service_date - 30 where id = $1`, [v.invoice.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('INVOICE_LOCKED') });
      await expect(sqlAsTenant(`update invoice set price_as_of = price_as_of - interval '1 year' where id = $1`, [v.invoice.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('INVOICE_LOCKED') });
      await expect(sqlAsTenant(`insert into invoice (organization_id, site_id, patient_id, status, currency, currency_decimals, service_date, price_as_of) select organization_id, site_id, patient_id, 'draft', currency, currency_decimals, service_date - 30, price_as_of from invoice where id = $1`, [v.invoice.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('INVOICE_INVALID') });
      await expect(sqlAsTenant(`insert into invoice (organization_id, site_id, patient_id, status, currency, currency_decimals, service_date, price_as_of) select organization_id, site_id, patient_id, 'draft', currency, currency_decimals, service_date, now() - interval '1 year' from invoice where id = $1`, [v.invoice.id])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('INVOICE_INVALID') });
    });
  });

  // ============================================================================================
  describe('claims (FR-BIL-014, 015)', () => {
    it('open → submitted → partially paid → paid; the claim follows the invoice', async () => {
      const x = await splitFinal();
      const st = async () => (await ok(as(t.cashier, 'GET', `/v1/billing/claims/${x.claimId}`))).status;
      expect(await st()).toBe('open');
      await ok(as(t.cashier, 'POST', `/v1/billing/claims/${x.claimId}/submit`, { submittedOn: today(), reference: 'PORTAL-123' }));
      expect(await st()).toBe('submitted');
      await ok(pay(x.invoiceId, 3000, { party: 'payer', method: 'bank_transfer', reference: 'T1' }), 201);
      expect(await st()).toBe('partially_paid');
      await ok(pay(x.invoiceId, 5000, { party: 'payer', method: 'bank_transfer', reference: 'T2' }), 201);
      const c = await ok(as(t.cashier, 'GET', `/v1/billing/claims/${x.claimId}`));
      expect(c).toMatchObject({ status: 'paid', paidMinor: 8000, outstandingMinor: 0, submissionRef: 'PORTAL-123' });
      expect(c.payments).toHaveLength(2);
      const listed = (await ok(as(t.cashier, 'GET', `/v1/billing/claims?payerId=${x.py.id}`))).claims as { id: string; status: string }[];
      expect(listed).toEqual([expect.objectContaining({ id: x.claimId, status: 'paid' })]);
      expect(((await ok(as(t.cashier, 'GET', `/v1/billing/claims?payerId=${x.py.id}&outstandingOnly=true`))).claims as unknown[]).length).toBe(0);
      expect(json(await as(t.cashier, 'POST', `/v1/billing/claims/${x.claimId}/submit`, { submittedOn: '2026-02-30' })).code).toBe('VALIDATION_FAILED');
      // Submitted between finalization and today — not in the future, not before the invoice.
      expect(json(await as(t.cashier, 'POST', `/v1/billing/claims/${x.claimId}/submit`, { submittedOn: '2099-01-01' })).code).toBe('CLAIM_SUBMISSION_DATE');
      expect(json(await as(t.cashier, 'POST', `/v1/billing/claims/${x.claimId}/submit`, { submittedOn: '2020-01-01' })).code).toBe('CLAIM_SUBMISSION_DATE');
      await expect(sqlAsTenant(`update payer_claim set submitted_on = '2099-01-01' where id = $1`, [x.claimId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CLAIM_SUBMISSION_DATE') });
      // A write-off reason without a write-off is refused.
      await expect(sqlAsTenant(`update payer_claim set write_off_reason = 'forged' where id = $1`, [x.claimId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CLAIM_LOCKED') });
      // The cashier queue: an invoice the patient has settled is no longer open, whatever the payer still owes.
      const z = await splitFinal();
      await ok(pay(z.invoiceId, 2000), 201);
      const open = (await ok(as(t.cashier, 'GET', `/v1/invoices?patientId=${z.pt.id}&openOnly=true`))) as unknown as { id: string }[];
      expect(open.map((i) => i.id)).not.toContain(z.invoiceId);
      const all = (await ok(as(t.cashier, 'GET', `/v1/invoices?patientId=${z.pt.id}`))) as unknown as { id: string; patientBalanceMinor: number; balanceMinor: number }[];
      expect(all.find((i) => i.id === z.invoiceId)).toMatchObject({ patientBalanceMinor: 0, balanceMinor: 8000 });
    });

    it('submitting and writing off the same claim at once do not deadlock', async () => {
      const x = await splitFinal();
      const rs = await Promise.all([
        as(t.cashier, 'POST', `/v1/billing/claims/${x.claimId}/submit`, { submittedOn: today(), reference: 'R-1' }),
        as(t.admin, 'POST', `/v1/billing/claims/${x.claimId}/write-off`, { reason: 'Payer insolvent' }),
      ]);
      expect(rs.map((r) => r.statusCode)).toEqual([200, 200]);
    });

    it('a write-off closes exactly what the payer still owes, with a reason, by an authorizer', async () => {
      const x = await splitFinal();
      const yp = json(await pay(x.invoiceId, 6000, { party: 'payer', method: 'bank_transfer', reference: 'T1' }));
      expect((await as(t.cashier, 'POST', `/v1/billing/claims/${x.claimId}/write-off`, { reason: 'Not covered by plan' })).statusCode).toBe(403);
      const w = await ok(as(t.admin, 'POST', `/v1/billing/claims/${x.claimId}/write-off`, { reason: 'Excess over plan limit' }));
      expect(w).toMatchObject({ writtenOffMinor: 2000, writeOffReason: 'Excess over plan limit' });
      const c = await ok(as(t.cashier, 'GET', `/v1/billing/claims/${x.claimId}`));
      expect(c).toMatchObject({ status: 'written_off', outstandingMinor: 0, writtenOffByName: expect.any(String) });
      expect(json(await as(t.admin, 'POST', `/v1/billing/claims/${x.claimId}/write-off`, { reason: 'again' })).code).toBe('NOTHING_TO_WRITE_OFF');
      expect(json(await pay(x.invoiceId, 1, { party: 'payer' })).code).toBe('OVERPAYMENT');
      expect((await view(x.invoiceId))).toMatchObject({ payerBalanceMinor: 0, writtenOffMinor: 2000 });
      // A payer refund reopens that much of the claim (the write-off stands); the rest can be
      // written off again — or everything refunded, and the invoice voided.
      await ok(as(t.admin, 'POST', `/v1/payments/${yp.id}/refund`, { amountMinor: 100, reason: 'Insurer paid one item twice', idempotencyKey: key(), paidOutBy: t.cashier.userId }), 201);
      expect(await ok(as(t.cashier, 'GET', `/v1/billing/claims/${x.claimId}`))).toMatchObject({ status: 'partially_paid', outstandingMinor: 100, writtenOffMinor: 2000 });
      expect(await ok(as(t.admin, 'POST', `/v1/billing/claims/${x.claimId}/write-off`, { reason: 'Not worth chasing' }))).toMatchObject({ writtenOffMinor: 2100, writeOffReason: 'Not worth chasing' });
      await ok(as(t.admin, 'POST', `/v1/payments/${yp.id}/refund`, { amountMinor: 5900, reason: 'Wrong patient: all returned', idempotencyKey: key(), paidOutBy: t.cashier.userId }), 201);
      await ok(as(t.admin, 'POST', `/v1/invoices/${x.invoiceId}/void`, { reason: 'Wrong patient' }));
      expect(await ok(as(t.cashier, 'GET', `/v1/billing/claims/${x.claimId}`))).toMatchObject({ status: 'void', outstandingMinor: 0 });
      // The database: a write-off of anything but the remainder is refused; its time is when it happens.
      const y = await splitFinal();
      await expect(sqlAsTenant(`update payer_claim set written_off_minor = 1, write_off_reason = 'part', written_off_by = $2, written_off_at = now() where id = $1`, [y.claimId, t.admin.userId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CLAIM_WRITE_OFF') });
      await sqlAsTenant(`update payer_claim set written_off_minor = 8000, write_off_reason = 'backdated', written_off_by = $2, written_off_at = '2020-01-01' where id = $1`, [y.claimId, t.admin.userId]);
      const stamped = (await sqlAsTenant(`select written_off_at > now() - interval '1 minute' as fresh from payer_claim where id = $1`, [y.claimId])).rows[0];
      expect(stamped.fresh).toBe(true);
      await expect(sqlAsTenant(`update payer_claim set write_off_reason = 'edited later' where id = $1`, [y.claimId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CLAIM_LOCKED') });
    });

    it('claims are written only by finalizing; never edited, never deleted; a void invoice voids its claim', async () => {
      const x = await splitFinal();
      await expect(sqlAsTenant(`update payer_claim set amount_minor = 1 where id = $1`, [x.claimId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CLAIM_LOCKED') });
      await expect(sqlAsTenant(`insert into payer_claim (organization_id, invoice_id, payer_id, patient_payer_id, member_id, amount_minor) select organization_id, invoice_id, payer_id, patient_payer_id, member_id, 1 from payer_claim where id = $1`, [x.claimId])).rejects.toMatchObject({ code: 'UC001', message: expect.stringContaining('CLAIM_LOCKED') });
      await expect(sqlAsTenant(`delete from payer_claim where id = $1`, [x.claimId])).rejects.toMatchObject({ code: '42501' });
      await ok(as(t.admin, 'POST', `/v1/invoices/${x.invoiceId}/void`, { reason: 'Wrong patient' }));
      expect(await ok(as(t.cashier, 'GET', `/v1/billing/claims/${x.claimId}`))).toMatchObject({ status: 'void', outstandingMinor: 0 });
      expect(json(await as(t.cashier, 'POST', `/v1/billing/claims/${x.claimId}/submit`, { submittedOn: today() })).code).toBe('CLAIM_LOCKED');
      expect(json(await as(t.admin, 'POST', `/v1/billing/claims/${x.claimId}/write-off`, { reason: 'void' })).code).toBe('CLAIM_LOCKED');
    });

    it('two payer payments at once never exceed the claim', async () => {
      const x = await splitFinal();
      const rs = await Promise.all([pay(x.invoiceId, 5000, { party: 'payer' }), pay(x.invoiceId, 5000, { party: 'payer' })]);
      expect(rs.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect((await view(x.invoiceId)).payerBalanceMinor).toBe(3000);
    });

    it('the claim pack: the payer\'s itemized bill, the patient\'s part apart, diagnoses and the visit; printing is audited', async () => {
      const pk = await ok(as(t.cashier, 'GET', `/v1/billing/claims/${t.payers.claimId}/pack`));
      expect(pk.payer).toMatchObject({ name: `Insurer ${t.marker}` });
      expect(pk.claim).toMatchObject({ memberId: `MBR-${t.marker}`, plan: 'Gold', amountMinor: 12000 });
      expect(pk.payerLines).toEqual([expect.objectContaining({ unitPriceMinor: 12000, payer: 'payer' })]);
      expect(pk.patientLines).toEqual([expect.objectContaining({ unitPriceMinor: 3000, payer: 'patient' })]);
      expect(pk).toMatchObject({ payerPortionMinor: 12000, patientPortionMinor: 3000 });
      expect(pk.visit.chiefComplaint).toBe(`Headache ${t.marker}`);
      expect(pk.visit.diagnoses[0]).toMatchObject({ code: 'J06.9', rank: 'primary' });
      expect(pk.visit.practitioner).toMatchObject({ licenseNumber: `LIC-${t.marker}` });
      expect(pk.patient).toMatchObject({ dateOfBirth: '1990-02-02' });
      const audit = (await ok(as(t.admin, 'GET', `/v1/audit-events?action=claim.pack_printed&resourceId=${t.payers.claimId}`))) as unknown as { actorUserId: string }[];
      expect(audit[0]!.actorUserId).toBe(t.cashier.userId);
      // It carries diagnoses: those who prepare claims print it — not every reader of invoices.
      for (const who of [t.staff, t.doctor, t.pharmacist]) expect((await as(who, 'GET', `/v1/billing/claims/${t.payers.claimId}/pack`)).statusCode).toBe(403);
      expect((await as(t.staff, 'GET', `/v1/billing/claims/${t.payers.claimId}`)).statusCode).toBe(200); // the claim itself has no clinical content
    });
  });

  // ============================================================================================
  describe('receivables (FR-BIL-017)', () => {
    it('what each payer and each patient still owes, by age', async () => {
      const x = await splitFinal();
      const r = await ok(as(t.cashier, 'GET', '/v1/billing/receivables'));
      const mine = r.payers.find((p: { payer: { id: string } }) => p.payer.id === x.py.id);
      expect(mine).toMatchObject({ claims: 1, outstandingMinor: 8000, aging: { d0_30: 8000, d31_60: 0, d61_90: 0, d90_plus: 0 } });
      expect(r.patients.find((p: { invoiceId: string }) => p.invoiceId === x.invoiceId)).toMatchObject({ balanceMinor: 2000, payerName: expect.stringContaining('Payer') });
      expect(r.buckets).toEqual(['d0_30', 'd31_60', 'd61_90', 'd90_plus']);
      // Aged as of a later day: 45 days on, the same claim is in the 31–60 bucket; 100 days on, over 90.
      const later = await ok(as(t.cashier, 'GET', `/v1/billing/receivables?asOf=${dayOffset(45)}`));
      expect(later.payers.find((p: { payer: { id: string } }) => p.payer.id === x.py.id).aging).toEqual({ d0_30: 0, d31_60: 8000, d61_90: 0, d90_plus: 0 });
      const much = await ok(as(t.cashier, 'GET', `/v1/billing/receivables?asOf=${dayOffset(100)}`));
      expect(much.payers.find((p: { payer: { id: string } }) => p.payer.id === x.py.id)).toMatchObject({ aging: { d90_plus: 8000 }, oldestDays: expect.any(Number) });
      expect(much.patientAging.d90_plus).toBeGreaterThanOrEqual(2000);
      // Paid claims and settled patients drop out.
      await ok(pay(x.invoiceId, 2000), 201);
      await ok(pay(x.invoiceId, 8000, { party: 'payer' }), 201);
      const r2 = await ok(as(t.cashier, 'GET', '/v1/billing/receivables'));
      expect(r2.payers.find((p: { payer: { id: string } }) => p.payer.id === x.py.id)).toBeUndefined();
      expect(r2.patients.find((p: { invoiceId: string }) => p.invoiceId === x.invoiceId)).toBeUndefined();
      // The seeded claim is submitted and part paid: 10 000 of 12 000 still owed.
      expect(r2.payers.find((p: { payer: { id: string } }) => p.payer.id === t.payers.payerId)).toMatchObject({ outstandingMinor: 10000, submittedMinor: 10000 });
      expect((await as(t.pharmacist, 'GET', '/v1/billing/receivables')).statusCode).toBe(403);
    });
  });
});
