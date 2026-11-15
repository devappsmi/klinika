import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpNow } from '../../src/auth/totp.js';
import { cookieOf, getHarness, type Harness } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * An administrator resets another user's password (POST /v1/users/:id/password/reset).
 * What must hold: the user's old password and sessions are dead, the temporary password forces a
 * password change, a lock and an open "forgot password" link do not survive, nobody resets their own
 * password this way, a delegated user manager cannot take over an administrator (also by scope: a branch
 * manager cannot take over a head-office one), two resets or a reset racing a sign-in never interleave,
 * and the temporary password is never stored: not in the audit rows, not in the e-mail outbox, not in the mail.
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
  async function workingUser(roleIds: string[], assignments?: { roleId: string; siteId: string | null }[]) {
    const n = ++seq;
    const email = `u${n}-${stamp()}@pwreset.example.test`;
    const created = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email, displayName: `Pw ${n}`, ...(assignments ? { assignments } : { roleIds }) } });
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

  /** Rows of the tenant's own tables as the app role sees them, to prove a secret is not stored anywhere. */
  async function tenantRows(sql: string, params: unknown[]): Promise<string[]> {
    const app = appClient();
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
      const r = await app.query<{ t: string }>(sql, params);
      await app.query('COMMIT');
      return r.rows.map((x) => x.t);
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

    // Whom the administrator reset, as which roles: the audit trail must show what was handed over.
    expect((mine as unknown as { metadata: { targetRoles: string[] } }).metadata.targetRoles).toEqual(['cashier']);
    // The password is stored nowhere readable: neither in the outbox row of the notice nor in any audit column.
    const outbox = await tenantRows(`SELECT data::text AS t FROM email_outbox WHERE to_email = $1 AND template = 'password_reset_by_admin'`, [u.email]);
    expect(outbox.length).toBeGreaterThan(0);
    for (const row of outbox) expect(row).not.toContain(temporaryPassword);
    const raw = await tenantRows(`SELECT concat_ws(' ', old_value::text, new_value::text, metadata::text) AS t FROM audit_event WHERE resource_id = $1`, [u.id]);
    expect(raw.length).toBeGreaterThan(0);
    for (const row of raw) expect(row).not.toContain(temporaryPassword);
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
    expect(stale.json()).toMatchObject({ code: 'RESET_TOKEN_INVALID' }); // the link is dead, not merely a weak password

    // Control: the same flow for a user nobody resets, with the same kind of new password, does work.
    const other = await workingUser([h.tenantA.roleIds.cashier!]);
    expect((await h.app.inject({ method: 'POST', url: '/v1/auth/password/forgot', payload: { organizationSlug: h.tenantA.slug, email: other.email } })).statusCode).toBe(202);
    const live = await h.app.inject({ method: 'POST', url: '/v1/auth/password/reset', payload: { token: await resetToken(other.email), newPassword: `Stale-${stamp()}-passphrase-8!` } });
    expect(live.statusCode).toBe(204);
  });

  it('the per-account sign-in counter does not outlive the reset or an unlock (the user is not refused with 429)', async () => {
    const guess = async (u: { email: string }) => {
      for (let i = 0; i < 10; i++) await login(u.email, 'definitely-wrong');
      expect((await login(u.email, 'definitely-wrong')).statusCode).toBe(429); // 10 attempts per 15 minutes are used up
    };
    const a = await workingUser([h.tenantA.roleIds.cashier!]);
    await guess(a);
    const { temporaryPassword } = (await reset(a.id)).json() as { temporaryPassword: string };
    expect((await login(a.email, temporaryPassword)).statusCode).toBe(200);

    const b = await workingUser([h.tenantA.roleIds.cashier!]);
    await guess(b);
    expect((await h.as(h.tenantA.admin, { method: 'POST', url: `/v1/users/${b.id}/unlock` })).statusCode).toBe(204);
    expect((await login(b.email, b.password)).statusCode).toBe(200);
  });

  it('a user still on the invitation password: the reset replaces it; the old password and a pending two-factor challenge die', async () => {
    const invited = `inv-${stamp()}@pwreset.example.test`;
    const created = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email: invited, displayName: 'Invited', roleIds: [h.tenantA.roleIds.cashier!] } });
    const { user, temporaryPassword: invitation } = created.json() as { user: { id: string }; temporaryPassword: string };
    const { temporaryPassword } = (await reset(user.id)).json() as { temporaryPassword: string };
    expect(temporaryPassword).not.toBe(invitation);
    expect((await login(invited, invitation)).statusCode).toBe(401);
    expect((await login(invited, temporaryPassword)).statusCode).toBe(200);

    // Two-factor: a user who passed the password step (challenge issued) before the reset must not finish signing in after it.
    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    const enroll = await h.as(withCookie(u.cookie), { method: 'POST', url: '/v1/auth/mfa/enroll' });
    const secret = (enroll.json() as { secret: string }).secret;
    expect((await h.as(withCookie(u.cookie), { method: 'POST', url: '/v1/auth/mfa/enroll/confirm', payload: { code: totpNow(secret) } })).statusCode).toBe(200);
    const step1 = await login(u.email, u.password);
    expect(step1.json()).toMatchObject({ mfaRequired: true });
    const mfaToken = (step1.json() as { mfaToken: string }).mfaToken;
    const { temporaryPassword: temp2 } = (await reset(u.id)).json() as { temporaryPassword: string };
    const late = await h.app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfaToken, code: totpNow(secret) } });
    expect(late.statusCode).toBe(401); // the challenge issued for the old password is dead
    // Two-factor itself is not reset: the temporary password still needs the authenticator code.
    const again = await login(u.email, temp2);
    expect(again.json()).toMatchObject({ mfaRequired: true });
  });

  it('two resets at once leave exactly one working password; a reset and the user’s own password change do not interleave', async () => {
    const u = await workingUser([h.tenantA.roleIds.cashier!]);
    const [a, b] = await Promise.all([reset(u.id), reset(u.id)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const pa = (a.json() as { temporaryPassword: string }).temporaryPassword;
    const pb = (b.json() as { temporaryPassword: string }).temporaryPassword;
    const results = [(await login(u.email, pa)).statusCode, (await login(u.email, pb)).statusCode].sort();
    expect(results).toEqual([200, 401]); // the later commit won; never both, never neither

    // The user changes their password while an administrator resets it: whichever is second sees the first.
    const v = await workingUser([h.tenantA.roleIds.cashier!]);
    const mine = `Mine-${stamp()}-passphrase-${seq}!`;
    const [chg, rst] = await Promise.all([
      h.as(withCookie(v.cookie), { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: v.password, newPassword: mine } }),
      reset(v.id),
    ]);
    expect(rst.statusCode).toBe(200);
    const temp = (rst.json() as { temporaryPassword: string }).temporaryPassword;
    // Either the change came first (and the reset replaced it) or the reset came first (and the old password no longer verified).
    expect([204, 401]).toContain(chg.statusCode);
    expect((await login(v.email, temp)).statusCode).toBe(200); // the administrator's password is never the one overwritten
    if (chg.statusCode === 204) expect((await login(v.email, mine)).statusCode).toBe(401);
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
    const mgr = withCookie(manager.cookie);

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

  it('the target’s open emergency access ends with the reset', async () => {
    const doc = await workingUser([h.tenantA.roleIds.doctor!]);
    expect((await h.as(withCookie(doc.cookie), { method: 'POST', url: '/v1/break-glass', payload: { reason: 'Unconscious patient, no one to ask', minutes: 10 } })).statusCode).toBe(201);
    expect((await h.as(withCookie(doc.cookie), { method: 'GET', url: '/v1/auth/me' })).json()).toMatchObject({ breakGlassActive: true });
    const { temporaryPassword } = (await reset(doc.id)).json() as { temporaryPassword: string };
    const signedIn = await login(doc.email, temporaryPassword);
    expect(signedIn.statusCode).toBe(200);
    expect((await h.as(withCookie(cookieOf(signedIn)!), { method: 'GET', url: '/v1/auth/me' })).json()).toMatchObject({ breakGlassActive: false });
    const audit = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?action=auth.password.reset_by_admin&limit=50' });
    const mine = (audit.json() as { resourceId: string; metadata: { emergencyAccessEnded: number; targetRoles: string[] } }[]).find((e) => e.resourceId === doc.id);
    expect(mine?.metadata).toMatchObject({ emergencyAccessEnded: 1, targetRoles: ['doctor'] });
  });

  it('privileges are compared by scope: a manager of one site cannot take over a clinic-wide manager, a peer of the same scope is fine', async () => {
    const mk = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/roles', payload: { key: 'pw_site_mgr', name: 'Site password manager', permissions: ['users.manage', 'users.read', 'reports.full', 'roles.read', 'organization.read'] } });
    expect(mk.statusCode).toBe(201);
    const role = (mk.json() as { id: string }).id;
    const siteId = h.tenantA.siteId;
    const branch = await workingUser([], [{ roleId: role, siteId }]); // holds the privileged permissions for one site only
    const branchAs = withCookie(branch.cookie);

    const headOffice = await workingUser([], [{ roleId: role, siteId: null }]); // the same permissions for the whole clinic
    const blocked = await h.as(branchAs, { method: 'POST', url: `/v1/users/${headOffice.id}/password/reset` });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ code: 'ESCALATION_BLOCKED' });
    expect((await login(headOffice.email, headOffice.password)).statusCode).toBe(200); // untouched

    const peer = await workingUser([], [{ roleId: role, siteId }]); // same permissions, same site
    expect((await h.as(branchAs, { method: 'POST', url: `/v1/users/${peer.id}/password/reset` })).statusCode).toBe(200);
    // A clinic-wide holder covers a branch holder.
    expect((await h.as(withCookie(headOffice.cookie), { method: 'POST', url: `/v1/users/${branch.id}/password/reset` })).statusCode).toBe(200);
  });

  it('a peer with exactly the same administrative permissions can be reset; another clinic’s user stays untouched', async () => {
    const mk = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/roles', payload: { key: 'pw_peer', name: 'Peer password manager', permissions: ['users.manage', 'users.read', 'roles.read', 'organization.read'] } });
    expect(mk.statusCode).toBe(201);
    const role = (mk.json() as { id: string }).id;
    const one = await workingUser([role]);
    const two = await workingUser([role]);
    expect((await h.as(withCookie(one.cookie), { method: 'POST', url: `/v1/users/${two.id}/password/reset` })).statusCode).toBe(200);

    const foreign = await reset(h.tenantB.staff.userId);
    expect(foreign.statusCode).toBe(404);
    const stillIn = await h.login(h.tenantB, h.tenantB.staff); // the other clinic's user signs in with the password they had
    expect(stillIn).toBeTruthy();
  });
});
