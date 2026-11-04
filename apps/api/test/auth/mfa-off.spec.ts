import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../../src/config/env.js';
import { getHarness, type Harness } from '../support/app.js';

/**
 * MFA=off (PO decision, 4 Nov 2026, development server): nobody is asked for an authenticator
 * code or made to enrol — clinic users and platform staff alike — and the UI is told. The
 * stored secrets stay, so MFA=on brings the second factor straight back.
 */
describe('MFA switched off (MFA=off)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(async () => h.close());

  async function withMfa<T>(value: 'on' | 'off', fn: () => Promise<T>): Promise<T> {
    process.env.MFA = value;
    resetEnvCache();
    try {
      return await fn();
    } finally {
      delete process.env.MFA;
      resetEnvCache();
    }
  }

  const login = (user: { email: string; password: string }) => h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { organizationSlug: h.tenantA.slug, email: user.email, password: user.password } });

  it('an enrolled clinic user signs in with the password alone; /me says MFA is off', async () => {
    await withMfa('off', async () => {
      const r = await login(h.tenantA.admin);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ mfaRequired: false, mfaEnrollmentRequired: false });
      const cookie = r.cookies.find((c) => c.name === 'ucms_session')!.value;
      const me = await h.app.inject({ method: 'GET', url: '/v1/auth/me', cookies: { ucms_session: cookie } });
      expect(me.statusCode).toBe(200);
      expect(me.json()).toMatchObject({ mfaEnrollmentRequired: false, features: { mfa: false } });
    });
  });

  it('the code step and enrolment are not offered (404 FEATURE_OFF)', async () => {
    await withMfa('off', async () => {
      const verify = await h.app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfaToken: 'x'.repeat(43), code: '000000' } });
      expect(verify.statusCode).toBe(404);
      expect(verify.json()).toMatchObject({ code: 'FEATURE_OFF' });
      const enroll = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/auth/mfa/enroll' });
      expect(enroll.statusCode).toBe(404);
      expect(enroll.json()).toMatchObject({ code: 'FEATURE_OFF' });
    });
  });

  it('platform staff sign in with the password alone and reach platform routes without a code', async () => {
    await withMfa('off', async () => {
      const r = await h.app.inject({ method: 'POST', url: '/v1/platform/auth/login', payload: { email: h.staffAdmin.email, password: h.staffAdmin.password } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ mfaRequired: false, mfaEnrollmentRequired: false });
      const cookie = r.cookies.find((c) => c.name === 'ucms_platform')!.value;
      const me = await h.app.inject({ method: 'GET', url: '/v1/platform/auth/me', cookies: { ucms_platform: cookie } });
      expect(me.json()).toMatchObject({ mfaEnrollmentRequired: false, mfaVerified: true, features: { mfa: false } });
      const list = await h.app.inject({ method: 'GET', url: '/v1/platform/staff', cookies: { ucms_platform: cookie } });
      expect(list.statusCode).toBe(200);
    });
  });

  it('switching MFA back on asks for the code again (nothing was deleted)', async () => {
    await withMfa('on', async () => {
      const r = await login(h.tenantA.admin);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ mfaRequired: true });
      const me = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' });
      expect(me.json()).toMatchObject({ features: { mfa: true } });
    });
  });
});
