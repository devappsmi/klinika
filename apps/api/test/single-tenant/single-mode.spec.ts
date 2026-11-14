import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../../src/config/env.js';
import { invalidateLegalCache } from '../../src/legal/legal.queries.js';
import { PLATFORM_KEY_HEADER } from '../../src/tenant/tenant-scope.guard.js';
import { getHarness, type Harness } from '../support/app.js';

/**
 * TENANCY (PO, 14 Nov 2026) on a server that already holds several clinics — the shared test database:
 * multi keeps today's behaviour; single closes sign-up, switches the platform console off, and lets a
 * Clinic ID decide when more than one clinic exists (so nobody is locked out of a server switched over).
 * The first-run flow on an empty server is in first-run.spec.ts.
 */
describe('TENANCY switch on a server with several clinics', () => {
  let h: Harness;
  let legal: { id: string; kind: string }[];
  beforeAll(async () => {
    h = await getHarness();
    legal = (await h.app.inject({ method: 'GET', url: '/v1/legal/current' })).json();
  });
  afterAll(async () => h.close());

  async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
    const prev: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(vars)) {
      prev[k] = process.env[k];
      process.env[k] = v;
    }
    resetEnvCache();
    invalidateLegalCache();
    try {
      return await fn();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetEnvCache();
      invalidateLegalCache();
    }
  }
  const withTenancy = <T>(value: 'single' | 'multi', fn: () => Promise<T>) => withEnv({ TENANCY: value }, fn);

  const form = (email: string) => ({
    email,
    password: 'Correct-horse-battery-staple-26',
    displayName: 'Dr. Owner',
    clinicName: 'Klinik Dua',
    countryCode: 'ID',
    timezone: 'Asia/Jakarta',
    locale: 'en',
    tosDocumentId: legal.find((d) => d.kind === 'tos')!.id,
    dpaDocumentId: legal.find((d) => d.kind === 'dpa')!.id,
    acceptTerms: true,
  });
  const login = (payload: Record<string, unknown>) => h.app.inject({ method: 'POST', url: '/v1/auth/login', payload });

  it('multi (the default) is unchanged: sign-up is open, the Clinic ID is required, the platform console works', async () => {
    await withTenancy('multi', async () => {
      expect((await h.app.inject({ method: 'GET', url: '/v1/signup/config' })).json()).toMatchObject({ tenancy: 'multi', needsSetup: false, enabled: true, clinicIdRequired: true });
      const bare = await login({ email: h.tenantA.admin.email, password: h.tenantA.admin.password });
      expect(bare.statusCode).toBe(400);
      expect(JSON.stringify(bare.json())).toContain('organizationSlug');
      expect((await h.asPlatform({ method: 'GET', url: '/v1/platform/signups?status=held' })).statusCode).toBe(200);
    });
  });

  it('single, clinics already exist: the set-up page is closed (config, sign-up, resend)', async () => {
    await withTenancy('single', async () => {
      expect((await h.app.inject({ method: 'GET', url: '/v1/signup/config' })).json()).toMatchObject({ tenancy: 'single', needsSetup: false, enabled: false, clinicIdRequired: true }); // several clinics: the Clinic ID still tells them apart
      const signup = await h.app.inject({ method: 'POST', url: '/v1/signup', payload: form('owner@single-closed.test') });
      expect(signup.statusCode).toBe(409);
      expect(signup.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
      const resend = await h.app.inject({ method: 'POST', url: '/v1/signup/resend', payload: { email: 'owner@single-closed.test' } });
      expect(resend.statusCode).toBe(409);
      expect(resend.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    });
  });

  it('single, several clinics: no Clinic ID cannot sign in (generic answer), the Clinic ID still can', async () => {
    await withTenancy('single', async () => {
      const bare = await login({ email: h.tenantA.admin.email, password: h.tenantA.admin.password });
      expect(bare.statusCode).toBe(401);
      const withId = await login({ organizationSlug: h.tenantA.slug, email: h.tenantA.admin.email, password: h.tenantA.admin.password });
      expect(withId.statusCode).toBe(200);
    });
  });

  it('percent-encoded paths do not slip past the switches (the router decodes them): the platform console and the data export', async () => {
    const key = { [PLATFORM_KEY_HEADER]: process.env.PLATFORM_API_KEY! };
    await withTenancy('single', async () => {
      for (const url of ['/v1/%70latform/signups?status=held', '/v1/platfor%6d/signups', '/%76%31/platform/signups']) {
        const r = await h.app.inject({ method: 'GET', url, headers: key });
        expect(r.statusCode, url).toBe(404);
        expect(r.json(), url).toMatchObject({ code: 'FEATURE_OFF' });
      }
    });
    // multi: the same encoded path still reaches the console (it is the same route)
    expect((await h.app.inject({ method: 'GET', url: '/v1/%70latform/signups?status=held', headers: key })).statusCode).toBe(200);
    await withEnv({ DATA_EXPORT: 'off' }, async () => {
      for (const url of ['/v1/data-export', '/v1/data-%65xport']) {
        const r = await h.as(h.tenantA.admin, { method: 'GET', url });
        expect(r.statusCode, url).toBe(404);
        expect(r.json(), url).toMatchObject({ code: 'FEATURE_OFF' });
      }
    });
  });

  it('single: the platform console answers 404 FEATURE_OFF (key or staff session alike); multi brings it back', async () => {
    await withTenancy('single', async () => {
      const byKey = await h.asPlatform({ method: 'GET', url: '/v1/platform/signups?status=held' });
      expect(byKey.statusCode).toBe(404);
      expect(byKey.json()).toMatchObject({ code: 'FEATURE_OFF' });
      const staff = await h.app.inject({ method: 'POST', url: '/v1/platform/auth/login', payload: { email: h.staffAdmin.email, password: h.staffAdmin.password } });
      expect(staff.statusCode).toBe(404);
    });
    expect((await h.asPlatform({ method: 'GET', url: '/v1/platform/signups?status=held' })).statusCode).toBe(200);
  });
});
