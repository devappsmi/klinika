import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { getHarness, type Harness, type Tenant, type TestUser } from '../support/app.js';

/**
 * PATCH /v1/roles/:id with a body that holds ONLY `permissions`. Every other field is then undefined, and an
 * UPDATE statement without values used to throw "No values to set" (a 500) for every role but clinic_admin.
 * The update must succeed, replace the permissions, end the holders' sessions and leave the other fields alone.
 */
describe('role update — permissions only', () => {
  let h: Harness;
  let t: Tenant;
  const run = Date.now().toString(36);

  const json = (r: LightMyRequestResponse) => r.json() as Record<string, any>;
  const as = (u: TestUser, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => h.as(u, { method, url, payload: payload as Record<string, unknown> | undefined });
  const createRole = async (key: string, permissions: string[], extra: Record<string, unknown> = {}) => {
    const r = await as(t.admin, 'POST', '/v1/roles', { key: `${key}_${run}`, name: `Role ${key}`, permissions, ...extra });
    expect(r.statusCode, r.body).toBe(201);
    return json(r);
  };
  const makeHolder = async (roleId: string, label: string): Promise<TestUser> => {
    const email = `${label}-${run}@role-update.example.test`;
    const r = await as(t.admin, 'POST', '/v1/users', { email, displayName: `Holder ${label}`, roleIds: [roleId] });
    expect(r.statusCode, r.body).toBe(201);
    const u: TestUser = { userId: json(r).user.id, email, password: json(r).temporaryPassword, roleKey: label, cookie: '' };
    u.cookie = await h.login(t, u);
    const pw = `${label}-Passphrase-${run}!`;
    expect((await as(u, 'POST', '/v1/auth/password/change', { currentPassword: u.password, newPassword: pw })).statusCode).toBe(204);
    u.password = pw;
    // The password change ends the first session: sign in again.
    u.cookie = await h.login(t, u);
    return u;
  };

  beforeAll(async () => {
    h = await getHarness();
    t = h.tenantA;
  });
  afterAll(() => h.close());

  it('succeeds and returns the role with the new permission list; name, description and limits stay as they were', async () => {
    const created = await createRole('perm_only', ['prescriptions.create', 'clinical.amend'], { description: 'Keeps its words', mfaRequired: true, sessionIdleMinutes: 45, sessionMaxHours: 9 });
    expect(created.permissions).toEqual(['clinical.amend', 'prescriptions.create']);

    const res = await as(t.admin, 'PATCH', `/v1/roles/${created.id}`, { permissions: ['prescriptions.create'] });
    expect(res.statusCode, res.body).toBe(200);
    expect(json(res)).toMatchObject({
      id: created.id,
      key: created.key,
      name: created.name,
      description: 'Keeps its words',
      mfaRequired: true,
      sessionIdleMinutes: 45,
      sessionMaxHours: 9,
      permissions: ['prescriptions.create'],
    });

    // The list shows the same: the change is stored, not only echoed.
    const listed = (json(await as(t.admin, 'GET', '/v1/roles')) as unknown as Record<string, any>[]).find((r) => r.id === created.id);
    expect(listed?.permissions).toEqual(['prescriptions.create']);
  });

  it('can grow the list, and can empty it', async () => {
    const created = await createRole('perm_grow', ['prescriptions.create']);
    const grown = await as(t.admin, 'PATCH', `/v1/roles/${created.id}`, { permissions: ['prescriptions.create', 'clinical.amend', 'clinical.read'] });
    expect(grown.statusCode, grown.body).toBe(200);
    expect(json(grown).permissions).toEqual(['clinical.amend', 'clinical.read', 'prescriptions.create']);

    const emptied = await as(t.admin, 'PATCH', `/v1/roles/${created.id}`, { permissions: [] });
    expect(emptied.statusCode, emptied.body).toBe(200);
    expect(json(emptied).permissions).toEqual([]);
  });

  it('still ends the sessions of the role’s holders and records the change in the audit trail', async () => {
    const created = await createRole('perm_session', ['prescriptions.create', 'organization.read']);
    const holder = await makeHolder(created.id, 'permsess');
    expect((await as(holder, 'GET', '/v1/auth/me')).statusCode).toBe(200);

    const res = await as(t.admin, 'PATCH', `/v1/roles/${created.id}`, { permissions: ['organization.read'] });
    expect(res.statusCode, res.body).toBe(200);
    expect((await as(holder, 'GET', '/v1/auth/me')).statusCode).toBe(401); // the cached permissions are gone with the session

    // Signing in again shows the new rights.
    holder.cookie = await h.login(t, holder);
    expect(((await as(holder, 'GET', '/v1/auth/me')).json() as { permissions: string[] }).permissions).toEqual(['organization.read']);

    const trail = await as(t.admin, 'GET', `/v1/audit-events?action=role.updated&limit=100`);
    expect(trail.statusCode, trail.body).toBe(200);
    expect((json(trail) as unknown as Record<string, any>[]).some((e) => e.resourceId === created.id)).toBe(true);
  });

  it('keeps the guard rails: unknown permissions, an empty body and a missing role are refused as before', async () => {
    const created = await createRole('perm_guard', ['prescriptions.create']);
    const unknown = await as(t.admin, 'PATCH', `/v1/roles/${created.id}`, { permissions: ['no.such_permission'] });
    expect(unknown.statusCode).toBe(400);
    expect(json(unknown).code).toBe('UNKNOWN_PERMISSION');
    expect((await as(t.admin, 'PATCH', `/v1/roles/${created.id}`, {})).statusCode).toBe(400);
    expect((await as(t.admin, 'PATCH', '/v1/roles/00000000-0000-4000-8000-000000000000', { permissions: [] })).statusCode).toBe(404);
    // Nothing above changed the role.
    const listed = (json(await as(t.admin, 'GET', '/v1/roles')) as unknown as Record<string, any>[]).find((r) => r.id === created.id);
    expect(listed?.permissions).toEqual(['prescriptions.create']);
  });
});
