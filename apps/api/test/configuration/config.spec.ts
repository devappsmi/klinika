import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpNow } from '../../src/auth/totp.js';
import { getHarness, type Harness, type TestUser } from '../support/app.js';
import { appClient } from '../support/db.js';

/**
 * WS-3 acceptance criteria (tickets hp7, hp9, hpa, hpb) end to end.
 */
describe('configuration & localization (WS-3)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(async () => h.close());

  const get = (url: string) => h.as(h.tenantA.admin, { method: 'GET', url });
  const put = (key: string, body: Record<string, unknown>) => h.as(h.tenantA.admin, { method: 'PUT', url: `/v1/config/${key}`, payload: body });

  describe('conservative defaults (hpa AC-6)', () => {
    it('a freshly provisioned organization gets correction window 0, unlimited retention, licence enforcement off', async () => {
      const res = await get('/v1/config');
      expect(res.statusCode).toBe(200);
      const byKey = Object.fromEntries((res.json() as { key: string; value: unknown; source: string }[]).map((e) => [e.key, e]));
      expect(byKey['regulatory.correction_window_hours']).toMatchObject({ value: 0, source: 'default' });
      expect(byKey['regulatory.retention_years']).toMatchObject({ value: null, source: 'default' });
      expect(byKey['regulatory.practitioner_license_enforcement']).toMatchObject({ value: 'off', source: 'default' });
      expect((byKey['regulatory.required_encounter_fields']!.value as string[])).toContain('practitioner_signoff');
      // Provisioning seeded only what the sign-up form said.
      expect(byKey['localization.timezone']).toMatchObject({ value: 'Asia/Jakarta', source: 'organization' });
      expect(byKey['localization.currency']).toMatchObject({ value: 'IDR', source: 'organization' });
      expect(byKey['localization.unit_system']).toMatchObject({ value: 'metric', source: 'default' });
    });

    it('practitioner_signoff cannot be removed from required encounter fields', async () => {
      const res = await put('regulatory.required_encounter_fields', { value: ['identity', 'diagnosis'] });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'CONFIG_INVALID' });
    });

    it('unknown keys and wrong shapes are refused', async () => {
      expect((await put('regulatory.made_up', { value: 1 })).statusCode).toBe(404);
      expect((await put('regulatory.correction_window_hours', { value: 'tomorrow' })).statusCode).toBe(400);
      expect((await put('localization.currency', { value: 'XXXX' })).statusCode).toBe(400);
    });
  });

  describe('effective-dated values (hpb)', () => {
    it('setting now closes the previous interval; reads are relative to asOf', async () => {
      const before = new Date();
      const r1 = await put('regulatory.correction_window_hours', { value: 24, note: 'Clinic policy approved by medical director' });
      expect(r1.statusCode).toBe(200);
      expect(r1.json()).toMatchObject({ loosened: true });

      const now = await get('/v1/config');
      const cw = (now.json() as { key: string; value: unknown; source: string }[]).find((e) => e.key === 'regulatory.correction_window_hours')!;
      expect(cw).toMatchObject({ value: 24, source: 'organization' });

      const past = await get(`/v1/config?asOf=${encodeURIComponent(new Date(before.getTime() - 60_000).toISOString())}`);
      const cwPast = (past.json() as { key: string; value: unknown; source: string }[]).find((e) => e.key === 'regulatory.correction_window_hours')!;
      expect(cwPast).toMatchObject({ value: 0, source: 'default' });
    });

    it('history shows who, when, from what to what; audit flags loosening', async () => {
      const hist = await get('/v1/config/regulatory.correction_window_hours/history');
      const rows = hist.json() as { value: unknown; createdBy: string; effectiveFrom: string; effectiveTo: string | null; note: string | null }[];
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(rows[0]).toMatchObject({ value: 24, createdBy: h.tenantA.admin.userId, effectiveTo: null, note: 'Clinic policy approved by medical director' });

      const audit = await get('/v1/audit-events?action=config.changed&limit=20');
      const ev = (audit.json() as { resourceId: string; oldValue: { value: unknown }; newValue: { value: unknown }; metadata: { loosened: boolean } }[]).find((e) => e.resourceId === 'regulatory.correction_window_hours');
      expect(ev?.oldValue.value).toBe(0);
      expect(ev?.newValue.value).toBe(24);
      expect(ev?.metadata.loosened).toBe(true);
    });

    it('a future change is scheduled, visible as "scheduled", not yet effective, and can be cancelled', async () => {
      const future = new Date(Date.now() + 7 * 24 * 3_600_000);
      const r = await put('regulatory.correction_window_hours', { value: 48, effectiveFrom: future.toISOString() });
      expect(r.statusCode).toBe(200);
      const { id } = r.json() as { id: string };

      const now = await get('/v1/config');
      const cw = (now.json() as { key: string; value: unknown; scheduled: { id: string; value: unknown } | null }[]).find((e) => e.key === 'regulatory.correction_window_hours')!;
      expect(cw.value).toBe(24);
      expect(cw.scheduled).toMatchObject({ id, value: 48 });

      const later = await get(`/v1/config?asOf=${encodeURIComponent(new Date(future.getTime() + 1000).toISOString())}`);
      expect((later.json() as { key: string; value: unknown }[]).find((e) => e.key === 'regulatory.correction_window_hours')!.value).toBe(48);

      expect((await h.as(h.tenantA.admin, { method: 'DELETE', url: `/v1/config/scheduled/${id}` })).statusCode).toBe(204);
      const after = await get('/v1/config');
      const cw2 = (after.json() as { key: string; value: unknown; effectiveTo: string | null; scheduled: unknown }[]).find((e) => e.key === 'regulatory.correction_window_hours')!;
      expect(cw2.value).toBe(24);
      expect(cw2.scheduled).toBeNull();
      expect(cw2.effectiveTo).toBeNull(); // previous interval re-opened
    });

    it('an in-force change cannot be cancelled, only superseded', async () => {
      const hist = await get('/v1/config/regulatory.correction_window_hours/history');
      const current = (hist.json() as { id: string; effectiveTo: string | null }[]).find((r) => r.effectiveTo === null)!;
      const r = await h.as(h.tenantA.admin, { method: 'DELETE', url: `/v1/config/scheduled/${current.id}` });
      expect(r.statusCode).toBe(409);
    });

    it('back-dating is refused (history is append-only)', async () => {
      const r = await put('regulatory.correction_window_hours', { value: 1, effectiveFrom: new Date(Date.now() - 3_600_000).toISOString() });
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ code: 'CONFIG_PAST' });
    });

    it('overlapping ranges are impossible at the database level (EXCLUDE constraint), not just in the service', async () => {
      const app = appClient();
      await app.connect();
      try {
        await app.query('BEGIN');
        await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
        await expect(
          app.query(
            `INSERT INTO config_setting (organization_id, site_id, key, value, effective_from, effective_to)
             VALUES ($1, NULL, 'regulatory.correction_window_hours', '99'::jsonb, now() - interval '1 day', NULL)`,
            [h.tenantA.id],
          ),
        ).rejects.toMatchObject({ code: '23P01' }); // exclusion_violation
        await app.query('ROLLBACK');
      } finally {
        await app.end();
      }
    });
  });

  describe('site scope and fallback (hp7, hp9)', () => {
    it('a site may override site-scoped keys; organization-only keys refuse a site', async () => {
      const sites = (await get('/v1/sites')).json() as { id: string; code: string }[];
      const branch = sites.find((s) => s.code === 'BR2')!;
      expect((await put('localization.timezone', { value: 'Asia/Makassar', siteId: branch.id })).statusCode).toBe(200);
      expect((await put('localization.currency', { value: 'USD', siteId: branch.id })).statusCode).toBe(400);

      const orgView = (await get('/v1/config')).json() as { key: string; value: unknown; source: string }[];
      expect(orgView.find((e) => e.key === 'localization.timezone')).toMatchObject({ value: 'Asia/Jakarta', source: 'organization' });
      const siteView = (await get(`/v1/config?siteId=${branch.id}`)).json() as { key: string; value: unknown; source: string }[];
      expect(siteView.find((e) => e.key === 'localization.timezone')).toMatchObject({ value: 'Asia/Makassar', source: 'site' });
      expect(siteView.find((e) => e.key === 'localization.currency')).toMatchObject({ value: 'IDR', source: 'organization' });

      // Site of the other tenant is invisible → 404, nothing leaks.
      expect((await get(`/v1/config?siteId=${h.tenantB.siteId}`)).statusCode).toBe(404);
    });

    it('a non-Latin locale with a zero-decimal currency resolves and formats (hp9 AC-6)', async () => {
      // A clinic with no prices yet: once prices or invoices exist the currency is fixed (BR-014).
      const email = `owner-${Date.now().toString(36)}@hp9.test`;
      const res = await h.signUp({ email, password: 'Fresh-clinic-passphrase-26', clinicName: 'Klinik Mata Uang', countryCode: 'ID', timezone: 'Asia/Jakarta', ip: '10.61.0.1' });
      expect(res.status).toBe(201);
      const owner: TestUser = { userId: '', email, password: 'Fresh-clinic-passphrase-26', roleKey: 'clinic_admin', cookie: res.cookie! };
      owner.totpSecret = (await h.as(owner, { method: 'POST', url: '/v1/auth/mfa/enroll' })).json().secret;
      expect((await h.as(owner, { method: 'POST', url: '/v1/auth/mfa/enroll/confirm', payload: { code: totpNow(owner.totpSecret!) } })).statusCode).toBe(200);
      const get = (url: string) => h.as(owner, { method: 'GET', url });
      const put = (key: string, body: Record<string, unknown>) => h.as(owner, { method: 'PUT', url: `/v1/config/${key}`, payload: body });
      expect((await put('localization.locale', { value: 'ar-EG' })).statusCode).toBe(200);
      expect((await put('localization.currency', { value: 'JPY' })).statusCode).toBe(200);
      const loc = (await get('/v1/config/localization')).json() as { locale: string; currency: string; currencyDecimals: number; timezone: string };
      expect(loc).toMatchObject({ locale: 'ar-EG', currency: 'JPY', currencyDecimals: 0, timezone: 'Asia/Jakarta' });
      // The formatting bundle really formats: Arabic digits, no decimals.
      const formatted = new Intl.NumberFormat(loc.locale, { style: 'currency', currency: loc.currency, maximumFractionDigits: loc.currencyDecimals }).format(1234567);
      expect(formatted).not.toContain('.00');
      expect(/[٠-٩]/.test(formatted)).toBe(true);
      // BHD is 3-decimal in CLDR — the bundle must say so, not assume 2.
      expect((await put('localization.currency', { value: 'BHD' })).statusCode).toBe(200);
      expect(((await get('/v1/config/localization')).json() as { currencyDecimals: number }).currencyDecimals).toBe(3);
      // Rupiah: the default is whatever the ICU data of this runtime says (2 minor digits in older data, 0 in
      // newer), and the explicit override wins over it either way. Indonesian clinics bill whole rupiah.
      const decimalsNow = async () => ((await get('/v1/config/localization')).json() as { currencyDecimals: number }).currencyDecimals;
      const idrFromData = new Intl.NumberFormat('en', { style: 'currency', currency: 'IDR' }).resolvedOptions().maximumFractionDigits!;
      expect((await put('localization.currency', { value: 'IDR' })).statusCode).toBe(200);
      expect(await decimalsNow()).toBe(idrFromData);
      const other = idrFromData === 0 ? 2 : 0; // a value that differs from the data, to prove the override wins
      expect((await put('localization.currency_decimals', { value: other })).statusCode).toBe(200);
      expect(await decimalsNow()).toBe(other);
      if (other !== 0) {
        expect((await put('localization.currency_decimals', { value: 0 })).statusCode).toBe(200);
        expect(await decimalsNow()).toBe(0);
      }
      // The harness clinic already bills: its currency no longer moves.
      expect((await h.as(h.tenantA.admin, { method: 'PUT', url: '/v1/config/localization.currency', payload: { value: 'JPY' } })).json()).toMatchObject({ code: 'CONFIG_LOCKED_BY_BILLING' });
    });
  });

  describe('organization & site profile (hp7)', () => {
    it('profile fields are stored and the change is audited with old and new values', async () => {
      const r = await h.as(h.tenantA.admin, {
        method: 'PATCH',
        url: '/v1/organization',
        payload: { legalName: 'PT Klinik Harness', address: { line1: 'Jl. Sehat 1', city: 'Jakarta', countryCode: 'ID' }, phone: '+62 21 555 0100', facilityIdentifier: 'SIO-12345', facilityIdentifierLabel: 'SIO' },
      });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ legalName: 'PT Klinik Harness', address: { city: 'Jakarta' }, facilityIdentifier: 'SIO-12345' });
      const audit = await get('/v1/audit-events?action=organization.updated&limit=5');
      const ev = (audit.json() as { oldValue: { legalName: string | null }; newValue: { legalName: string } }[])[0]!;
      expect(ev.newValue.legalName).toBe('PT Klinik Harness');
    });

    it('a site can be deactivated (not deleted) and the default site cannot', async () => {
      const sites = (await get('/v1/sites')).json() as { id: string; code: string; isDefault: boolean }[];
      const main = sites.find((s) => s.isDefault)!;
      const branch = sites.find((s) => s.code === 'BR2')!;
      expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/sites/${main.id}`, payload: { status: 'inactive' } })).statusCode).toBe(409);
      const off = await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/sites/${branch.id}`, payload: { status: 'inactive' } });
      expect(off.statusCode).toBe(200);
      expect(off.json()).toMatchObject({ status: 'inactive' });
      expect((off.json() as { deactivatedAt: string | null }).deactivatedAt).not.toBeNull();
      // Still listed (historical references intact), just inactive.
      expect(((await get('/v1/sites')).json() as { id: string }[]).some((s) => s.id === branch.id)).toBe(true);
      expect((await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/sites/${branch.id}`, payload: { status: 'active' } })).statusCode).toBe(200);
    });

    it('a user can be restricted to one site; siteIds shows in /me; foreign sites are refused', async () => {
      const sites = (await get('/v1/sites')).json() as { id: string; code: string }[];
      const branch = sites.find((s) => s.code === 'BR2')!;
      const r = await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { assignments: [{ roleId: h.tenantA.roleIds.registration, siteId: branch.id }] } });
      expect(r.statusCode).toBe(200);
      expect((r.json() as { roles: { siteId: string | null }[] }).roles[0]!.siteId).toBe(branch.id);
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
      const me = await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' });
      expect((me.json() as { siteIds: string[] | null }).siteIds).toEqual([branch.id]);
      // Site of tenant B → not found.
      const bad = await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { assignments: [{ roleId: h.tenantA.roleIds.registration, siteId: h.tenantB.siteId }] } });
      expect(bad.statusCode).toBe(400);
      // Restore organization-wide.
      await h.as(h.tenantA.admin, { method: 'PATCH', url: `/v1/users/${h.tenantA.staff.userId}`, payload: { roleIds: [h.tenantA.roleIds.registration] } });
      h.tenantA.staff.cookie = await h.login(h.tenantA, h.tenantA.staff);
      expect(((await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/auth/me' })).json() as { siteIds: string[] | null }).siteIds).toBeNull();
    });
  });
});
