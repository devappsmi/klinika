import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpNow } from '../../src/auth/totp.js';
import { cookieOf, getHarness, type Harness } from '../support/app.js';
import { migratorClient } from '../support/db.js';

/**
 * WS-2 acceptance criteria (tickets hny, hnz, hp0, hp1, hp2) exercised end to end.
 */
describe('identity & access (WS-2)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(async () => h.close());

  const login = (slug: string, email: string, password: string) => h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { organizationSlug: slug, email, password } });

  // ---- hny: accounts, passwords, lockout -------------------------------------

  describe('login (hny)', () => {
    it('unknown organization, unknown user and wrong password produce the identical response', async () => {
      const a = await login('no-such-clinic', 'nobody@example.test', 'whatever-password-1');
      const b = await login(h.tenantA.slug, 'nobody@example.test', 'whatever-password-1');
      const c = await login(h.tenantA.slug, h.tenantA.staff.email, 'wrong-password-xyz');
      for (const r of [a, b, c]) {
        expect(r.statusCode).toBe(401);
        expect(r.json()).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid organization, e-mail or password' });
      }
    });

    it('a user of tenant A cannot sign in through tenant B (identity bound to one organization)', async () => {
      const r = await login(h.tenantB.slug, h.tenantA.staff.email, h.tenantA.staff.password);
      expect(r.statusCode).toBe(401);
    });

    it('locks the account after the configured number of failures and refuses even the right password', async () => {
      // Dedicated user so the lockout does not disturb other tests.
      const created = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email: `lock-${h.tenantA.marker.toLowerCase()}@example.test`, displayName: 'Lock Me', roleIds: [h.tenantA.roleIds.cashier] } });
      expect(created.statusCode).toBe(201);
      const { user, temporaryPassword } = created.json() as { user: { id: string }; temporaryPassword: string };
      for (let i = 0; i < 5; i++) {
        const r = await login(h.tenantA.slug, `lock-${h.tenantA.marker.toLowerCase()}@example.test`, 'definitely-wrong');
        expect(r.statusCode).toBe(401);
      }
      const r = await login(h.tenantA.slug, `lock-${h.tenantA.marker.toLowerCase()}@example.test`, temporaryPassword);
      expect(r.statusCode).toBe(401); // right password, but locked
      const view = await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/users/${user.id}` });
      expect((view.json() as { lockedUntil: string | null }).lockedUntil).not.toBeNull();
      const audit = await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/audit-events?action=auth.account.locked&limit=10` });
      expect((audit.json() as { resourceId: string }[]).some((e) => e.resourceId === user.id)).toBe(true);
      // Admin unlock works.
      expect((await h.as(h.tenantA.admin, { method: 'POST', url: `/v1/users/${user.id}/unlock` })).statusCode).toBe(204);
      const ok = await login(h.tenantA.slug, `lock-${h.tenantA.marker.toLowerCase()}@example.test`, temporaryPassword);
      expect(ok.statusCode).toBe(200);
    });

    it('a new account is forced to change its temporary password before anything else', async () => {
      const created = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email: `fresh-${h.tenantA.marker.toLowerCase()}@example.test`, displayName: 'Fresh', roleIds: [h.tenantA.roleIds.cashier] } });
      const { temporaryPassword } = created.json() as { temporaryPassword: string };
      const r = await login(h.tenantA.slug, `fresh-${h.tenantA.marker.toLowerCase()}@example.test`, temporaryPassword);
      expect(r.json()).toMatchObject({ mustChangePassword: true });
      const cookie = cookieOf(r)!;
      const blocked = await h.as({ ...h.tenantA.staff, cookie }, { method: 'GET', url: '/v1/sites' });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json()).toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' });
      const weak = await h.as({ ...h.tenantA.staff, cookie }, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: temporaryPassword, newPassword: 'short' } });
      expect(weak.statusCode).toBe(400);
      expect(weak.json()).toMatchObject({ code: 'PASSWORD_POLICY', problems: ['too_short'] });
      const changed = await h.as({ ...h.tenantA.staff, cookie }, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: temporaryPassword, newPassword: 'A-perfectly-fine-passphrase-9' } });
      expect(changed.statusCode).toBe(204);
      expect((await h.as({ ...h.tenantA.staff, cookie }, { method: 'GET', url: '/v1/sites' })).statusCode).toBe(200);
    });

    it('forgot/reset: response never reveals existence; token works once; sessions are revoked', async () => {
      const known = await h.app.inject({ method: 'POST', url: '/v1/auth/password/forgot', payload: { organizationSlug: h.tenantA.slug, email: h.tenantA.staff.email } });
      const unknown = await h.app.inject({ method: 'POST', url: '/v1/auth/password/forgot', payload: { organizationSlug: h.tenantA.slug, email: 'ghost@example.test' } });
      expect(known.statusCode).toBe(202);
      expect(unknown.body).toBe(known.body);

      // Pull the link from the outbox the way the worker would.
      const mig = migratorClient();
      await mig.connect();
      // Migrator cannot read tenant rows (FORCE RLS) — use the app role with tenant context instead.
      await mig.end();
      const { appClient } = await import('../support/db.js');
      const app = appClient();
      await app.connect();
      await app.query('BEGIN');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
      const mail = await app.query<{ data: { link: string } }>(`SELECT data FROM email_outbox WHERE to_email = $1 AND template = 'password_reset' ORDER BY created_at DESC LIMIT 1`, [h.tenantA.staff.email]);
      await app.query('COMMIT');
      await app.end();
      const token = new URL(mail.rows[0]!.data.link).searchParams.get('token')!;

      const newPw = `Reset-${h.tenantA.marker}-passphrase!`;
      const r1 = await h.app.inject({ method: 'POST', url: '/v1/auth/password/reset', payload: { token, newPassword: newPw } });
      expect(r1.statusCode).toBe(204);
      const r2 = await h.app.inject({ method: 'POST', url: '/v1/auth/password/reset', payload: { token, newPassword: newPw } });
      expect(r2.statusCode).toBe(400); // single use
      // Old staff session is gone, new password works.
      expect((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(401);
      h.tenantA.staff.password = newPw;
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
      expect((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(200);
    });
  });

  // ---- hnz: MFA, sessions -----------------------------------------------------

  describe('MFA and sessions (hnz)', () => {
    it('Clinic Admin cannot disable MFA (mandatory by role)', async () => {
      const r = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/auth/mfa/disable', payload: { password: h.tenantA.admin.password, code: totpNow(h.tenantA.admin.totpSecret!) } });
      expect(r.statusCode).toBe(403);
      expect(r.json()).toMatchObject({ code: 'MFA_REQUIRED_BY_ROLE' });
    });

    it('login with MFA: wrong code refused and audited; recovery code works exactly once', async () => {
      const codes = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/auth/mfa/recovery-codes', payload: { code: totpNow(h.tenantA.admin.totpSecret!) } });
      expect(codes.statusCode).toBe(200);
      const [recovery] = (codes.json() as { recoveryCodes: string[] }).recoveryCodes;

      const step1 = await login(h.tenantA.slug, h.tenantA.admin.email, h.tenantA.admin.password);
      expect(step1.json()).toMatchObject({ mfaRequired: true });
      const { mfaToken } = step1.json() as { mfaToken: string };
      const bad = await h.app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfaToken, code: '000000' } });
      expect(bad.statusCode).toBe(401);
      // Challenge token is single-use: restart from login.
      const step2 = await login(h.tenantA.slug, h.tenantA.admin.email, h.tenantA.admin.password);
      const ok = await h.app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfaToken: (step2.json() as { mfaToken: string }).mfaToken, recoveryCode: recovery } });
      expect(ok.statusCode).toBe(200);
      const step3 = await login(h.tenantA.slug, h.tenantA.admin.email, h.tenantA.admin.password);
      const reuse = await h.app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfaToken: (step3.json() as { mfaToken: string }).mfaToken, recoveryCode: recovery } });
      expect(reuse.statusCode).toBe(401);

      const audit = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?category=auth&limit=100' });
      const actions = (audit.json() as { action: string }[]).map((e) => e.action);
      expect(actions).toContain('auth.mfa.failed');
      expect(actions).toContain('auth.mfa.recovery_used');
      expect(actions).toContain('auth.mfa.enabled');
    });

    it('admin revokes another user’s sessions; the user is signed out immediately', async () => {
      const r = await h.as(h.tenantA.admin, { method: 'DELETE', url: `/v1/users/${h.tenantA.staff.userId}/sessions` });
      expect(r.statusCode).toBe(200);
      expect((r.json() as { revoked: number }).revoked).toBeGreaterThanOrEqual(1);
      expect((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(401);
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
    });

    it('session limits come from the most restrictive role', async () => {
      const me = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/sessions' });
      const sessions = me.json() as { createdAt: string; absoluteExpiresAt: string }[];
      const s = sessions[sessions.length - 1]!;
      const hours = (new Date(s.absoluteExpiresAt).getTime() - new Date(s.createdAt).getTime()) / 3_600_000;
      expect(Math.round(hours)).toBe(10); // clinic_admin template: 10 h
    });

    it('admin MFA reset forces re-enrolment and ends sessions', async () => {
      // Staff enrols MFA, then admin resets it.
      const enroll = await h.as(h.tenantA.staff, { method: 'POST', url: '/v1/auth/mfa/enroll' });
      const secret = (enroll.json() as { secret: string }).secret;
      expect((await h.as(h.tenantA.staff, { method: 'POST', url: '/v1/auth/mfa/enroll/confirm', payload: { code: totpNow(secret) } })).statusCode).toBe(200);
      h.tenantA.staff.totpSecret = secret;
      expect((await h.as(h.tenantA.admin, { method: 'POST', url: `/v1/users/${h.tenantA.staff.userId}/mfa/reset` })).statusCode).toBe(204);
      expect((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(401);
      delete h.tenantA.staff.totpSecret;
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff); // no MFA challenge any more
      expect((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' })).json()).toMatchObject({ mfaEnrollmentRequired: false });
    });
  });

  // ---- hp0: RBAC anti-escalation ----------------------------------------------

  describe('RBAC (hp0)', () => {
    it('a user cannot change their own roles or status', async () => {
      const r = await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.admin.userId}`, payload: { roleIds: [] } });
      expect(r.statusCode).toBe(403);
      expect(r.json()).toMatchObject({ code: 'SELF_MODIFICATION' });
    });

    it('a grantor cannot hand out permissions they do not hold (escalation blocked + audited)', async () => {
      // Give staff users.manage via a custom role (admin holds it, so allowed) …
      const mk = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/roles', payload: { key: 'hr_lite', name: 'HR lite', permissions: ['users.manage', 'users.read', 'roles.read', 'organization.read'] } });
      expect(mk.statusCode).toBe(201);
      const hrRole = (mk.json() as { id: string }).id;
      const upd = await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { roleIds: [h.tenantA.roleIds.registration, hrRole] } });
      expect(upd.statusCode).toBe(200);
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff); // roles changed → sessions revoked
      // … then staff tries to create a user with clinic_admin (holds permissions staff lacks).
      const esc = await h.as(h.tenantA.staff, { method: 'POST', url: '/v1/users', payload: { email: `esc-${h.tenantA.marker.toLowerCase()}@example.test`, displayName: 'Esc', roleIds: [h.tenantA.roleIds.clinic_admin] } });
      expect(esc.statusCode).toBe(403);
      expect(esc.json()).toMatchObject({ code: 'ESCALATION_BLOCKED' });
      const audit = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?action=authz.escalation_blocked&limit=10' });
      expect((audit.json() as unknown[]).length).toBeGreaterThan(0);
    });

    it('clinic_admin template cannot lose users.manage or MFA requirement; system roles cannot be deleted', async () => {
      const r1 = await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/roles/${h.tenantA.roleIds.clinic_admin}`, payload: { permissions: ['organization.read'] } });
      expect(r1.statusCode).toBe(400);
      const r2 = await h.as(h.tenantA.admin, { method: 'DELETE', url: `/v1/roles/${h.tenantA.roleIds.doctor}` });
      expect(r2.statusCode).toBe(403);
    });

    it('a user promoted to Clinic Admin is gated until MFA enrolment', async () => {
      expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { roleIds: [h.tenantA.roleIds.clinic_admin] } })).statusCode).toBe(200);
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
      const gated = await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/users' });
      expect(gated.statusCode).toBe(403);
      expect(gated.json()).toMatchObject({ code: 'MFA_ENROLLMENT_REQUIRED' });
      // Setup routes stay reachable while gated.
      expect((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(200);
      // Restore.
      expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { roleIds: [h.tenantA.roleIds.registration] } })).statusCode).toBe(200);
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
    });

    it('LAST_ADMIN: the only active Clinic Administrator cannot be demoted', async () => {
      // An HR-style role with users.manage but not clinic_admin (admin holds users.manage, so granting it is allowed).
      const mk = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/roles', payload: { key: 'hr_manager', name: 'HR manager', permissions: ['users.manage', 'users.read', 'roles.read', 'organization.read', 'sites.read'] } });
      expect(mk.statusCode).toBe(201);
      const hr = (mk.json() as { id: string }).id;
      expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { roleIds: [h.tenantA.roleIds.registration, hr] } })).statusCode).toBe(200);
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
      // HR tries to strip the only admin (to a role HR may grant) → refused.
      const r = await h.as(h.tenantA.staff, { method: 'PATCH', url: `/v1/users/${h.tenantA.admin.userId}`, payload: { roleIds: [h.tenantA.roleIds.registration] } });
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ code: 'LAST_ADMIN' });
      // HR cannot grant clinic_admin either (it carries roles.manage etc. that HR lacks).
      const esc = await h.as(h.tenantA.staff, { method: 'PATCH', url: `/v1/users/${h.tenantA.admin.userId}`, payload: { roleIds: [h.tenantA.roleIds.clinic_admin, hr] } });
      expect(esc.statusCode).toBe(403);
      // Restore.
      expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { roleIds: [h.tenantA.roleIds.registration] } })).statusCode).toBe(200);
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
    });
  });

  // ---- hp1: break-glass ---------------------------------------------------------

  describe('break-glass (hp1)', () => {
    it('doctor starts emergency access: reason mandatory, time-boxed, admins notified, own audit category', async () => {
      const mk = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email: `doc-${h.tenantA.marker.toLowerCase()}@example.test`, displayName: 'Dr Harness', roleIds: [h.tenantA.roleIds.doctor] } });
      const { temporaryPassword } = mk.json() as { temporaryPassword: string };
      const doc = { userId: (mk.json() as { user: { id: string } }).user.id, email: `doc-${h.tenantA.marker.toLowerCase()}@example.test`, password: temporaryPassword, roleKey: 'doctor', cookie: '' };
      doc.cookie = await h.login(h.tenantA, doc);
      await h.as(doc, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: temporaryPassword, newPassword: 'Doctor-passphrase-strong-1' } });

      const noReason = await h.as(doc, { method: 'POST', url: '/v1/break-glass', payload: { reason: 'short' } });
      expect(noReason.statusCode).toBe(400);

      const started = await h.as(doc, { method: 'POST', url: '/v1/break-glass', payload: { reason: 'Unconscious patient in ER, attending unreachable', minutes: 30 } });
      expect(started.statusCode).toBe(201);
      const bg = started.json() as { id: string; expiresAt: string; startedAt: string };
      expect((new Date(bg.expiresAt).getTime() - new Date(bg.startedAt).getTime()) / 60_000).toBeCloseTo(30, 0);

      // A second activation is refused while one is active.
      expect((await h.as(doc, { method: 'POST', url: '/v1/break-glass', payload: { reason: 'Another emergency reason here' } })).statusCode).toBe(409);

      // Principal carries the active session; reads during it are stamped with break_glass_id.
      expect((await h.as(doc, { method: 'GET', url: '/v1/auth/me' })).json()).toMatchObject({ breakGlassActive: true });
      await h.as(doc, { method: 'GET', url: '/v1/break-glass/mine' });

      // Clinic Admin got an in-app notification.
      const notes = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/notifications?unreadOnly=true' });
      expect((notes.json() as { type: string; data: { breakGlassId: string } }[]).some((n) => n.type === 'break_glass.started' && n.data.breakGlassId === bg.id)).toBe(true);

      // Reviewer sees it as its own category with the number of events performed during it.
      const review = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/break-glass?activeOnly=true' });
      const row = (review.json() as { id: string; eventsDuring: number }[]).find((x) => x.id === bg.id);
      expect(row).toBeDefined();
      const audit = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?category=break_glass&limit=20' });
      expect((audit.json() as { action: string; resourceId: string }[]).some((e) => e.action === 'break_glass.started' && e.resourceId === bg.id)).toBe(true);

      // Reviewer ends it; doctor's next /me shows inactive.
      expect((await h.as(h.tenantA.admin, { method: 'DELETE', url: `/v1/break-glass/${bg.id}` })).statusCode).toBe(200);
      expect((await h.as(doc, { method: 'GET', url: '/v1/auth/me' })).json()).toMatchObject({ breakGlassActive: false });
    });
  });

  // ---- hp2: rate limiting -------------------------------------------------------

  describe('rate limiting (hp2)', () => {
    it('per-account limit on login returns 429 with Retry-After and an identical body for unknown accounts', async () => {
      const email = `rl-${h.tenantA.marker.toLowerCase()}@example.test`; // does not exist
      let last;
      for (let i = 0; i < 12; i++) last = await login(h.tenantA.slug, email, 'nope-nope-nope');
      expect(last!.statusCode).toBe(429);
      expect(last!.headers['retry-after']).toBeDefined();
      expect(last!.json()).toEqual({ code: 'RATE_LIMITED', message: 'Too many attempts. Try again later.' });
    });

    it('per-account limit on password/forgot', async () => {
      let last;
      for (let i = 0; i < 4; i++) last = await h.app.inject({ method: 'POST', url: '/v1/auth/password/forgot', payload: { organizationSlug: h.tenantA.slug, email: `rlf-${h.tenantA.marker.toLowerCase()}@example.test` } });
      expect(last!.statusCode).toBe(429);
    });
  });
});
