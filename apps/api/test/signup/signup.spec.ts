import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpNow } from '../../src/auth/totp.js';
import { resetEnvCache } from '../../src/config/env.js';
import { invalidateLegalCache } from '../../src/legal/legal.queries.js';
import { appClient, countScoped } from '../support/db.js';
import { cookieOf, getHarness, tokenFromMail, type Harness, type TestUser } from '../support/app.js';

/**
 * WS-5 public sign-up (tickets hph, hpm, hpk, hpn, hpv). Every test signs up from its own
 * IP range and e-mail domain so in-memory rate-limit buckets and DB-backed abuse signals
 * from one case never bleed into another.
 */
const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e5).toString(36)}`;
const PW = 'Correct-horse-battery-staple-26';

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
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

describe('public sign-up (WS-5)', () => {
  let h: Harness;
  let legal: { id: string; kind: string; version: string; isDraft: boolean; sha256: string }[];

  const form = (email: string, extra: Record<string, unknown> = {}) => ({
    email,
    password: PW,
    displayName: 'Dr. Owner',
    clinicName: 'Klinik Bunda Sehat',
    countryCode: 'ID',
    timezone: 'Asia/Jakarta',
    locale: 'en',
    tosDocumentId: legal.find((d) => d.kind === 'tos')!.id,
    dpaDocumentId: legal.find((d) => d.kind === 'dpa')!.id,
    acceptTerms: true,
    ...extra,
  });
  const post = (url: string, payload: unknown, ip: string): Promise<LightMyRequestResponse> => h.app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, headers: { 'x-forwarded-for': ip } });
  const lastMailTo = async (email: string) => (await h.deliverMail()).filter((m) => m.to === email).at(-1)!;
  const held = async (email: string) => {
    const list = (await h.asPlatform({ method: 'GET', url: '/v1/platform/signups?status=held' })).json() as { id: string; email: string; riskFlags: string[] }[];
    return list.find((r) => r.email === email);
  };

  beforeAll(async () => {
    h = await getHarness();
    legal = (await h.app.inject({ method: 'GET', url: '/v1/legal/current' })).json();
  });
  afterAll(() => h.close());

  // ---------------------------------------------------------------------------
  describe('end to end (hpv AC-1)', () => {
    it('sign-up → e-mail → verify → MFA → ToS/DPA recorded → wizard 1–4 → configured', async () => {
      const email = `owner@e2e-${run}.test`;
      const res = await h.signUp({ email, password: PW, clinicName: 'Klinik Bunda Sehat', displayName: 'Dr. Owner', ip: '10.10.0.1' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'provisioned', signedIn: true });
      const slug = String(res.body.organizationSlug);
      expect(slug).toMatch(/^klinik-bunda-sehat/);
      expect(res.mail.subject).toContain('Klinik Bunda Sehat');

      const admin: TestUser = { userId: '', email, password: PW, roleKey: 'clinic_admin', cookie: res.cookie! };
      // Signed in straight away, but the Clinic Admin role still demands MFA first.
      let me = (await h.as(admin, { method: 'GET', url: '/v1/auth/me' })).json();
      expect(me).toMatchObject({ mfaEnrollmentRequired: true, mustChangePassword: false, legalPending: false, organizationStatus: 'setup' });
      expect((await h.as(admin, { method: 'GET', url: '/v1/onboarding' })).json()).toMatchObject({ code: 'MFA_ENROLLMENT_REQUIRED' });

      let r = await h.as(admin, { method: 'POST', url: '/v1/auth/mfa/enroll' });
      admin.totpSecret = r.json().secret;
      expect((await h.as(admin, { method: 'POST', url: '/v1/auth/mfa/enroll/confirm', payload: { code: totpNow(admin.totpSecret!) } })).statusCode).toBe(200);

      // Welcome e-mail carries the Clinic ID needed to sign in later.
      const welcome = await lastMailTo(email);
      expect(welcome.subject).toContain('is ready');
      expect(welcome.text).toContain(`Clinic ID: ${slug}`);

      // ToS + DPA acceptance from the form is on record: version, text hash, IP, context.
      const acc = (await h.as(admin, { method: 'GET', url: '/v1/legal/acceptances' })).json() as { kind: string; version: string; textSha256: string; ip: string; context: string; userEmail: string }[];
      expect(acc.map((a) => a.kind).sort()).toEqual(['dpa', 'tos']);
      for (const a of acc) {
        expect(a).toMatchObject({ context: 'signup', ip: '10.10.0.1', userEmail: email });
        expect(a.textSha256).toBe(legal.find((d) => d.kind === a.kind)!.sha256);
      }

      // Wizard: progress is persisted and ordered.
      let ob = (await h.as(admin, { method: 'GET', url: '/v1/onboarding' })).json();
      expect(ob).toMatchObject({ slug, status: 'setup', next: 'account', blockers: [] });
      expect((await h.as(admin, { method: 'POST', url: '/v1/onboarding/steps/account/complete' })).statusCode).toBe(200);
      r = await h.as(admin, { method: 'POST', url: '/v1/onboarding/steps/profile/complete' });
      expect(r.statusCode).toBe(422);
      expect(r.json()).toMatchObject({ code: 'ONBOARDING_INCOMPLETE', missing: ['address.line1', 'address.city', 'contact'] });
      expect((await h.as(admin, { method: 'PATCH', url: '/v1/organization', payload: { address: { line1: 'Jl. Melati 1', city: 'Bandung' }, phone: '+62 22 555 0100' } })).statusCode).toBe(200);
      expect((await h.as(admin, { method: 'POST', url: '/v1/onboarding/steps/profile/complete' })).statusCode).toBe(200);

      // Leave and come back: a fresh session resumes at step 3.
      admin.cookie = await h.login({ id: '', slug, name: '', siteId: '', marker: '', admin, staff: admin, roleIds: {} }, admin);
      ob = (await h.as(admin, { method: 'GET', url: '/v1/onboarding' })).json();
      expect(ob.next).toBe('localization');
      expect(ob.steps.filter((s: { done: boolean }) => s.done).map((s: { key: string }) => s.key)).toEqual(['account', 'profile']);

      expect((await h.as(admin, { method: 'POST', url: '/v1/onboarding/steps/localization/complete' })).statusCode).toBe(200);
      r = await h.as(admin, { method: 'POST', url: '/v1/onboarding/steps/regulatory/complete' });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ status: 'configured', next: null });
      me = (await h.as(admin, { method: 'GET', url: '/v1/auth/me' })).json();
      expect(me.organizationStatus).toBe('configured');
      const audit = (await h.as(admin, { method: 'GET', url: '/v1/audit-events?action=organization.configured' })).json() as unknown[];
      expect(audit).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------------------
  describe('verification (hph)', () => {
    it('needs the token AND the password chosen at sign-up; repeated wrong passwords kill the link', async () => {
      const email = `pw@verify-${run}.test`;
      expect((await post('/v1/signup', form(email), '10.11.0.1')).statusCode).toBe(202);
      const token = tokenFromMail(await lastMailTo(email));
      for (let i = 0; i < 4; i++) {
        const r = await post('/v1/signup/verify', { token, password: 'not-the-password-at-all' }, '10.11.0.1');
        expect(r.statusCode).toBe(401);
        expect(r.json().code).toBe('SIGNUP_PASSWORD_MISMATCH');
      }
      expect((await post('/v1/signup/verify', { token, password: 'still-not-it-sorry' }, '10.11.0.1')).json().code).toBe('SIGNUP_TOKEN_LOCKED');
      // Even the right password cannot use a locked link …
      expect((await post('/v1/signup/verify', { token, password: PW }, '10.11.0.1')).json().code).toBe('SIGNUP_TOKEN_INVALID');
      // … but a resend issues a working one.
      expect((await post('/v1/signup/resend', { email }, '10.11.0.1')).statusCode).toBe(202);
      const fresh = tokenFromMail(await lastMailTo(email));
      expect((await post('/v1/signup/verify', { token: fresh, password: PW }, '10.11.0.1')).statusCode).toBe(201);
    });

    it('re-submitting resumes the same request (no overwrite, no duplicate tenant); a double click is idempotent', async () => {
      const email = `again@resume-${run}.test`;
      expect((await post('/v1/signup', form(email), '10.12.0.1')).statusCode).toBe(202);
      // Second submission with a different password must NOT replace the first one.
      expect((await post('/v1/signup', form(email, { password: 'An0ther-different-passphrase', clinicName: 'Hijacked' }), '10.12.0.2')).statusCode).toBe(202);
      const app = appClient();
      await app.connect();
      try {
        expect(await countScoped(app, 'signup_request', { platform: true, where: 'email = $1', params: [email] })).toBe(1);
      } finally {
        await app.end();
      }
      const token = tokenFromMail(await lastMailTo(email));
      expect((await post('/v1/signup/verify', { token, password: 'An0ther-different-passphrase' }, '10.12.0.1')).statusCode).toBe(401);
      const first = await post('/v1/signup/verify', { token, password: PW }, '10.12.0.1');
      expect(first.statusCode).toBe(201);
      expect(cookieOf(first)).toBeTruthy();
      const second = await post('/v1/signup/verify', { token, password: PW }, '10.12.0.1');
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({ status: 'provisioned', alreadyDone: true, organizationSlug: first.json().organizationSlug });
      expect(first.json().organizationSlug).toMatch(/^klinik-bunda-sehat/); // not "hijacked"
    });

    it('an expired link is refused with 410; resend replaces it and the old one stops working', async () => {
      const email = `late@expiry-${run}.test`;
      await withEnv({ SIGNUP_VERIFY_TTL_HOURS: '0' }, async () => {
        expect((await post('/v1/signup', form(email), '10.13.0.1')).statusCode).toBe(202);
      });
      const old = tokenFromMail(await lastMailTo(email));
      const r = await post('/v1/signup/verify', { token: old, password: PW }, '10.13.0.1');
      expect(r.statusCode).toBe(410);
      expect(r.json().code).toBe('SIGNUP_TOKEN_EXPIRED');
      expect((await post('/v1/signup/resend', { email }, '10.13.0.1')).statusCode).toBe(202);
      const fresh = tokenFromMail(await lastMailTo(email));
      expect(fresh).not.toBe(old);
      expect((await post('/v1/signup/verify', { token: old, password: PW }, '10.13.0.1')).statusCode).toBe(400);
      expect((await post('/v1/signup/verify', { token: fresh, password: PW }, '10.13.0.1')).statusCode).toBe(201);
    });

    it('resend answers identically for unknown addresses', async () => {
      const a = await post('/v1/signup/resend', { email: `nobody@unknown-${run}.test` }, '10.14.0.1');
      expect(a.statusCode).toBe(202);
      expect(a.json()).toEqual({ status: 'verification_sent', resendAfterSeconds: expect.any(Number) });
    });

    it('never-verified requests are purged by maintenance after the retention threshold (hph AC-5)', async () => {
      const email = `ghost@purge-${run}.test`;
      expect((await post('/v1/signup', form(email), '10.15.0.1')).statusCode).toBe(202);
      const app = appClient();
      await app.connect();
      try {
        expect(await countScoped(app, 'signup_request', { platform: true, where: 'email = $1', params: [email] })).toBe(1);
        // Default threshold keeps it …
        await h.asPlatform({ method: 'POST', url: '/v1/platform/signups/maintenance' });
        expect(await countScoped(app, 'signup_request', { platform: true, where: 'email = $1', params: [email] })).toBe(1);
        // … a zero-hour threshold purges it, and the purge is audited.
        const r = await withEnv({ SIGNUP_UNVERIFIED_RETENTION_HOURS: '0' }, () => h.asPlatform({ method: 'POST', url: '/v1/platform/signups/maintenance' }));
        expect(r.json().purgedUnverified).toBeGreaterThanOrEqual(1);
        expect(await countScoped(app, 'signup_request', { platform: true, where: 'email = $1', params: [email] })).toBe(0);
        expect(await countScoped(app, 'platform_audit_event', { platform: true, where: `action = 'signup.purged'` })).toBeGreaterThanOrEqual(1);
      } finally {
        await app.end();
      }
    });

    it('every step is in the platform audit trail (hph AC-6)', async () => {
      const app = appClient();
      await app.connect();
      try {
        for (const action of ['signup.requested', 'signup.resubmitted', 'signup.verify_failed', 'signup.verified', 'signup.provisioned', 'signup.resend_requested', 'tenant.provisioned']) {
          expect(await countScoped(app, 'platform_audit_event', { platform: true, where: 'action = $1', params: [action] }), action).toBeGreaterThan(0);
        }
        // The audit trail does not hold passwords or raw tokens.
        expect(await countScoped(app, 'platform_audit_event', { platform: true, where: `metadata::text ILIKE $1`, params: [`%${PW}%`] })).toBe(0);
      } finally {
        await app.end();
      }
    });
  });

  // ---------------------------------------------------------------------------
  describe('ToS / DPA at sign-up (hpj)', () => {
    it('the versions shown must still be in force', async () => {
      const r = await post('/v1/signup', form(`stale@legal-${run}.test`, { tosDocumentId: crypto.randomUUID() }), '10.16.0.1');
      expect(r.statusCode).toBe(409);
      expect(r.json().code).toBe('LEGAL_VERSION_CHANGED');
    });

    it('acceptance is mandatory', async () => {
      const r = await post('/v1/signup', form(`noterms@legal-${run}.test`, { acceptTerms: false }), '10.16.0.2');
      expect(r.statusCode).toBe(400);
    });

    it('draft placeholder terms are refused where drafts are not allowed (production default)', async () => {
      await withEnv({ LEGAL_ALLOW_DRAFT: 'off' }, async () => {
        const current = (await h.app.inject({ method: 'GET', url: '/v1/legal/current' })).json() as unknown[];
        if (current.length < 2) {
          const r = await post('/v1/signup', form(`draft@legal-${run}.test`), '10.16.0.3');
          expect(r.statusCode).toBe(503);
          expect(r.json().code).toBe('LEGAL_NOT_READY');
        }
      });
    });
  });

  // ---------------------------------------------------------------------------
  describe('abuse prevention (hpm)', () => {
    it('disposable domains are refused, subdomains too, and the list updates without a deploy', async () => {
      for (const email of ['x@mailinator.com', 'y@inbox.mailinator.com']) {
        const r = await post('/v1/signup', form(email), '10.17.0.1');
        expect(r.statusCode).toBe(422);
        expect(r.json().code).toBe('EMAIL_DISPOSABLE');
      }
      const domain = `throwaway-${run}.test`;
      expect((await post('/v1/signup', form(`a@${domain}`), '10.17.0.2')).statusCode).toBe(202);
      expect((await h.asStaff(h.staffReviewer, { method: 'POST', url: '/v1/platform/disposable-domains', payload: { domains: [domain] } })).json()).toEqual({ added: 1 });
      expect((await post('/v1/signup', form(`b@${domain}`), '10.17.0.3')).json().code).toBe('EMAIL_DISPOSABLE');
      expect((await h.asStaff(h.staffReviewer, { method: 'DELETE', url: `/v1/platform/disposable-domains/${domain}` })).statusCode).toBe(200);
      expect((await post('/v1/signup', form(`c@${domain}`), '10.17.0.4')).statusCode).toBe(202);
    });

    it('similar e-mails in a short time are HELD for review (not blocked); a reviewer releases or rejects', async () => {
      const domain = `mass-${run}.test`;
      await withEnv({ SIGNUP_SIMILAR_EMAIL_THRESHOLD: '3' }, async () => {
        const results = [];
        for (const [i, local] of ['klinik.sehat1', 'klinik.sehat2', 'klinik_sehat3', 'klinik-sehat04'].entries()) {
          results.push(await h.signUp({ email: `${local}@${domain}`, password: PW, clinicName: `Mass ${i}`, ip: `10.18.${i}.1` }));
        }
        expect(results.map((r) => r.status)).toEqual([201, 201, 202, 202]);
        expect(results[2]!.body).toEqual({ status: 'held' });
        expect(results[2]!.cookie).toBeUndefined();
      });
      const third = await held(`klinik_sehat3@${domain}`);
      expect(third?.riskFlags).toContain('similar_email');
      expect((await lastMailTo(`klinik_sehat3@${domain}`)).subject).toContain('being reviewed');

      // Release → provisioned; the person signs in with the password they chose.
      // The shared key cannot decide; a named staff member does, and is recorded as the reviewer.
      expect((await h.asPlatform({ method: 'POST', url: `/v1/platform/signups/${third!.id}/release`, payload: {} })).json().code).toBe('PLATFORM_STAFF_REQUIRED');
      const rel = await h.asStaff(h.staffReviewer, { method: 'POST', url: `/v1/platform/signups/${third!.id}/release`, payload: { note: 'Called the clinic, legitimate' } });
      expect(rel.statusCode).toBe(200);
      const slug = rel.json().organizationSlug as string;
      expect((await lastMailTo(`klinik_sehat3@${domain}`)).text).toContain(`Clinic ID: ${slug}`);
      const login = await h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { organizationSlug: slug, email: `klinik_sehat3@${domain}`, password: PW } });
      expect(login.statusCode).toBe(200);
      expect(login.json()).toMatchObject({ mfaRequired: false, mfaEnrollmentRequired: true });

      // Reject → nothing is created; the link is dead.
      const fourth = await held(`klinik-sehat04@${domain}`);
      expect((await h.asStaff(h.staffReviewer, { method: 'POST', url: `/v1/platform/signups/${fourth!.id}/reject`, payload: { note: 'scripted' } })).statusCode).toBe(200);
      const reviewed = (await h.asStaff(h.staffReviewer, { method: 'GET', url: '/v1/platform/signups?status=rejected' })).json() as { id: string; reviewedBy: string }[];
      expect(reviewed.find((r) => r.id === fourth!.id)?.reviewedBy).toBe(h.staffReviewer.email);
      const verifyAgain = await post('/v1/signup/verify', { token: tokenFromMail((await h.deliverMail()).filter((m) => m.to === `klinik-sehat04@${domain}` && /token=/.test(m.text)).at(-1)!), password: PW }, '10.18.3.1');
      expect(verifyAgain.json().code).toBe('SIGNUP_TOKEN_INVALID');
      expect((await h.asStaff(h.staffReviewer, { method: 'POST', url: `/v1/platform/signups/${fourth!.id}/release`, payload: {} })).statusCode).toBe(409);
    });

    it('a burst from one network block is held', async () => {
      await withEnv({ SIGNUP_NETWORK_BURST_THRESHOLD: '3' }, async () => {
        const statuses = [];
        for (const i of [1, 2, 3]) statuses.push((await h.signUp({ email: `n${i}-${run}@burst${i}-${run}.test`, password: PW, clinicName: `Burst ${i}`, ip: `10.19.7.${i}` })).status);
        expect(statuses).toEqual([201, 201, 202]);
      });
      expect((await held(`n3-${run}@burst3-${run}.test`))?.riskFlags).toContain('network_burst');
    });

    it('a repeated device fingerprint is held', async () => {
      const fp = 'abcdef0123456789abcdef01';
      await withEnv({ SIGNUP_FINGERPRINT_THRESHOLD: '2' }, async () => {
        const a = await h.signUp({ email: `fp1@fpa-${run}.test`, password: PW, clinicName: 'FP 1', ip: '10.20.1.1', fingerprint: fp });
        const b = await h.signUp({ email: `fp2@fpb-${run}.test`, password: PW, clinicName: 'FP 2', ip: '10.20.2.1', fingerprint: fp });
        expect([a.status, b.status]).toEqual([201, 202]);
      });
      expect((await held(`fp2@fpb-${run}.test`))?.riskFlags).toContain('shared_fingerprint');
    });

    it('rate limits: per IP, per /24 network block, per e-mail on resend, per token on verify (hpv AC-3)', async () => {
      await withEnv({ SIGNUP_RL_IP: '2/1h' }, async () => {
        const codes = [];
        for (const i of [1, 2, 3]) codes.push((await post('/v1/signup', form(`ip${i}@rl-ip-${run}.test`), '10.21.0.1')).statusCode);
        expect(codes).toEqual([202, 202, 429]);
      });
      await withEnv({ SIGNUP_RL_NET: '3/1h' }, async () => {
        const res = [];
        for (const i of [1, 2, 3, 4]) res.push(await post('/v1/signup', form(`net${i}@rl-net-${run}.test`), `10.22.5.${i}`));
        expect(res.map((r) => r.statusCode)).toEqual([202, 202, 202, 429]);
        expect(res[3]!.headers['retry-after']).toBeTruthy();
        expect(res[3]!.json()).toEqual({ code: 'RATE_LIMITED', message: 'Too many attempts. Try again later.' });
      });
      await withEnv({ SIGNUP_RL_RESEND_EMAIL: '2/1h' }, async () => {
        const codes = [];
        for (const i of [1, 2, 3]) codes.push((await post('/v1/signup/resend', { email: `net1@rl-net-${run}.test` }, `10.23.${i}.1`)).statusCode);
        expect(codes).toEqual([202, 202, 429]);
      });
      await withEnv({ SIGNUP_RL_VERIFY_TOKEN: '2/15m' }, async () => {
        const token = tokenFromMail(await lastMailTo(`net1@rl-net-${run}.test`));
        const codes = [];
        for (const i of [1, 2, 3]) codes.push((await post('/v1/signup/verify', { token, password: 'wrong-password-here' }, `10.24.${i}.1`)).statusCode);
        expect(codes).toEqual([401, 401, 429]);
      });
    });

    it('kill switch: SIGNUP_ENABLED=off pauses registration', async () => {
      await withEnv({ SIGNUP_ENABLED: 'off' }, async () => {
        const r = await post('/v1/signup', form(`paused@kill-${run}.test`), '10.25.0.1');
        expect(r.statusCode).toBe(503);
        expect(r.json().code).toBe('SIGNUP_DISABLED');
        expect((await h.app.inject({ method: 'GET', url: '/v1/signup/config' })).json().enabled).toBe(false);
      });
    });

    // -------------------------------------------------------------------------
    // SIGNUP_EMAIL_VERIFICATION=off (development server without e-mail)
    // -------------------------------------------------------------------------
    const platformQuery = async <T extends Record<string, unknown>>(text: string, params: unknown[] = [], tenantId?: string): Promise<T[]> => {
      const c = appClient();
      await c.connect();
      try {
        await c.query('BEGIN');
        await c.query(`select set_config('app.platform_scope', 'platform', true)`);
        if (tenantId) await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
        const r = await c.query<T>(text, params);
        await c.query('COMMIT');
        return r.rows;
      } finally {
        await c.end();
      }
    };
    const requestsFor = (email: string) => platformQuery<{ id: string; status: string; provisioned_organization_id: string | null; verify_failed_attempts: number; risk_flags: string[] }>('select id, status, provisioned_organization_id, verify_failed_attempts, risk_flags from signup_request where email = $1 order by created_at', [email]);
    const auditCount = async (action: string, subjectId: string) => (await platformQuery<{ n: number }>('select count(*)::int as n from platform_audit_event where action = $1 and subject_id = $2', [action, subjectId]))[0]!.n;

    it('SIGNUP_EMAIL_VERIFICATION=off: provisioned and signed in at once, no link mailed; a repeat does not create a second clinic', async () => {
      await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'off' }, async () => {
        expect((await h.app.inject({ method: 'GET', url: '/v1/signup/config' })).json().emailVerification).toBe(false);
        const email = `owner@noverify-${run}.test`;
        const r = await post('/v1/signup', form(email, { clinicName: 'Klinik Tanpa Email' }), '10.27.0.1');
        expect(r.statusCode, r.body).toBe(201);
        expect(r.json()).toMatchObject({ status: 'provisioned', signedIn: true, organizationSlug: expect.stringMatching(/^klinik-tanpa-email/) });
        const cookie = cookieOf(r)!;
        expect(cookie).toBeTruthy();
        const owner: TestUser = { userId: '', email, password: PW, roleKey: 'clinic_admin', cookie };
        const me = await h.as(owner, { method: 'GET', url: '/v1/auth/me' });
        expect(me.statusCode).toBe(200);
        expect(me.json()).toMatchObject({ email, mfaEnrollmentRequired: true });
        // No confirmation e-mail was queued for it.
        expect((await h.deliverMail()).filter((m) => m.to === email && /token=/.test(m.text))).toEqual([]);

        // Submitting the same form again (back button, second click) creates nothing: same password or not.
        for (const [i, extra] of [{}, { password: 'An0ther-different-passphrase' }].entries()) {
          const again = await post('/v1/signup', form(email, extra), `10.27.0.${10 + i}`);
          expect(again.statusCode, again.body).toBe(409);
          expect(again.json().code).toBe('SIGNUP_ALREADY_PROVISIONED');
          expect(cookieOf(again)).toBeFalsy();
        }
        const rows = await requestsFor(email);
        expect(rows.map((x) => x.status)).toEqual(['provisioned']);

        // The audit trail says what happened: no verification, an unverified session.
        expect(await auditCount('signup.verification_skipped', rows[0]!.id)).toBe(1);
        const via = await platformQuery<{ via: string }>(`select metadata->>'via' as via from audit_event where action = 'auth.login.succeeded' and organization_id = $1`, [rows[0]!.provisioned_organization_id], rows[0]!.provisioned_organization_id!);
        expect(via.map((x) => x.via)).toEqual(['signup_unverified']);
      });
    });

    it('SIGNUP_EMAIL_VERIFICATION=off: a waiting request resumes only with its password; wrong ones are counted, audited and lock it', async () => {
      const waiting = `waiting@noverify-${run}.test`;
      await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'on' }, async () => expect((await post('/v1/signup', form(waiting), '10.28.0.1')).statusCode).toBe(202));
      const token = tokenFromMail(await lastMailTo(waiting));
      await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'off' }, async () => {
        // Each guess from another network: per-IP limits are not what stops this.
        for (let i = 1; i <= 4; i++) {
          const wrong = await post('/v1/signup', form(waiting, { password: `Wrong-guess-number-${i}-xyz`, clinicName: 'Hijacked' }), `10.28.${i}.1`);
          expect(wrong.statusCode).toBe(409);
          expect(wrong.json().code).toBe('SIGNUP_PENDING');
        }
        const fifth = await post('/v1/signup', form(waiting, { password: 'Wrong-guess-number-5-xyz' }), '10.28.5.1');
        expect(fifth.json().code).toBe('SIGNUP_LOCKED');
        // Locked: even the right password no longer opens it, and the e-mailed link is dead too.
        const right = await post('/v1/signup', form(waiting), '10.28.6.1');
        expect(right.statusCode).toBe(409);
        expect(right.json().code).toBe('SIGNUP_LOCKED');
        expect(cookieOf(right)).toBeFalsy();
      });
      expect((await post('/v1/signup/verify', { token, password: PW }, '10.28.7.1')).json().code).toBe('SIGNUP_TOKEN_INVALID');
      const [row] = await requestsFor(waiting);
      expect(row).toMatchObject({ status: 'pending_verification', verify_failed_attempts: 5 });
      expect(await auditCount('signup.verify_failed', row!.id)).toBe(5);

      // The right password on a request that is not locked resumes it (keeping what was first submitted).
      const other = `resume@noverify-${run}.test`;
      await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'on' }, async () => expect((await post('/v1/signup', form(other, { clinicName: 'Klinik Pertama' }), '10.28.8.1')).statusCode).toBe(202));
      await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'off' }, async () => {
        expect((await post('/v1/signup', form(other, { password: 'Wrong-guess-number-1-xyz' }), '10.28.9.1')).json().code).toBe('SIGNUP_PENDING');
        const ok = await post('/v1/signup', form(other, { clinicName: 'Klinik Kedua' }), '10.28.10.1');
        expect(ok.statusCode, ok.body).toBe(201);
        expect(ok.json().organizationSlug).toMatch(/^klinik-pertama/);
      });
    });

    it('SIGNUP_EMAIL_VERIFICATION=off: two identical submits at once make one clinic and never answer "link sent"', async () => {
      await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'off' }, async () => {
        for (let k = 0; k < 4; k++) {
          const email = `twice${k}@noverify-${run}.test`;
          const [a, b] = await Promise.all([post('/v1/signup', form(email, { clinicName: `Klinik Ganda ${k}` }), `10.29.${k}.1`), post('/v1/signup', form(email, { clinicName: `Klinik Ganda ${k}` }), `10.29.${k}.2`)]);
          const answers = [a, b].map((x) => `${x.statusCode}:${x.json().status ?? x.json().code}`).sort();
          expect(answers[0]).toBe('201:provisioned');
          expect(['200:provisioned', '409:SIGNUP_ALREADY_PROVISIONED']).toContain(answers[1]);
          expect((await requestsFor(email)).map((x) => x.status)).toEqual(['provisioned']);
        }
      });
    });

    it('SIGNUP_EMAIL_VERIFICATION=off: abuse checks still hold; a rejected address is held again; nothing is mailed as if confirmed', async () => {
      await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'off' }, async () => {
        const review = `review@noverify-${run}.test`;
        await withEnv({ SIGNUP_REVIEW_ALL: 'on' }, async () => {
          const r2 = await post('/v1/signup', form(review), '10.30.0.1');
          expect(r2.statusCode).toBe(202);
          expect(r2.json()).toEqual({ status: 'held' });
          expect(cookieOf(r2)).toBeFalsy();
        });
        // "Thank you for confirming your e-mail" is not sent to an address nobody confirmed.
        expect((await h.deliverMail()).filter((m) => m.to === review)).toEqual([]);

        // A reviewer rejects it: the same address is never provisioned directly afterwards.
        const first = await held(review);
        expect((await h.asStaff(h.staffReviewer, { method: 'POST', url: `/v1/platform/signups/${first!.id}/reject`, payload: { note: 'test' } })).statusCode).toBe(200);
        const again = await post('/v1/signup', form(review), '10.30.1.1');
        expect(again.statusCode, again.body).toBe(202);
        expect(again.json()).toEqual({ status: 'held' });
        expect((await held(review))!.riskFlags).toEqual(['previously_rejected']);

        // /resend has no link to send: same answer, nothing mailed.
        const waiting = `resend@noverify-${run}.test`;
        await withEnv({ SIGNUP_EMAIL_VERIFICATION: 'on' }, async () => expect((await post('/v1/signup', form(waiting), '10.30.2.1')).statusCode).toBe(202));
        const before = (await h.deliverMail()).filter((m) => m.to === waiting).length;
        const resend = await post('/v1/signup/resend', { email: waiting }, '10.30.3.1');
        expect(resend.statusCode).toBe(202);
        expect(resend.json().status).toBe('verification_sent');
        expect((await h.deliverMail()).filter((m) => m.to === waiting).length).toBe(before);
      });
    });

    it('sign-up is limited per e-mail address as well as per network', async () => {
      const email = `limit@rl-email-${run}.test`;
      for (let i = 1; i <= 10; i++) expect((await post('/v1/signup', form(email), `10.31.${i}.1`)).statusCode).toBe(202);
      const blocked = await post('/v1/signup', form(email), '10.31.11.1');
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json().code).toBe('RATE_LIMITED');
    });

    it('sign-up rate and provisioning timing are exposed for alerting (hpm AC-6, hpk AC-7)', async () => {
      const m = (await h.asPlatform({ method: 'GET', url: '/v1/platform/signups/metrics' })).json();
      expect(m.signups.requested1h).toBeGreaterThan(5);
      expect(m.signups.heldNow).toBeGreaterThanOrEqual(2);
      expect(m.signups.refused24h).toBeGreaterThanOrEqual(2);
      expect(m.provisioning.runs24h).toBeGreaterThan(3);
      expect(m.provisioning.p50Ms).toBeGreaterThan(0);
      expect(m.provisioning.p95Ms).toBeGreaterThanOrEqual(m.provisioning.p50Ms);
    });

    it('platform review endpoints refuse tenants and anonymous callers', async () => {
      for (const res of [
        await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/platform/signups' }),
        await h.app.inject({ method: 'GET', url: '/v1/platform/signups/metrics' }),
        await h.app.inject({ method: 'POST', url: '/v1/platform/disposable-domains', payload: { domains: ['evil.test'] } }),
      ]) expect(res.statusCode).toBe(401);
    });
  });
});
