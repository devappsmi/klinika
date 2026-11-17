import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { SAMPLE_PARTNER_LABS, SAMPLE_TESTS } from '../../src/clinical/orders/sample-catalog.js';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';

/**
 * "Load sample tests" (Tests & labs, and the demo seed script): the sample catalog of laboratory and radiology tests and the
 * invented partner labs are added where they are missing, by one route that counts first (dryRun) and never touches what exists.
 */
describe('sample test catalog', () => {
  let h: Harness;
  let a: Tenant;
  let b: Tenant;
  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const load = (u: TestUser, body: unknown = { labs: true }, query = '') => h.as(u, { method: 'POST', url: `/v1/diagnostic-tests/samples${query}`, payload: body as Record<string, unknown> });
  const tests = async (t: Tenant) => json(await h.as(t.admin, { method: 'GET', url: '/v1/diagnostic-tests?all=true' })) as unknown as Record<string, any>[];
  const labs = async (t: Tenant) => json(await h.as(t.admin, { method: 'GET', url: '/v1/partner-labs?all=true' })) as unknown as Record<string, any>[];
  const sampleCodes = new Set(SAMPLE_TESTS.map((x) => x.code.toLowerCase()));
  const sampleTests = async (t: Tenant) => (await tests(t)).filter((x) => sampleCodes.has(String(x.code).toLowerCase()));
  const sampleLabs = async (t: Tenant) => (await labs(t)).filter((x) => SAMPLE_PARTNER_LABS.some((l) => l.name === x.name));

  beforeAll(async () => {
    h = await getHarness();
    a = h.tenantA;
    b = h.tenantB;
  });
  afterAll(() => h.close());

  it('only a catalog manager loads it; the body and the query are validated', async () => {
    for (const u of [a.doctor, a.staff, a.cashier]) expect((await load(u, {}, '?dryRun=true')).statusCode, u.roleKey).toBe(403);
    expect((await h.as(null, { method: 'POST', url: '/v1/diagnostic-tests/samples?dryRun=true', payload: {} })).statusCode).toBe(401);
    expect((await load(a.admin, { labs: 'yes' }, '?dryRun=true')).statusCode).toBe(400);
    expect((await load(a.admin, {}, '?dryRun=maybe')).statusCode).toBe(400);
    expect((await h.as(a.admin, { method: 'POST', url: '/v1/diagnostic-tests/samples?dryRun=true' })).statusCode).toBe(200); // no body at all
  });

  it('a dry run counts and writes nothing', async () => {
    const before = [(await tests(a)).length, (await labs(a)).length];
    const r = await load(a.admin, { labs: true }, '?dryRun=true');
    expect(r.statusCode, r.body).toBe(200);
    expect(json(r)).toEqual({ dryRun: true, tests: { created: SAMPLE_TESTS.length, existing: 0 }, labs: { created: SAMPLE_PARTNER_LABS.length, existing: 0 } });
    expect(json(await load(a.admin, {}, '?dryRun=true')).labs).toEqual({ created: 0, existing: 0 }); // labs not asked for
    expect([(await tests(a)).length, (await labs(a)).length]).toEqual(before);
  });

  it('loads the tests without the labs when the labs are not asked for; the labs follow later, the tests are not added twice', async () => {
    const first = await load(a.admin, { labs: false });
    expect(first.statusCode, first.body).toBe(200);
    expect(json(first)).toEqual({ dryRun: false, tests: { created: SAMPLE_TESTS.length, existing: 0 }, labs: { created: 0, existing: 0 } });
    expect(await sampleTests(a)).toHaveLength(SAMPLE_TESTS.length);
    expect(await sampleLabs(a)).toHaveLength(0);

    const second = await load(a.admin, { labs: true });
    expect(json(second)).toEqual({ dryRun: false, tests: { created: 0, existing: SAMPLE_TESTS.length }, labs: { created: SAMPLE_PARTNER_LABS.length, existing: 0 } });
    expect(await sampleLabs(a)).toHaveLength(SAMPLE_PARTNER_LABS.length);

    // A third time changes nothing.
    expect(json(await load(a.admin, { labs: true }))).toEqual({ dryRun: false, tests: { created: 0, existing: SAMPLE_TESTS.length }, labs: { created: 0, existing: SAMPLE_PARTNER_LABS.length } });
    expect(await sampleTests(a)).toHaveLength(SAMPLE_TESTS.length);
  });

  it('the tests come with their measures, ranges and LOINC codes; a clinician sees them', async () => {
    const cbc = (await tests(a)).find((x) => x.code === 'LAB-CBC')!;
    expect(cbc).toMatchObject({ name: 'Complete blood count', category: 'laboratory', loincCode: '58410-2', active: true });
    expect(cbc.analytes.map((x: any) => [x.name, x.loincCode, x.unit, x.refLow, x.refHigh])).toEqual([
      ['Haemoglobin', '718-7', 'g/dL', 12, 17],
      ['Leukocytes', '6690-2', '10^3/µL', 4, 11],
      ['Platelets', '777-3', '10^3/µL', 150, 400],
      ['Haematocrit', '20570-8', '%', 36, 50],
      ['Erythrocytes', '789-8', '10^6/µL', 4, 5.9],
    ]);
    const urine = (await tests(a)).find((x) => x.code === 'LAB-URINE')!;
    expect(urine.analytes.find((x: any) => x.name === 'Protein')).toMatchObject({ loincCode: null, refText: 'negative' });
    expect((await tests(a)).filter((x) => x.category === 'radiology' && sampleCodes.has(x.code.toLowerCase()))).toHaveLength(SAMPLE_TESTS.filter((x) => x.category === 'radiology').length);
    const forDoctor = json(await h.as(a.doctor, { method: 'GET', url: '/v1/diagnostic-tests' })) as unknown as Record<string, any>[];
    expect(forDoctor.filter((x) => sampleCodes.has(x.code.toLowerCase()))).toHaveLength(SAMPLE_TESTS.length);
  });

  it('what the clinic has changed is left alone: an edited name stays, a switched-off test is not brought back', async () => {
    const hb = (await tests(a)).find((x) => x.code === 'LAB-HB')!;
    const glu = (await tests(a)).find((x) => x.code === 'LAB-GLU-F')!;
    expect((await h.as(a.admin, { method: 'PATCH', url: `/v1/diagnostic-tests/${hb.id}`, payload: { active: false } })).statusCode).toBe(200);
    expect((await h.as(a.admin, { method: 'PATCH', url: `/v1/diagnostic-tests/${glu.id}`, payload: { name: 'Glucose after fasting (our name)' } })).statusCode).toBe(200);
    expect(json(await load(a.admin, { labs: true })).tests).toEqual({ created: 0, existing: SAMPLE_TESTS.length });
    const now = await tests(a);
    expect(now.filter((x) => x.code === 'LAB-HB')).toHaveLength(1);
    expect(now.find((x) => x.code === 'LAB-HB')!.active).toBe(false);
    expect(now.find((x) => x.code === 'LAB-GLU-F')!.name).toBe('Glucose after fasting (our name)');
    // A code the clinic wrote in other letters counts as there already.
    const lower = await h.as(a.admin, { method: 'POST', url: '/v1/diagnostic-tests', payload: { code: 'lab-uric', name: 'Our uric acid', category: 'laboratory' } });
    expect(lower.statusCode).toBe(409); // the sample one is there: the unique index is case-blind, as the loader's comparison is
  });

  it('is recorded: one event per test and lab, marked as sample, and one for the load', async () => {
    const events = async (action: string) => json(await h.as(a.admin, { method: 'GET', url: `/v1/audit-events?action=${action}&limit=200` })) as unknown as any[];
    const created = (await events('diagnostic_test.created')).filter((e) => e.metadata?.sample === true);
    expect(created).toHaveLength(SAMPLE_TESTS.length);
    expect((await events('partner_lab.created')).filter((e) => e.metadata?.sample === true)).toHaveLength(SAMPLE_PARTNER_LABS.length);
    const loads = await events('diagnostic_catalog.samples_loaded');
    expect(loads.map((e) => e.newValue).sort((x, y) => y.tests - x.tests)).toEqual([{ tests: SAMPLE_TESTS.length, labs: 0 }, { tests: 0, labs: SAMPLE_PARTNER_LABS.length }]); // the loads that found nothing to add wrote none
    expect(loads.every((e) => e.actorUserId === a.admin.userId)).toBe(true);
  });

  it('a test the clinic wrote itself under another code is not doubled; two clicks at the same moment add each test and lab once', async () => {
    expect(await sampleTests(b)).toHaveLength(0);
    // The clinic has its own "Complete blood count" under another code: the sample one is not added beside it.
    const own = await h.as(b.admin, { method: 'POST', url: '/v1/diagnostic-tests', payload: { code: 'OWN-CBC', name: 'complete BLOOD count', category: 'laboratory' } });
    expect(own.statusCode, own.body).toBe(201);
    expect(json(await load(b.admin, { labs: true }, '?dryRun=true')).tests).toEqual({ created: SAMPLE_TESTS.length - 1, existing: 1 });
    const [r1, r2] = await Promise.all([load(b.admin, { labs: true }), load(b.admin, { labs: true })]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    expect(json(r1).tests.created + json(r2).tests.created).toBe(SAMPLE_TESTS.length - 1);
    expect(json(r1).labs.created + json(r2).labs.created).toBe(SAMPLE_PARTNER_LABS.length);
    expect(await sampleTests(b)).toHaveLength(SAMPLE_TESTS.length - 1);
    expect((await tests(b)).filter((x) => x.code === 'LAB-CBC')).toEqual([]);
    expect((await tests(b)).filter((x) => x.name.toLowerCase() === 'complete blood count').map((x) => x.code)).toEqual(['OWN-CBC']);
    expect(await sampleLabs(b)).toHaveLength(SAMPLE_PARTNER_LABS.length);
  });

  it('one clinic’s load never shows in another’s catalog; the loaded tests are orderable and their flags follow the loaded ranges', async () => {
    // Tenant B loaded in the previous test; tenant A's own sample ids are not in B's list.
    const aIds = new Set((await tests(a)).map((x) => x.id));
    expect((await tests(b)).filter((x) => aIds.has(x.id))).toEqual([]);

    const pt = json(await h.as(a.staff, { method: 'POST', url: '/v1/patients', payload: { givenName: 'Sample', familyName: `Orderer${a.marker}`, sex: 'female', dateOfBirth: '1990-01-01', duplicatesReviewed: true } }));
    const visit = json(await h.as(a.doctor, { method: 'POST', url: '/v1/encounters', payload: { patientId: pt.id } }));
    const cbc = (await tests(a)).find((x) => x.code === 'LAB-CBC')!;
    const made = await h.as(a.doctor, { method: 'POST', url: `/v1/encounters/${visit.id}/orders`, payload: { testIds: [cbc.id] } });
    expect(made.statusCode, made.body).toBe(201);
    const orderId = (json(made) as unknown as { id: string }[])[0]!.id;
    const [hb, wbc, plt] = cbc.analytes;
    const done = await h.as(a.doctor, { method: 'POST', url: `/v1/orders/${orderId}/results`, payload: { lines: [{ analyteId: hb.id, valueNumeric: 10.5 }, { analyteId: wbc.id, valueNumeric: 12 }, { analyteId: plt.id, valueNumeric: 250 }] } });
    expect(done.statusCode, done.body).toBe(200);
    const view = json(await h.as(a.doctor, { method: 'GET', url: `/v1/orders/${orderId}` }));
    expect(Object.fromEntries(view.results.map((r: any) => [r.name, r.flag]))).toEqual({ Haemoglobin: 'low', Leukocytes: 'high', Platelets: 'normal' });
  });
});
