import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieOf, getHarness, type Harness } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * An administrator resets another user's password (POST /v1/users/:id/password/reset).
 * What must hold: the user's old password and sessions are dead, the temporary password forces a
 * password change, a lock and an open "forgot password" link do not survive, nobody resets their own
 * password this way, a delegated user manager cannot take over an administrator, and the temporary
 * password appears in exactly one place — the response.
 */
describe('administrator resets a user’s password', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(async () => h.close());

  const stamp = () => h.tenantA.marker.toLowerCase();
  const login = (email: string, password: string) => h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { organizationSlug: h.tenantA.slug, email, password } });
  const reset = (userId: string, by = h.tenantA.admin) => h.as(by, { method: 'POST', url: `/v1/users/${userId}/password/reset` });
  /** Any signed-in call, as the given cookie (the staff user object only supplies the shape). */
  const withCookie = (cookie: string) => ({ ...h.tenantA.staff, cookie });

  let seq = 0;
  /** A working account: created by the admin, the temporary password already replaced by the user's own. */
  async function workingUser(roleIds: string[]) {
    const n = ++seq;
    const email = `u${n}-${stamp()}@pwreset.example.test`;
    const created = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email, displayName: `Pw ${n}`, roleIds } });
    expect(created.statusCode).toBe(201);
    const { user, temporaryPassword } = created.json() as { user: { id: string }; temporaryPassword: string };
    const first = await login(email, temporaryPassword);
    expect(first.statusCode).toBe(200);
    const cookie = cookieOf(first)!;
    const password = `Working-${stamp()}-pass-${n}!`;
    const changed = await h.as(withCookie(cookie), { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: temporaryPassword, newPassword: password } });
    expect(changed.statusCode).toBe(204);
    return { id: user.id, email, password, cookie };
  }

  /** The reset link of the latest "forgot password" mail, read from the outbox the way the worker would. */
  async function resetToken(email: string): Promise<string> {
    const app = appClient();
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
      const mail = await app.query<{ data: { link: string } }>(`SELECT data FROM email_outbox WHERE to_email = $1 AND template = 'password_reset' ORDER BY created_at DESC LIMIT 1`, [email]);
      await app.query('COMMIT');
      return new URL(mail.rows[0]!.data.link).searchParams.get('token')!;
    } finally {
      await app.end();
    }
  }

  it('issues a new temporary password: the old password and sessions die, the user must choose their own', async () => {
    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    expect((await h.as(withCookie(u.cookie), { method: 'GET', url: '/v1/sites' })).statusCode).toBe(200);

    const r = await reset(u.id);
    expect(r.statusCode).toBe(200);
    const body = r.json() as { temporaryPassword: string; user: { id: string; mustChangePassword: boolean } };
    expect(body.temporaryPassword.length).toBeGreaterThanOrEqual(16);
    expect(body.user).toMatchObject({ id: u.id, mustChangePassword: true });

    expect((await h.as(withCookie(u.cookie), { method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(401); // every session ended
    expect((await login(u.email, u.password)).statusCode).toBe(401); // the old password is dead

    const ok = await login(u.email, body.temporaryPassword);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ mustChangePassword: true });
    const cookie = cookieOf(ok)!;
    const blocked = await h.as(withCookie(cookie), { method: 'GET', url: '/v1/sites' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' });
    const changed = await h.as(withCookie(cookie), { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: body.temporaryPassword, newPassword: `Chosen-${stamp()}-passphrase-9!` } });
    expect(changed.statusCode).toBe(204);
    expect((await h.as(withCookie(cookie), { method: 'GET', url: '/v1/sites' })).statusCode).toBe(200);
  });

  it('every reset issues a different password', async () => {
    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    const a = (await reset(u.id)).json() as { temporaryPassword: string };
    const b = (await reset(u.id)).json() as { temporaryPassword: string };
    expect(a.temporaryPassword).not.toBe(b.temporaryPassword);
    expect((await login(u.email, a.temporaryPassword)).statusCode).toBe(401); // the earlier one is replaced, not kept
    expect((await login(u.email, b.temporaryPassword)).statusCode).toBe(200);
  });

  it('is audited and e-mailed, and neither the audit trail nor the e-mail holds the password', async () => {
    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    const { temporaryPassword } = (await reset(u.id)).json() as { temporaryPassword: string };

    const audit = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?action=auth.password.reset_by_admin&limit=50' });
    expect(audit.statusCode).toBe(200);
    const rows = audit.json() as { resourceId: string; actorUserId: string | null; category: string }[];
    const mine = rows.find((e) => e.resourceId === u.id);
    expect(mine).toMatchObject({ actorUserId: h.tenantA.admin.userId, category: 'auth' });
    expect(JSON.stringify(rows)).not.toContain(temporaryPassword);

    const mail = (await h.deliverMail()).find((m) => m.to === u.email && /reset by an administrator/i.test(m.subject));
    expect(mail).toBeDefined();
    expect(mail!.text).not.toContain(temporaryPassword);
    expect(mail!.text).toContain('temporary password');
  });

  it('lifts a lock and kills an open “forgot password” link', async () => {
    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    for (let i = 0; i < 5; i++) expect((await login(u.email, 'definitely-wrong')).statusCode).toBe(401);
    expect((await login(u.email, u.password)).statusCode).toBe(401); // locked, even with the right password
    expect((await h.app.inject({ method: 'POST', url: '/v1/auth/password/forgot', payload: { organizationSlug: h.tenantA.slug, email: u.email } })).statusCode).toBe(202);
    const token = await resetToken(u.email);

    const { temporaryPassword } = (await reset(u.id)).json() as { temporaryPassword: string };
    const view = await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/users/${u.id}` });
    expect((view.json() as { lockedUntil: string | null }).lockedUntil).toBeNull();
    expect((await login(u.email, temporaryPassword)).statusCode).toBe(200);
    // The old link must not let anyone choose a password behind the administrator's back.
    const stale = await h.app.inject({ method: 'POST', url: '/v1/auth/password/reset', payload: { token, newPassword: `Stale-${stamp()}-passphrase-9!` } });
    expect(stale.statusCode).toBe(400);
  });

  it('refuses yourself, a disabled user, an unknown user, another clinic’s user and a malformed id', async () => {
    const self = await reset(h.tenantA.admin.userId);
    expect(self.statusCode).toBe(403);
    expect(self.json()).toMatchObject({ code: 'SELF_MODIFICATION' });

    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${u.id}`, payload: { status: 'disabled' } })).statusCode).toBe(200);
    const disabled = await reset(u.id);
    expect(disabled.statusCode).toBe(409);
    expect(disabled.json()).toMatchObject({ code: 'USER_DISABLED' });

    expect((await reset(randomUUID())).statusCode).toBe(404);
    const foreign = await reset(h.tenantB.staff.userId);
    expect(foreign.statusCode).toBe(404); // invisible through row-level security, never touched
    expect((await reset('not-a-uuid')).statusCode).toBe(400);
  });

  it('needs users.manage', async () => {
    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    const victim = await workingUser([h.tenantA.roleIds.cashier!]);
    expect((await h.as(withCookie(u.cookie), { method: 'POST', url: `/v1/users/${victim.id}/password/reset` })).statusCode).toBe(403);
    expect((await login(victim.email, victim.password)).statusCode).toBe(200); // untouched
    expect((await h.as(null, { method: 'POST', url: `/v1/users/${victim.id}/password/reset` })).statusCode).toBe(401);
  });

  it('a delegated user manager cannot reset an administrator’s password (blocked and audited), but can reset an operational user’s', async () => {
    const mk = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/roles', payload: { key: 'pw_manager', name: 'Password manager', permissions: ['users.manage', 'users.read', 'roles.read', 'organization.read'] } });
    expect(mk.statusCode).toBe(201);
    const managerRole = (mk.json() as { id: string }).id;
    const manager = await workingUser([h.tenantA.roleIds.registration!, managerRole]);
    // The session cached its permissions at the password change: sign in again so the role is in force.
    const relogin = await login(manager.email, manager.password);
    expect(relogin.statusCode).toBe(200);
    const mgr = withCookie(cookieOf(relogin)!);

    const blocked = await h.as(mgr, { method: 'POST', url: `/v1/users/${h.tenantA.admin.userId}/password/reset` });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ code: 'ESCALATION_BLOCKED' });
    expect((blocked.json() as { missing: string[] }).missing).toContain('roles.manage');
    expect((await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(200); // the administrator's session is untouched
    const audit = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?action=authz.escalation_blocked&limit=50' });
    expect((audit.json() as { resourceId: string }[]).some((e) => e.resourceId === h.tenantA.admin.userId)).toBe(true);

    const operational = await workingUser([h.tenantA.roleIds.cashier!]);
    const ok = await h.as(mgr, { method: 'POST', url: `/v1/users/${operational.id}/password/reset` });
    expect(ok.statusCode).toBe(200);
  });
});
