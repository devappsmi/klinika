import { beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';

/**
 * Document templates (FR-ADM-011): the letterhead and the options of the four configurable
 * documents — prescription, receipt, invoice, visit summary — as effective-dated configuration
 * per site, applied by the print routes (which read optional fields only when printed).
 */
describe('document templates (FR-ADM-011)', () => {
  let h: Harness;
  let t: Tenant;
  let br2 = '';
  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'PUT', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const ok = async (p: Promise<LightMyRequestResponse>, code = 200) => {
    const r = await p;
    expect(r.statusCode, r.body).toBe(code);
    return json(r);
  };
  const set = async (key: string, value: unknown, siteId?: string) => {
    const r = await as(t.admin, 'PUT', `/v1/config/${key}`, { value, ...(siteId ? { siteId } : {}) });
    expect(r.statusCode, r.body).toBeLessThan(300);
  };
  // A 1×1 transparent PNG.
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
    br2 = ((await ok(as(t.admin, 'GET', '/v1/sites'))) as unknown as { id: string; code: string }[]).find((s) => s.code === 'BR2')!.id;
  });

  it('starts from conservative defaults that anyone who prints may read', async () => {
    const d = await ok(as(t.cashier, 'GET', '/v1/document-templates'));
    expect(d.header).toEqual({ logo: null, useLegalName: true, address: true, phone: true, email: true, facilityIdentifier: true, extraText: '' });
    expect(d.prescription).toMatchObject({ title: '', showAllergies: true, showPatientAddress: false, showDiagnoses: false, showLicense: true, paper: 'A5' });
    expect(d.invoice).toMatchObject({ showPatientAddress: false, showTaxBreakdown: true, paper: 'A4' });
    expect(d.receipt).toMatchObject({ showCashier: true, showReference: true });
    expect(d.visitSummary).toMatchObject({ showVitals: true, showPrescriptions: true });
    expect((await as(t.cashier, 'PUT', '/v1/config/documents.receipt', { value: { ...d.receipt, footer: 'x' } })).statusCode).toBe(403);
  });

  it('the prescription prints what the template asks for — and reads nothing it does not', async () => {
    const before = await ok(as(t.doctor, 'GET', `/v1/prescriptions/${t.pharmacy.prescriptionId}/print`));
    expect(before.template.document).toMatchObject({ showAllergies: true, paper: 'A5' });
    expect(before.allergies).toEqual([expect.objectContaining({ substance: 'Penicillin', severity: 'severe' })]);
    expect(before.prescriberLicense).toBe(`LIC-${t.marker}`);
    expect(before.patient.address).toBeUndefined();
    expect(before.diagnoses).toBeUndefined();
    await set('documents.prescription', { title: 'Resep', showPatientAge: true, showPatientAddress: true, showAllergies: false, showDiagnoses: true, showLicense: false, footer: 'Semoga lekas sembuh', paper: 'A4' });
    const after = await ok(as(t.doctor, 'GET', `/v1/prescriptions/${t.pharmacy.prescriptionId}/print`));
    expect(after.template.document).toMatchObject({ title: 'Resep', footer: 'Semoga lekas sembuh', paper: 'A4' });
    expect(after.allergies).toBeUndefined();
    expect(after.prescriberLicense).toBeUndefined();
    expect(after.patient.address).toEqual(expect.any(Object));
    expect(after.diagnoses).toEqual([expect.objectContaining({ display: expect.stringContaining('Pharyngitis') })]);
  });

  it('the invoice shows the patient\'s address only when the template does; receipt and summary carry theirs', async () => {
    expect((await ok(as(t.cashier, 'GET', `/v1/invoices/${t.billing.invoiceId}/print`))).patientAddress).toBeNull();
    await set('documents.invoice', { title: '', showPatientAddress: true, showTaxBreakdown: false, paymentInstructions: 'Transfer to BCA 123', footer: '', paper: 'A4' });
    const inv = await ok(as(t.cashier, 'GET', `/v1/invoices/${t.billing.invoiceId}/print`));
    expect(inv.patientAddress).toEqual(expect.any(Object));
    expect(inv.template.document).toMatchObject({ showTaxBreakdown: false, paymentInstructions: 'Transfer to BCA 123' });
    await set('documents.receipt', { title: 'Kuitansi', showCashier: false, showReference: true, footer: 'Terima kasih', paper: '80mm' });
    expect((await ok(as(t.cashier, 'GET', `/v1/payments/${t.billing.paymentId}/receipt`))).template.document).toMatchObject({ title: 'Kuitansi', showCashier: false, paper: '80mm' });
    expect((await ok(as(t.doctor, 'GET', `/v1/encounters/${t.clinical.signedEncounterId}/summary`))).template).toMatchObject({ header: expect.any(Object), document: expect.objectContaining({ showVitals: true }) });
  });

  it('a site can have its own letterhead; the history of every change is kept', async () => {
    await set('documents.header', { logo: PNG, useLegalName: false, address: true, phone: true, email: false, facilityIdentifier: true, extraText: 'SIP 123/2026\nNPWP 01.234' });
    await set('documents.header', { logo: null, useLegalName: true, address: true, phone: true, email: true, facilityIdentifier: true, extraText: 'Branch line' }, br2);
    expect((await ok(as(t.doctor, 'GET', '/v1/document-templates'))).header).toMatchObject({ logo: PNG, useLegalName: false, extraText: 'SIP 123/2026\nNPWP 01.234' });
    expect((await ok(as(t.doctor, 'GET', `/v1/document-templates?siteId=${br2}`))).header).toMatchObject({ logo: null, extraText: 'Branch line' });
    expect((await ok(as(t.doctor, 'GET', `/v1/prescriptions/${t.pharmacy.prescriptionId}/print`))).template.header.logo).toBe(PNG);
    const history = (await ok(as(t.admin, 'GET', '/v1/config/documents.header/history'))) as unknown as unknown[];
    expect(history.length).toBeGreaterThanOrEqual(1);
    expect((await as(t.doctor, 'GET', `/v1/document-templates?siteId=${h.tenantB.siteId}`)).statusCode).toBe(404);
  });

  it('refuses a logo that is not a PNG, JPEG or WebP image, or too large, and too many letterhead lines', async () => {
    const header = { logo: null, useLegalName: true, address: true, phone: true, email: true, facilityIdentifier: true, extraText: '' };
    const put = (value: unknown) => as(t.admin, 'PUT', '/v1/config/documents.header', { value });
    expect((await put({ ...header, logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })).statusCode).toBe(400);
    expect((await put({ ...header, logo: 'https://example.test/logo.png' })).statusCode).toBe(400);
    expect((await put({ ...header, logo: `data:image/png;base64,${'A'.repeat(210_000)}` })).statusCode).toBe(400);
    expect((await put({ ...header, extraText: 'a\nb\nc\nd\ne' })).statusCode).toBe(400);
  });
});
