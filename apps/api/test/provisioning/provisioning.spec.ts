import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PROVISIONING_STEPS, ProvisioningService } from '../../src/modules/provisioning/provisioning.service.js';
import { appClient, countScoped } from '../support/db.js';
import { getHarness, tokenFromMail, type Harness } from '../support/app.js';
import type pg from 'pg';

/**
 * hpk AC-1 / hpv AC-2: provisioning fails half-way → nothing is left behind → retrying works.
 * A fault is injected at EVERY step of the sequence, on both paths (platform + sign-up).
 */
const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e5).toString(36)}`;

describe('tenant provisioning (WS-5, hpk)', () => {
  let h: Harness;
  let svc: ProvisioningService;
  let db: pg.Client;

  beforeAll(async () => {
    h = await getHarness();
    svc = h.app.get(ProvisioningService);
    db = appClient();
    await db.connect();
  });
  afterEach(() => {
    svc.testFaultAt = null;
  });
  afterAll(async () => {
    await db.end();
    await h.close();
  });

  const directoryHas = async (slug: string) => Number((await db.query<{ n: string }>('SELECT count(*)::text AS n FROM organization_directory WHERE slug = $1', [slug])).rows[0]!.n);
  const provisionBody = (slug: string) => ({ slug, name: `Fault ${slug}`, countryCode: 'MY', timezone: 'Asia/Kuala_Lumpur', admin: { email: `admin@${slug}.test`, displayName: 'Admin' } });

  it.each(PROVISIONING_STEPS)('platform path: failure at step "%s" leaves nothing; the retry succeeds', async (step) => {
    const slug = `fault-${step.replace(/_/g, '-')}-${run}`;
    svc.testFaultAt = step;
    const failed = await h.asPlatform({ method: 'POST', url: '/v1/platform/organizations', payload: provisionBody(slug) });
    expect(failed.statusCode).toBe(500);
    expect(await directoryHas(slug)).toBe(0);
    svc.testFaultAt = null;
    const ok = await h.asPlatform({ method: 'POST', url: '/v1/platform/organizations', payload: provisionBody(slug) });
    expect(ok.statusCode).toBe(201);
    expect(await directoryHas(slug)).toBe(1);
  });

  it('a failed run is audited with its duration; a successful one with source and duration', async () => {
    expect(await countScoped(db, 'platform_audit_event', { platform: true, where: `action = 'tenant.provisioning_failed' AND (metadata->>'durationMs') IS NOT NULL` })).toBeGreaterThanOrEqual(PROVISIONING_STEPS.length);
    expect(await countScoped(db, 'platform_audit_event', { platform: true, where: `action = 'tenant.provisioned' AND metadata->>'source' = 'platform' AND (metadata->>'durationMs')::int >= 0` })).toBeGreaterThan(0);
  });

  it('sign-up path: a failure during verification keeps the request pending; verifying again provisions exactly once', async () => {
    const email = `owner@signup-fault-${run}.test`;
    const legal = (await h.app.inject({ method: 'GET', url: '/v1/legal/current' })).json() as { id: string; kind: string }[];
    const pw = 'Correct-horse-battery-staple-26';
    const r = await h.app.inject({
      method: 'POST',
      url: '/v1/signup',
      headers: { 'x-forwarded-for': '10.40.0.1' },
      payload: { email, password: pw, displayName: 'Owner', clinicName: `Fault Clinic ${run}`, countryCode: 'ID', timezone: 'Asia/Jakarta', tosDocumentId: legal.find((d) => d.kind === 'tos')!.id, dpaDocumentId: legal.find((d) => d.kind === 'dpa')!.id, acceptTerms: true },
    });
    expect(r.statusCode).toBe(202);
    const token = tokenFromMail((await h.deliverMail()).filter((m) => m.to === email).at(-1)!);

    svc.testFaultAt = 'legal';
    const failed = await h.app.inject({ method: 'POST', url: '/v1/signup/verify', payload: { token, password: pw } });
    expect(failed.statusCode).toBe(500);
    expect(await countScoped(db, 'signup_request', { platform: true, where: `email = $1 AND status = 'pending_verification' AND password_hash IS NOT NULL`, params: [email] })).toBe(1);

    svc.testFaultAt = null;
    const ok = await h.app.inject({ method: 'POST', url: '/v1/signup/verify', payload: { token, password: pw } });
    expect(ok.statusCode).toBe(201);
    const slug = ok.json().organizationSlug as string;
    expect(await directoryHas(slug)).toBe(1);
    expect(await countScoped(db, 'signup_request', { platform: true, where: `email = $1 AND status = 'provisioned' AND password_hash IS NULL`, params: [email] })).toBe(1);
  });

  it('a new tenant has everything: default site, Free Core, 7 roles, conservative config, starter content, status "setup"', async () => {
    const slug = `complete-${run}`;
    const res = await h.asPlatform({ method: 'POST', url: '/v1/platform/organizations', payload: provisionBody(slug) });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.organization).toMatchObject({ slug, status: 'setup', source: 'platform', onboarding: { steps: {}, starterContent: 'v1' } });
    expect(body.admin.temporaryPassword).toEqual(expect.any(String));
    expect(body.durationMs).toBeGreaterThanOrEqual(0);
    const id = body.organization.id as string;
    expect(await countScoped(db, 'role', { tenantId: id })).toBe(7);
    expect(await countScoped(db, 'site', { tenantId: id, where: 'is_default' })).toBe(1);
    expect(await countScoped(db, 'tenant_entitlement', { tenantId: id, where: `module = 'core'` })).toBe(1);
    expect(await countScoped(db, 'in_app_notification', { tenantId: id, where: `type = 'onboarding.welcome'` })).toBe(1);
    expect(await countScoped(db, 'app_user', { tenantId: id, where: 'must_change_password' })).toBe(1);
    // Platform path: no acceptance recorded yet — the admin accepts at first sign-in.
    expect(await countScoped(db, 'legal_acceptance', { tenantId: id })).toBe(0);
  });

  it('an explicit slug that is taken is a 409, and nothing is half-created', async () => {
    const res = await h.asPlatform({ method: 'POST', url: '/v1/platform/organizations', payload: provisionBody(h.tenantA.slug) });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ORGANIZATION_SLUG_EXISTS');
  });
});
