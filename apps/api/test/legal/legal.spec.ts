import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpNow } from '../../src/auth/totp.js';
import { acceptancesToCsv } from '../../src/legal/legal.service.js';
import { getHarness, type Harness, type TestUser } from '../support/app.js';

/**
 * ToS / DPA versioning and re-acceptance (ticket hpj). New versions are published here as
 * DRAFT so the sign-up spec's "drafts refused in production" case stays meaningful whatever
 * order the spec files run in.
 */
const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e5).toString(36)}`;

describe('legal: ToS / DPA (WS-5, hpj)', () => {
  let h: Harness;
  let doctor: TestUser;
  beforeAll(async () => {
    h = await getHarness();
    // A doctor in tenant A, created while the terms are still accepted.
    const email = `doc-${run}@example.test`;
    const r = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email, displayName: 'Doc', roleIds: [h.tenantA.roleIds.doctor] } });
    doctor = { userId: r.json().user.id, email, password: r.json().temporaryPassword, roleKey: 'doctor', cookie: '' };
    doctor.cookie = await h.login(h.tenantA, doctor);
    await h.as(doctor, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: doctor.password, newPassword: 'Doctor-own-passphrase-26' } });
  });
  afterAll(() => h.close());

  const publish = (kind: 'tos' | 'dpa', version: string, effectiveFrom: Date) =>
    h.asStaff(h.staffAdmin, {
      method: 'POST',
      url: '/v1/platform/legal-documents',
      payload: {
        kind,
        version,
        effectiveFrom: effectiveFrom.toISOString(),
        isDraft: true,
        texts: [
          { locale: 'en', title: `Terms ${version}`, body: `Body of ${version}. =cmd|' /C calc'!A0` },
          { locale: 'id', title: `Ketentuan ${version}`, body: `Isi ${version}.` },
        ],
      },
    });

  it('current versions and their texts are public; every text has a SHA-256', async () => {
    const cur = (await h.app.inject({ method: 'GET', url: '/v1/legal/current' })).json() as { id: string; kind: string; sha256: string; isDraft: boolean }[];
    expect(cur.map((d) => d.kind).sort()).toEqual(['dpa', 'tos']);
    for (const d of cur) {
      expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
      const doc = (await h.app.inject({ method: 'GET', url: `/v1/legal/documents/${d.id}` })).json();
      expect(doc.body.length).toBeGreaterThan(50);
      expect(doc.sha256).toBe(d.sha256);
    }
  });

  it('a future-dated version is not in force yet and does not prompt anyone', async () => {
    expect((await publish('tos', `future-${run}`, new Date(Date.now() + 30 * 86_400_000))).statusCode).toBe(201);
    expect((await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' })).json().legalPending).toBe(false);
  });

  it('a new version in force pauses ADMINISTRATIVE actions only, until a Clinic Admin accepts it', async () => {
    const r = await publish('tos', `v2-${run}`, new Date(Date.now() - 1000));
    expect(r.statusCode).toBe(201);
    const newTos = r.json().id as string;

    for (const t of [h.tenantA, h.tenantB]) {
      expect((await h.as(t.admin, { method: 'GET', url: '/v1/auth/me' })).json().legalPending).toBe(true);
      const blocked = await h.as(t.admin, { method: 'PATCH', url: '/v1/organization', payload: { phone: '+62 21 000' } });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().code).toBe('LEGAL_ACCEPTANCE_REQUIRED');
      // Non-administrative work continues (staff, and the admin's own non-privileged reads).
      expect((await h.as(t.staff, { method: 'GET', url: '/v1/sites' })).statusCode).toBe(200);
      expect((await h.as(t.admin, { method: 'GET', url: '/v1/organization' })).statusCode).toBe(200);
      // Staff can see that something is pending but cannot accept on the clinic's behalf.
      const st = (await h.as(t.staff, { method: 'GET', url: '/v1/legal/status' })).json();
      expect(st).toMatchObject({ canAccept: false });
      expect(st.pending.map((d: { id: string }) => d.id)).toEqual([newTos]);
      expect((await h.as(t.staff, { method: 'POST', url: '/v1/legal/accept', payload: { documentIds: [newTos] } })).statusCode).toBe(403);
    }

    // Emergency clinical access is never held hostage by a contract update (hpj AC-4)…
    const bg = await h.as(doctor, { method: 'POST', url: '/v1/break-glass', payload: { reason: 'Unconscious patient in triage, attending unreachable', minutes: 5 } });
    expect(bg.statusCode).toBe(201);
    await h.as(doctor, { method: 'DELETE', url: '/v1/break-glass/mine' });
    // …while creating users IS administrative and waits.
    const u = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/users', payload: { email: `nurse-${run}@example.test`, displayName: 'Nurse', roleIds: [h.tenantA.roleIds.nurse] } });
    expect(u.json().code).toBe('LEGAL_ACCEPTANCE_REQUIRED');

    // Acceptance must name exactly what is pending, in a locale whose hash is recorded.
    expect((await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/legal/accept', payload: { documentIds: [crypto.randomUUID()] } })).json().code).toBe('LEGAL_VERSION_CHANGED');
    const ok = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/legal/accept', payload: { documentIds: [newTos], locale: 'id-ID' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().accepted).toEqual([newTos]);
    expect((await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' })).json().legalPending).toBe(false);
    expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: '/v1/organization', payload: { phone: '+62 21 000' } })).statusCode).toBe(200);

    // Tenant A accepting does not accept for tenant B.
    expect((await h.as(h.tenantB.admin, { method: 'GET', url: '/v1/auth/me' })).json().legalPending).toBe(true);
    await h.acceptLegal(h.tenantB.admin);
    expect((await h.as(h.tenantB.admin, { method: 'GET', url: '/v1/auth/me' })).json().legalPending).toBe(false);
  });

  it('acceptance history: who, when, which version, which text, from where — exportable as CSV', async () => {
    const rows = (await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/legal/acceptances' })).json() as { kind: string; version: string; locale: string; context: string; userEmail: string; ip: string; textSha256: string }[];
    const v2 = rows.find((x) => x.version === `v2-${run}`)!;
    expect(v2).toMatchObject({ kind: 'tos', locale: 'id', context: 'reacceptance', userEmail: h.tenantA.admin.email, ip: '127.0.0.1' });
    expect(v2.textSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(rows.some((x) => x.context === 'first_login')).toBe(true);
    // Only own organization's rows.
    expect(rows.every((x) => x.userEmail !== h.tenantB.admin.email)).toBe(true);

    const csv = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/legal/acceptances?format=csv' });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('legal-acceptances.csv');
    const lines = csv.body.trim().split('\r\n');
    expect(lines[0]).toBe('acceptedAt,kind,version,locale,textSha256,userEmail,ip,userAgent,context');
    expect(lines.length).toBe(rows.length + 1);
  });

  it('CSV export neutralises spreadsheet formulas in user-controlled cells', () => {
    const csv = acceptancesToCsv([{ acceptedAt: new Date('2026-10-24T00:00:00Z'), kind: 'tos', version: '1', locale: 'en', textSha256: 'a'.repeat(64), userEmail: 'x@y.test', ip: '10.0.0.1', userAgent: '=HYPERLINK("http://evil")', context: 'signup' }]);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  it('the acceptance is audited in the tenant trail', async () => {
    const ev = (await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?action=legal.accepted' })).json() as { newValue: { version: string } }[];
    expect(ev.some((e) => e.newValue.version === `v2-${run}`)).toBe(true);
  });

  it('publishing is a named platform ADMIN act: the key and reviewers are refused; the publisher is recorded', async () => {
    const body = { kind: 'dpa', version: `nope-${run}`, effectiveFrom: new Date(Date.now() + 86_400_000).toISOString(), isDraft: true, texts: [{ locale: 'en', title: 'x', body: 'y' }] };
    expect((await h.asPlatform({ method: 'POST', url: '/v1/platform/legal-documents', payload: body })).json().code).toBe('PLATFORM_STAFF_REQUIRED');
    expect((await h.asStaff(h.staffReviewer, { method: 'POST', url: '/v1/platform/legal-documents', payload: body })).json().code).toBe('FORBIDDEN');
    const docs = (await h.asPlatform({ method: 'GET', url: '/v1/platform/legal-documents' })).json() as { version: string; publishedBy: string }[];
    expect(docs.find((d) => d.version === `v2-${run}`)?.publishedBy).toBe(h.staffAdmin.email);
  });

  it('a published version is immutable: re-publishing the same version is a 409', async () => {
    const r = await publish('tos', `v2-${run}`, new Date());
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('LEGAL_VERSION_EXISTS');
  });

  it('a platform-provisioned clinic accepts at first sign-in (context first_login)', async () => {
    const slug = `firstlogin-${run}`;
    const p = await h.asPlatform({ method: 'POST', url: '/v1/platform/organizations', payload: { slug, name: 'First Login', countryCode: 'SG', timezone: 'Asia/Singapore', admin: { email: `admin@${slug}.test`, displayName: 'Admin' } } });
    const tmp = p.json().admin.temporaryPassword as string;
    const tenant = { id: p.json().organization.id, slug, name: '', siteId: '', marker: '', admin: { userId: '', email: `admin@${slug}.test`, password: tmp, roleKey: 'clinic_admin', cookie: '' }, staff: { userId: '', email: '', password: '', roleKey: '', cookie: '' }, roleIds: {} };
    tenant.admin.cookie = await h.login(tenant, tenant.admin);
    await h.as(tenant.admin, { method: 'POST', url: '/v1/auth/password/change', payload: { currentPassword: tmp, newPassword: 'A-brand-new-passphrase-26' } });
    const secret = (await h.as(tenant.admin, { method: 'POST', url: '/v1/auth/mfa/enroll' })).json().secret as string;
    await h.as(tenant.admin, { method: 'POST', url: '/v1/auth/mfa/enroll/confirm', payload: { code: totpNow(secret) } });
    const me = (await h.as(tenant.admin, { method: 'GET', url: '/v1/auth/me' })).json();
    expect(me).toMatchObject({ legalPending: true, organizationStatus: 'setup' });
    // Wizard step 1 cannot complete while the terms are pending.
    expect((await h.as(tenant.admin, { method: 'POST', url: '/v1/onboarding/steps/account/complete' })).json().code).toBe('LEGAL_ACCEPTANCE_REQUIRED');
    await h.acceptLegal(tenant.admin);
    const rows = (await h.as(tenant.admin, { method: 'GET', url: '/v1/legal/acceptances' })).json() as { context: string }[];
    expect(rows.map((r) => r.context)).toEqual(['first_login', 'first_login']);
    expect((await h.as(tenant.admin, { method: 'POST', url: '/v1/onboarding/steps/account/complete' })).statusCode).toBe(200);
  });
});
