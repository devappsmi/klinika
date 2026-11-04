import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getHarness, type Harness } from '../support/app.js';

/**
 * hpv AC-3: every limited endpoint reaches its threshold and refuses correctly. Thresholds
 * are resolved per request from env, so each case tightens its own and restores it.
 * Sign-up limits live in test/signup/signup.spec.ts.
 */
async function withEnv<T>(name: string, value: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env[name];
  process.env[name] = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env[name];
    else process.env[name] = prev;
  }
}

describe('rate limits on authentication endpoints (hp2 + hpv AC-3)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(() => h.close());

  const codes = async (n: number, call: (i: number) => Promise<{ statusCode: number }>) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await call(i)).statusCode);
    return out;
  };

  it('login per IP', async () => {
    const got = await withEnv('AUTH_RL_LOGIN_IP', '3/1m', () =>
      codes(4, (i) => h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-forwarded-for': '10.60.0.1' }, payload: { organizationSlug: h.tenantA.slug, email: `nobody${i}@x.test`, password: 'whatever-it-is' } })),
    );
    expect(got).toEqual([401, 401, 401, 429]);
  });

  it('password reset per IP', async () => {
    const got = await withEnv('AUTH_RL_RESET_IP', '3/1h', () =>
      codes(4, () => h.app.inject({ method: 'POST', url: '/v1/auth/password/reset', headers: { 'x-forwarded-for': '10.61.0.1' }, payload: { token: 'x'.repeat(43), newPassword: 'Some-new-passphrase-26' } })),
    );
    expect(got.slice(0, 3).every((c) => c === 400)).toBe(true);
    expect(got[3]).toBe(429);
  });

  it('forgot-password per IP', async () => {
    const got = await withEnv('AUTH_RL_FORGOT_IP', '2/1h', () =>
      codes(3, (i) => h.app.inject({ method: 'POST', url: '/v1/auth/password/forgot', headers: { 'x-forwarded-for': '10.62.0.1' }, payload: { organizationSlug: h.tenantA.slug, email: `who${i}@x.test` } })),
    );
    expect(got).toEqual([202, 202, 429]);
  });

  it('MFA verification per challenge', async () => {
    const login = await h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-forwarded-for': '10.63.0.1' }, payload: { organizationSlug: h.tenantA.slug, email: h.tenantA.admin.email, password: h.tenantA.admin.password } });
    const mfaToken = login.json().mfaToken as string;
    expect(mfaToken).toBeTruthy();
    const got = await withEnv('AUTH_RL_MFA_ACCOUNT', '3/15m', () =>
      codes(4, () => h.app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', headers: { 'x-forwarded-for': '10.63.0.1' }, payload: { mfaToken, code: '000000' } })),
    );
    expect(got.slice(0, 3).every((c) => c === 401)).toBe(true);
    expect(got[3]).toBe(429);
  });
});
