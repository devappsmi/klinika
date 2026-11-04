import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpNow } from '../../src/auth/totp.js';
import { appClient, countScoped } from '../support/db.js';
import { COOKIE, PLATFORM_COOKIE, cookieOf, getHarness, type Harness, type StaffUser } from '../support/app.js';
import { ENDPOINTS } from '../tenant-isolation/registry.js';

/**
 * Platform staff accounts (System Admin with mandatory TOTP — BRD §11; ticket hpm AC-5).
 * Human platform decisions are attributable to a person; the shared key is automation only.
 */
const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e5).toString(36)}`;
const concrete = (url: string) => url.replace(':id', crypto.randomUUID()).replace(':domain', 'example.test');

describe('platform staff (WS-5 follow-up)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(() => h.close());

  const post = (url: string, payload: unknown, cookie?: string) =>
    h.app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, headers: { 'x-requested-with': 'UCMS' }, cookies: cookie ? { [PLATFORM_COOKIE]: cookie } : {} });

  // ---------------------------------------------------------------------------
  describe('every platform route declares its caller and enforces it', () => {
    const platformRoutes = ENDPOINTS.filter((e) => e.scope === 'platform');

    it.each(platformRoutes.map((e) => [`${e.method} ${e.url}`, e] as const))('%s: anonymous and clinic sessions are 401', async (_n, e) => {
      const anon = await h.app.inject({ method: e.method, url: concrete(e.url), headers: { 'x-requested-with': 'UCMS' }, payload: {} });
      expect(anon.statusCode).toBe(401);
      expect(anon.json().code).toBe('PLATFORM_AUTH_REQUIRED');
      const clinic = await h.as(h.tenantA.admin, { method: e.method, url: concrete(e.url), payload: {} });
      expect(clinic.statusCode).toBe(401);
    });

    it.each(platformRoutes.filter((e) => e.platform?.staffOnly).map((e) => [`${e.method} ${e.url}`, e] as const))('%s: the shared key is refused (PLATFORM_STAFF_REQUIRED)', async (_n, e) => {
      const r = await h.asPlatform({ method: e.method, url: concrete(e.url), payload: {} });
      expect(r.statusCode).toBe(403);
      expect(r.json().code).toBe('PLATFORM_STAFF_REQUIRED');
    });

    it.each(platformRoutes.filter((e) => e.platform?.role === 'admin').map((e) => [`${e.method} ${e.url}`, e] as const))('%s: a reviewer is refused (admin only)', async (_n, e) => {
      const r = await h.asStaff(h.staffReviewer, { method: e.method, url: concrete(e.url), payload: {} });
      expect(r.statusCode).toBe(403);
      expect(r.json().code).toBe('FORBIDDEN');
    });

    it('denials are written to the platform audit trail with the person', async () => {
      const db = appClient();
      await db.connect();
      try {
        expect(await countScoped(db, 'platform_audit_event', { platform: true, where: `action = 'platform.denied' AND actor_platform_user_id = $1`, params: [h.staffReviewer.id] })).toBeGreaterThan(0);
        expect(await countScoped(db, 'platform_audit_event', { platform: true, where: `action = 'platform.denied' AND actor_label = 'platform-api'` })).toBeGreaterThan(0);
      } finally {
        await db.end();
      }
    });
  });

  // ---------------------------------------------------------------------------
  describe('account lifecycle', () => {
    it('the key bootstraps only the FIRST admin; afterwards it cannot mint staff', async () => {
      const r = await h.asPlatform({ method: 'POST', url: '/v1/platform/staff', payload: { email: `intruder-${run}@platform.test`, displayName: 'X', role: 'admin' } });
      expect(r.statusCode).toBe(409);
      expect(r.json().code).toBe('PLATFORM_BOOTSTRAP_DONE');
    });

    it('new account: temporary password → forced change → MFA enrolment → only then any work', async () => {
      const email = `new-${run}@platform.test`;
      const created = await h.asStaff(h.staffAdmin, { method: 'POST', url: '/v1/platform/staff', payload: { email, displayName: 'New Reviewer', role: 'reviewer' } });
      expect(created.statusCode).toBe(201);
      const temp = created.json().temporaryPassword as string;

      const login = await post('/v1/platform/auth/login', { email, password: temp });
      expect(login.json()).toMatchObject({ mfaRequired: false, mustChangePassword: true, mfaEnrollmentRequired: true });
      const cookie = cookieOf(login, PLATFORM_COOKIE)!;
      const staff: StaffUser = { id: created.json().user.id, email, password: temp, totpSecret: '', role: 'reviewer', cookie };

      expect((await h.asStaff(staff, { method: 'GET', url: '/v1/platform/signups' })).json().code).toBe('PASSWORD_CHANGE_REQUIRED');
      expect((await h.asStaff(staff, { method: 'POST', url: '/v1/platform/auth/mfa/enroll' })).json().code).toBe('PASSWORD_CHANGE_REQUIRED');
      // Staff policy is stricter than clinics': 14 characters.
      const short = await h.asStaff(staff, { method: 'POST', url: '/v1/platform/auth/password/change', payload: { currentPassword: temp, newPassword: 'Only-13-chars' } });
      expect(short.json()).toMatchObject({ code: 'PASSWORD_POLICY', problems: ['too_short'] });
      expect((await h.asStaff(staff, { method: 'POST', url: '/v1/platform/auth/password/change', payload: { currentPassword: temp, newPassword: 'A-long-enough-staff-passphrase' } })).statusCode).toBe(204);
      staff.password = 'A-long-enough-staff-passphrase';

      expect((await h.asStaff(staff, { method: 'GET', url: '/v1/platform/signups' })).json().code).toBe('MFA_ENROLLMENT_REQUIRED');
      const enroll = await h.asStaff(staff, { method: 'POST', url: '/v1/platform/auth/mfa/enroll' });
      staff.totpSecret = enroll.json().secret;
      expect(enroll.json().otpauthUri).toContain('UCMS%20Platform');
      expect((await h.asStaff(staff, { method: 'POST', url: '/v1/platform/auth/mfa/enroll/confirm', payload: { code: '000000' } })).json().code).toBe('MFA_CODE_INVALID');
      expect((await h.asStaff(staff, { method: 'POST', url: '/v1/platform/auth/mfa/enroll/confirm', payload: { code: totpNow(staff.totpSecret) } })).statusCode).toBe(204);
      expect((await h.asStaff(staff, { method: 'GET', url: '/v1/platform/signups' })).statusCode).toBe(200);

      // Every later sign-in needs the authenticator; a wrong code burns the challenge.
      expect((await h.asStaff(staff, { method: 'POST', url: '/v1/platform/auth/logout' })).statusCode).toBe(204);
      expect((await h.asStaff(staff, { method: 'GET', url: '/v1/platform/auth/me' })).statusCode).toBe(401);
      const again = await post('/v1/platform/auth/login', { email, password: staff.password });
      expect(again.json().mfaRequired).toBe(true);
      expect(cookieOf(again, PLATFORM_COOKIE)).toBeUndefined();
      const token = again.json().mfaToken as string;
      expect((await post('/v1/platform/auth/mfa/verify', { mfaToken: token, code: '123456' })).json().code).toBe('MFA_CODE_INVALID');
      expect((await post('/v1/platform/auth/mfa/verify', { mfaToken: token, code: totpNow(staff.totpSecret) })).json().code).toBe('MFA_TOKEN_INVALID');
      staff.cookie = await h.staffLogin(staff);
      expect((await h.asStaff(staff, { method: 'GET', url: '/v1/platform/auth/me' })).json()).toMatchObject({ email, role: 'reviewer', mfaVerified: true, mustChangePassword: false, mfaEnrollmentRequired: false });
    });

    it('identical generic error for unknown e-mail and wrong password; lockout after 5 failures', async () => {
      const unknown = await post('/v1/platform/auth/login', { email: `ghost-${run}@platform.test`, password: 'whatever-it-is' });
      const victim = await h.createStaff(h.staffAdmin, { email: `lock-${run}@platform.test`, role: 'reviewer' });
      const wrong = await post('/v1/platform/auth/login', { email: victim.email, password: 'definitely-wrong' });
      expect([unknown.statusCode, wrong.statusCode]).toEqual([401, 401]);
      expect(unknown.json()).toEqual(wrong.json());
      for (let i = 0; i < 4; i++) await post('/v1/platform/auth/login', { email: victim.email, password: 'definitely-wrong' });
      expect((await post('/v1/platform/auth/login', { email: victim.email, password: victim.password })).statusCode).toBe(401);
    });

    it('admin resets a lost authenticator: sessions end, next sign-in is setup-only', async () => {
      const s = await h.createStaff(h.staffAdmin, { email: `reset-${run}@platform.test`, role: 'reviewer' });
      expect((await h.asStaff(h.staffAdmin, { method: 'POST', url: `/v1/platform/staff/${s.id}/mfa/reset` })).statusCode).toBe(204);
      expect((await h.asStaff(s, { method: 'GET', url: '/v1/platform/auth/me' })).statusCode).toBe(401);
      const login = await post('/v1/platform/auth/login', { email: s.email, password: s.password });
      expect(login.json()).toMatchObject({ mfaRequired: false, mfaEnrollmentRequired: true });
    });

    it('disabling a staff member ends their sessions immediately', async () => {
      const s = await h.createStaff(h.staffAdmin, { email: `off-${run}@platform.test`, role: 'reviewer' });
      expect((await h.asStaff(h.staffAdmin, { method: 'PATCH', url: `/v1/platform/staff/${s.id}`, payload: { status: 'disabled' } })).json().status).toBe('disabled');
      expect((await h.asStaff(s, { method: 'GET', url: '/v1/platform/signups' })).statusCode).toBe(401);
      expect((await post('/v1/platform/auth/login', { email: s.email, password: s.password })).statusCode).toBe(401);
    });

    it('nobody changes their own role/status or resets their own MFA', async () => {
      expect((await h.asStaff(h.staffAdmin, { method: 'PATCH', url: `/v1/platform/staff/${h.staffAdmin.id}`, payload: { role: 'reviewer' } })).json().code).toBe('PLATFORM_SELF_MODIFICATION');
      expect((await h.asStaff(h.staffAdmin, { method: 'POST', url: `/v1/platform/staff/${h.staffAdmin.id}/mfa/reset` })).json().code).toBe('PLATFORM_SELF_MODIFICATION');
    });

    it('two admins disabling each other at the same moment cannot leave zero admins (PLATFORM_LAST_ADMIN)', async () => {
      const b = await h.createStaff(h.staffAdmin, { email: `admin2-${run}@platform.test`, role: 'admin' });
      const [ab, ba] = await Promise.all([
        h.asStaff(h.staffAdmin, { method: 'PATCH', url: `/v1/platform/staff/${b.id}`, payload: { status: 'disabled' } }),
        h.asStaff(b, { method: 'PATCH', url: `/v1/platform/staff/${h.staffAdmin.id}`, payload: { status: 'disabled' } }),
      ]);
      const codes = [ab.statusCode, ba.statusCode].sort();
      expect(codes).toEqual([200, 409]);
      expect([ab, ba].find((r) => r.statusCode === 409)!.json().code).toBe('PLATFORM_LAST_ADMIN');
      // Restore the run's bootstrap admin if it was the one disabled (later spec files sign it in).
      if (ba.statusCode === 200) {
        expect((await h.asStaff(b, { method: 'PATCH', url: `/v1/platform/staff/${h.staffAdmin.id}`, payload: { status: 'active' } })).statusCode).toBe(200);
        h.staffAdmin.cookie = await h.staffLogin(h.staffAdmin);
      }
    });
  });

  // ---------------------------------------------------------------------------
  describe('separation from clinic sessions', () => {
    it('a clinic session token is not a platform session and vice versa', async () => {
      const asPlatformCookie = await h.app.inject({ method: 'GET', url: '/v1/platform/signups', cookies: { [PLATFORM_COOKIE]: h.tenantA.admin.cookie } });
      expect(asPlatformCookie.statusCode).toBe(401);
      const asClinicCookie = await h.app.inject({ method: 'GET', url: '/v1/organization', cookies: { [COOKIE]: h.staffAdmin.cookie } });
      expect(asClinicCookie.statusCode).toBe(401);
    });

    it('cookie-authenticated platform mutations need the CSRF header', async () => {
      const r = await h.app.inject({ method: 'POST', url: '/v1/platform/signups/maintenance', cookies: { [PLATFORM_COOKIE]: h.staffAdmin.cookie } });
      expect(r.statusCode).toBe(403);
      expect(r.json().code).toBe('CSRF_HEADER_MISSING');
    });

    it('staff tables are platform-scoped: invisible to any tenant transaction', async () => {
      const db = appClient();
      await db.connect();
      try {
        for (const t of ['platform_user', 'platform_session', 'platform_auth_token']) {
          expect(await countScoped(db, t), t).toBe(0);
          expect(await countScoped(db, t, { tenantId: h.tenantA.id }), t).toBe(0);
          expect(await countScoped(db, t, { platform: true }), t).toBeGreaterThan(0);
        }
        // Stored secrets are hashes / ciphertext only.
        expect(await countScoped(db, 'platform_user', { platform: true, where: `mfa_secret_enc IS NOT NULL AND mfa_secret_enc NOT LIKE 'v1:%'` })).toBe(0);
      } finally {
        await db.end();
      }
    });

    it('staff actions are attributed to the person (actor_platform_user_id)', async () => {
      const db = appClient();
      await db.connect();
      try {
        expect(await countScoped(db, 'platform_audit_event', { platform: true, where: `action = 'platform.staff.created' AND actor_platform_user_id = $1`, params: [h.staffAdmin.id] })).toBeGreaterThan(0);
        expect(await countScoped(db, 'platform_audit_event', { platform: true, where: `action = 'platform.staff.bootstrapped' AND actor_label = 'platform-api'` })).toBe(1);
      } finally {
        await db.end();
      }
    });
  });
});
