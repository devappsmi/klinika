import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getHarness, type Harness } from '../support/app.js';

/** Setup wizard rules (ticket hpn): order, permissions, persistence, idempotence, final state. */
describe('setup wizard steps 1–4 (WS-5, hpn)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(() => h.close());

  it('exactly four steps, no placeholders for later ones', async () => {
    const ob = (await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/onboarding' })).json();
    expect(ob.steps.map((s: { key: string }) => s.key)).toEqual(['account', 'profile', 'localization', 'regulatory']);
    expect(ob).toMatchObject({ status: 'setup', next: 'account', slug: h.tenantA.slug });
  });

  it('steps cannot be skipped', async () => {
    const r = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/onboarding/steps/localization/complete' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ code: 'ONBOARDING_ORDER', missing: ['account', 'profile'] });
  });

  it('staff can see setup progress but cannot complete steps', async () => {
    expect((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/onboarding' })).statusCode).toBe(200);
    expect((await h.as(h.tenantA.staff, { method: 'POST', url: '/v1/onboarding/steps/account/complete' })).statusCode).toBe(403);
  });

  it('completing a step twice is harmless; finishing step 4 configures the organization once', async () => {
    const a = h.tenantA.admin;
    expect((await h.as(a, { method: 'POST', url: '/v1/onboarding/steps/account/complete' })).statusCode).toBe(200);
    const again = await h.as(a, { method: 'POST', url: '/v1/onboarding/steps/account/complete' });
    expect(again.statusCode).toBe(200);
    await h.as(a, { method: 'PATCH', url: '/v1/organization', payload: { address: { line1: 'Jl. Mawar 2', city: 'Surabaya' }, email: 'desk@clinic.test' } });
    for (const step of ['profile', 'localization', 'regulatory']) expect((await h.as(a, { method: 'POST', url: `/v1/onboarding/steps/${step}/complete` })).statusCode).toBe(200);
    const done = (await h.as(a, { method: 'GET', url: '/v1/onboarding' })).json();
    expect(done).toMatchObject({ status: 'configured', next: null });
    expect(done.configuredAt).toBeTruthy();
    expect((await h.as(a, { method: 'POST', url: '/v1/onboarding/steps/regulatory/complete' })).json().status).toBe('configured');
    const ev = (await h.as(a, { method: 'GET', url: '/v1/audit-events?action=onboarding.step_completed' })).json() as unknown[];
    expect(ev).toHaveLength(4);
    // Other tenant untouched.
    expect((await h.as(h.tenantB.admin, { method: 'GET', url: '/v1/onboarding' })).json().status).toBe('setup');
  });
});
