import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_KEY_HEADER } from '../../src/tenant/tenant-scope.guard.js';
import { resetEnvCache } from '../../src/config/env.js';
import { createApp } from '../../src/create-app.js';
import { resetDatabase, runMigrations } from '../../src/db/migrate.js';
import { invalidateLegalCache } from '../../src/legal/legal.queries.js';
import { ensureScratchDatabase, queryOn } from '../support/db.js';

/**
 * TENANCY=single, a server with NO clinic yet (PO, 14 Nov 2026): the first person to open it sets the
 * one clinic up through the sign-up form, and after that the server is that clinic's. This needs an empty
 * database, which the shared test database never is, so it runs on its own scratch database
 * (ucms_single_test, migrated here, reset on every run).
 */
const SCRATCH = 'ucms_single_test';
const PW = 'Correct-horse-battery-staple-26';
type App = Awaited<ReturnType<typeof createApp>>['app'];

describe('single-clinic server: first-run set-up (TENANCY=single, empty database)', () => {
  let app: App;
  let migratorUrl: string;
  let legal: { id: string; kind: string }[];
  let ownerEmail = '';
  const saved: Record<string, string | undefined> = {};

  const body = (email: string) => ({
    email,
    password: PW,
    displayName: 'Dr. Owner',
    clinicName: 'Klinik Satu',
    countryCode: 'ID',
    timezone: 'Asia/Jakarta',
    locale: 'en',
    tosDocumentId: legal.find((d) => d.kind === 'tos')!.id,
    dpaDocumentId: legal.find((d) => d.kind === 'dpa')!.id,
    acceptTerms: true,
  });
  const post = (url: string, payload: unknown): Promise<LightMyRequestResponse> => app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, headers: { 'x-forwarded-for': '10.77.0.1' } });
  const config = async () => (await app.inject({ method: 'GET', url: '/v1/signup/config' })).json() as Record<string, unknown>;
  const clinicCount = async () => Number((await queryOn<{ n: string }>(migratorUrl, 'select count(*)::int as n from organization_directory'))[0]!.n);

  beforeAll(async () => {
    const urls = await ensureScratchDatabase(SCRATCH);
    migratorUrl = urls.migratorUrl;
    await resetDatabase(migratorUrl);
    await runMigrations(migratorUrl);
    const env: Record<string, string> = { DATABASE_URL: urls.appUrl, MIGRATOR_DATABASE_URL: urls.migratorUrl, TENANCY: 'single', SIGNUP_EMAIL_VERIFICATION: 'off' };
    for (const [k, v] of Object.entries(env)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    resetEnvCache();
    invalidateLegalCache();
    ({ app } = await createApp());
    legal = (await app.inject({ method: 'GET', url: '/v1/legal/current' })).json();
  });

  afterAll(async () => {
    await app?.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCache();
    invalidateLegalCache();
  });

  it('tells the page that the clinic has to be set up first', async () => {
    expect(await config()).toMatchObject({ tenancy: 'single', needsSetup: true, enabled: true });
    expect(await clinicCount()).toBe(0);
  });

  it('nobody can sign in yet, with or without a Clinic ID (the same generic answer, no error)', async () => {
    const bare = await post('/v1/auth/login', { email: 'nobody@first-run.test', password: PW });
    expect(bare.statusCode).toBe(401);
    const withId = await post('/v1/auth/login', { organizationSlug: 'klinik-satu', email: 'nobody@first-run.test', password: PW });
    expect(withId.statusCode).toBe(401);
    expect(withId.json()).toEqual(bare.json());
  });

  it('two people setting the clinic up at the same moment: exactly one clinic is created', async () => {
    const [a, b] = await Promise.all([post('/v1/signup', body('first@first-run-a.test')), post('/v1/signup', body('second@first-run-b.test'))]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const winner = a.statusCode === 201 ? a : b;
    const loser = a.statusCode === 201 ? b : a;
    ownerEmail = a.statusCode === 201 ? 'first@first-run-a.test' : 'second@first-run-b.test';
    expect(loser.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    expect(winner.json()).toMatchObject({ status: 'provisioned', signedIn: true });
    expect(winner.cookies.some((c) => c.name === 'ucms_session')).toBe(true);
    expect(await clinicCount()).toBe(1);
  });

  it('afterwards the set-up page is closed for good: config, a new set-up and a resend all say so', async () => {
    expect(await config()).toMatchObject({ tenancy: 'single', needsSetup: false, enabled: false });
    const again = await post('/v1/signup', body('third@first-run-c.test'));
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    const resend = await post('/v1/signup/resend', { email: 'third@first-run-c.test' });
    expect(resend.statusCode).toBe(409);
    expect(resend.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    expect(await clinicCount()).toBe(1);
  });

  it('signing in needs no Clinic ID; a wrong one is ignored; a wrong password still fails', async () => {
    const email = ownerEmail;
    expect(email).not.toBe('');
    const bare = await post('/v1/auth/login', { email, password: PW });
    expect(bare.statusCode).toBe(200);
    expect(bare.cookies.some((c) => c.name === 'ucms_session')).toBe(true);
    expect((await post('/v1/auth/login', { organizationSlug: 'no-such-clinic', email, password: PW })).statusCode).toBe(200);
    expect((await post('/v1/auth/login', { email, password: `${PW}-wrong` })).statusCode).toBe(401);
  });

  it('"forgot password" without a Clinic ID answers as always (the answer never says whether the account exists)', async () => {
    const known = await post('/v1/auth/password/forgot', { email: ownerEmail });
    const unknown = await post('/v1/auth/password/forgot', { email: 'nobody@first-run.test' });
    expect(known.statusCode).toBe(unknown.statusCode);
    expect(known.statusCode).toBeLessThan(300);
  });

  it('the platform console is off: its routes answer 404 FEATURE_OFF, even with the platform key', async () => {
    const key = { [PLATFORM_KEY_HEADER]: process.env.PLATFORM_API_KEY! };
    const list = await app.inject({ method: 'GET', url: '/v1/platform/signups', headers: key });
    expect(list.statusCode).toBe(404);
    expect(list.json()).toMatchObject({ code: 'FEATURE_OFF' });
    const login = await app.inject({ method: 'POST', url: '/v1/platform/auth/login', payload: { email: 'staff@first-run.test', password: PW } });
    expect(login.statusCode).toBe(404);
    expect(login.json()).toMatchObject({ code: 'FEATURE_OFF' });
  });
});
