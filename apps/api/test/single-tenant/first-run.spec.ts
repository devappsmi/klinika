import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { resetEnvCache } from '../../src/config/env.js';
import { createApp } from '../../src/create-app.js';
import { resetDatabase, runMigrations } from '../../src/db/migrate.js';
import { invalidateLegalCache } from '../../src/legal/legal.queries.js';
import { MailDispatcher } from '../../src/mail/mail-dispatcher.service.js';
import type { LogTransport, OutgoingMail } from '../../src/mail/mail-transport.js';
import { ProvisioningService } from '../../src/modules/provisioning/provisioning.service.js';
import { PLATFORM_KEY_HEADER } from '../../src/tenant/tenant-scope.guard.js';
import { tokenFromMail } from '../support/app.js';
import { ensureScratchDatabase, queryOn } from '../support/db.js';

/**
 * TENANCY=single, a server with NO clinic yet (PO, 14 Nov 2026): the first person to open it sets the
 * one clinic up through the sign-up form, and after that the server is that clinic's. This needs an empty
 * database, which the shared test database never is, so it runs on its own scratch database
 * (ucms_single_test, migrated here, reset for every describe block).
 */
const SCRATCH = 'ucms_single_test';
const PW = 'Correct-horse-battery-staple-26';
type App = Awaited<ReturnType<typeof createApp>>['app'];

/** An empty, migrated scratch database and an app on it, in single-clinic mode; `close()` restores the environment. */
async function bootEmpty(extra: Record<string, string> = {}) {
  const urls = await ensureScratchDatabase(SCRATCH);
  await resetDatabase(urls.migratorUrl);
  await runMigrations(urls.migratorUrl);
  const env: Record<string, string> = { DATABASE_URL: urls.appUrl, MIGRATOR_DATABASE_URL: urls.migratorUrl, TENANCY: 'single', SIGNUP_EMAIL_VERIFICATION: 'off', ...extra };
  const saved: Record<string, string | undefined> = {};
  const set = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) {
      if (!(k in saved)) saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCache();
    invalidateLegalCache();
  };
  set(env);
  const { app } = await createApp();
  const legal = (await app.inject({ method: 'GET', url: '/v1/legal/current' })).json() as { id: string; kind: string }[];
  return {
    app,
    legal,
    migratorUrl: urls.migratorUrl,
    set,
    async close() {
      await app.close();
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetEnvCache();
      invalidateLegalCache();
    },
  };
}

const formOf = (legal: { id: string; kind: string }[], email: string, clinicName: string) => ({
  email,
  password: PW,
  displayName: 'Dr. Owner',
  clinicName,
  countryCode: 'ID',
  timezone: 'Asia/Jakarta',
  locale: 'en',
  tosDocumentId: legal.find((d) => d.kind === 'tos')!.id,
  dpaDocumentId: legal.find((d) => d.kind === 'dpa')!.id,
  acceptTerms: true,
});

describe('single-clinic server: first-run set-up (TENANCY=single, empty database)', () => {
  let boot: Awaited<ReturnType<typeof bootEmpty>>;
  let app: App;
  let ownerEmail = '';

  const post = (url: string, payload: unknown): Promise<LightMyRequestResponse> => app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, headers: { 'x-forwarded-for': '10.77.0.1' } });
  const config = async () => (await app.inject({ method: 'GET', url: '/v1/signup/config' })).json() as Record<string, unknown>;
  const clinicCount = async () => Number((await queryOn<{ n: string }>(boot.migratorUrl, 'select count(*)::int as n from organization_directory'))[0]!.n);
  const mails = async (): Promise<OutgoingMail[]> => {
    const d = app.get(MailDispatcher);
    await d.runOnce();
    return (d.transport as LogTransport).sent;
  };

  beforeAll(async () => {
    boot = await bootEmpty();
    app = boot.app;
  });
  afterAll(async () => boot?.close());

  it('tells the page that the clinic has to be set up first (and that no Clinic ID is asked for)', async () => {
    expect(await config()).toMatchObject({ tenancy: 'single', needsSetup: true, enabled: true, clinicIdRequired: false });
    expect(await clinicCount()).toBe(0);
  });

  it('nobody can sign in yet, with or without a Clinic ID (the same generic answer, no error)', async () => {
    const bare = await post('/v1/auth/login', { email: 'nobody@first-run.test', password: PW });
    expect(bare.statusCode).toBe(401);
    const withId = await post('/v1/auth/login', { organizationSlug: 'klinik-satu', email: 'nobody@first-run.test', password: PW });
    expect(withId.statusCode).toBe(401);
    expect(withId.json()).toEqual(bare.json());
  });

  it('SIGNUP_ENABLED=off keeps the first-run window shut until the operator is ready', async () => {
    boot.set({ SIGNUP_ENABLED: 'off' });
    try {
      expect(await config()).toMatchObject({ needsSetup: true, enabled: false });
      const r = await post('/v1/signup', formOf(boot.legal, 'closed@first-run.test', 'Klinik Tutup'));
      expect(r.statusCode).toBe(503);
      expect(r.json()).toMatchObject({ code: 'SIGNUP_DISABLED' });
      expect(await clinicCount()).toBe(0);
    } finally {
      boot.set({ SIGNUP_ENABLED: undefined });
    }
  });

  it('two people setting the clinic up at the same moment (different names, so only the lock can stop them): exactly one clinic', async () => {
    const [a, b] = await Promise.all([post('/v1/signup', formOf(boot.legal, 'first@first-run-a.test', 'Klinik Pertama')), post('/v1/signup', formOf(boot.legal, 'second@first-run-b.test', 'Klinik Kedua'))]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const winner = a.statusCode === 201 ? a : b;
    const loser = a.statusCode === 201 ? b : a;
    ownerEmail = a.statusCode === 201 ? 'first@first-run-a.test' : 'second@first-run-b.test';
    expect(loser.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    expect(winner.json()).toMatchObject({ status: 'provisioned', signedIn: true });
    expect(winner.cookies.some((c) => c.name === 'ucms_session')).toBe(true);
    expect(await clinicCount()).toBe(1);
  });

  it('the welcome e-mail has no Clinic ID to keep (there is only one clinic)', async () => {
    const welcome = (await mails()).find((m) => m.to === ownerEmail && /is ready on UCMS/.test(m.subject));
    expect(welcome, 'welcome mail').toBeTruthy();
    expect(welcome!.text).not.toMatch(/Clinic ID/);
    expect(welcome!.text).toContain('/auth/login');
    expect(welcome!.text).not.toContain('?clinic=');
  });

  it('afterwards the set-up page is closed for good: config, a new set-up and a resend all say so', async () => {
    expect(await config()).toMatchObject({ tenancy: 'single', needsSetup: false, enabled: false, clinicIdRequired: false });
    const again = await post('/v1/signup', formOf(boot.legal, 'third@first-run-c.test', 'Klinik Ketiga'));
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    const resend = await post('/v1/signup/resend', { email: 'third@first-run-c.test' });
    expect(resend.statusCode).toBe(409);
    expect(resend.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    expect(await clinicCount()).toBe(1);
  });

  it('the guard holds on its own: provisioning a second clinic directly (the platform path) is refused', async () => {
    const provisioning = app.get(ProvisioningService);
    const err = await provisioning
      .provision({ slug: 'klinik-lain', name: 'Klinik Lain', countryCode: 'ID', timezone: 'Asia/Jakarta', defaultSite: { code: 'MAIN' }, admin: { email: 'lain@first-run-d.test', displayName: 'Lain' }, source: 'platform' }, { type: 'system' })
      .then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: 'SETUP_COMPLETE' });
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

  it('"forgot password" without a Clinic ID mails the owner a reset link, and answers the same for an unknown address', async () => {
    const known = await post('/v1/auth/password/forgot', { email: ownerEmail });
    const unknown = await post('/v1/auth/password/forgot', { email: 'nobody@first-run.test' });
    expect(known.statusCode).toBe(unknown.statusCode);
    expect(known.statusCode).toBeLessThan(300);
    const sent = await mails();
    expect(sent.some((m) => m.to === ownerEmail && /\/auth\/reset-password\?token=/.test(m.text))).toBe(true);
    expect(sent.some((m) => m.to === 'nobody@first-run.test')).toBe(false);
  });

  it('the per-account limit counts the e-mail, not the Clinic ID: a new Clinic ID is not a new bucket', async () => {
    const email = 'limit@first-run.test'; // an unknown address is limited like a known one
    const answers: number[] = [];
    for (const slug of ['aaa', 'bbb', 'ccc', 'ddd']) answers.push((await post('/v1/auth/password/forgot', { organizationSlug: slug, email })).statusCode);
    expect(answers.slice(0, 3).every((s) => s < 300)).toBe(true);
    expect(answers[3]).toBe(429);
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

describe('single-clinic server with e-mail confirmation on: the first set-up through the link', () => {
  let boot: Awaited<ReturnType<typeof bootEmpty>>;
  let app: App;
  const post = (url: string, payload: unknown): Promise<LightMyRequestResponse> => app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, headers: { 'x-forwarded-for': '10.78.0.1' } });
  const clinicCount = async () => Number((await queryOn<{ n: string }>(boot.migratorUrl, 'select count(*)::int as n from organization_directory'))[0]!.n);
  const mailTo = async (email: string): Promise<OutgoingMail> => {
    const d = app.get(MailDispatcher);
    await d.runOnce();
    return (d.transport as LogTransport).sent.filter((m) => m.to === email && /token=/.test(m.text)).at(-1)!;
  };

  beforeAll(async () => {
    boot = await bootEmpty({ SIGNUP_EMAIL_VERIFICATION: 'on' });
    app = boot.app;
  });
  afterAll(async () => boot?.close());

  it('two visitors both get a link; the first to confirm creates the clinic, the other link then answers 409 and no second clinic exists', async () => {
    const a = 'first@confirm-a.test';
    const b = 'second@confirm-b.test';
    expect((await post('/v1/signup', formOf(boot.legal, a, 'Klinik Link Satu'))).statusCode).toBe(202);
    expect((await post('/v1/signup', formOf(boot.legal, b, 'Klinik Link Dua'))).statusCode).toBe(202);
    const tokenA = tokenFromMail(await mailTo(a));
    const tokenB = tokenFromMail(await mailTo(b));

    const first = await post('/v1/signup/verify', { token: tokenA, password: PW });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ status: 'provisioned', signedIn: true });

    const late = await post('/v1/signup/verify', { token: tokenB, password: PW });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ code: 'SETUP_COMPLETE' });
    expect(await clinicCount()).toBe(1);

    // A double click on the first link still answers "already done", not an error.
    const again = await post('/v1/signup/verify', { token: tokenA, password: PW });
    expect(again.statusCode).toBe(200);
    expect(await clinicCount()).toBe(1);
  });
});
