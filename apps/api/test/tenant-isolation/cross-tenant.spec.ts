import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLE_TEMPLATES } from '../../src/authz/permissions.js';
import { getHarness, type Harness, type Tenant } from '../support/app.js';
import { LEGACY_ADMIN_PERMISSIONS } from '../support/legacy-admin.js';
import { ENDPOINTS } from './registry.js';

/**
 * G-1 / NFR-019 / UAT-029 at the HTTP level, plus BR-003 cross-role authorization
 * (ticket hp0 AC-5 — "berdampingan dengan harness uji dua tenant").
 *
 * For every tenant endpoint, called by whoever in the tenant HOLDS its permission (the
 * Clinic Admin for what it held until 15 Nov 2026 (it holds every permission now, but the
 * sweep keeps the earlier choice so the cashier's, the pharmacist's and the practitioner's
 * sessions stay covered), otherwise the cashier, the pharmacist or the practitioner — a 403
 * would prove nothing about isolation):
 *   - as A, naming B's ids where the route takes an id → nothing of B comes back;
 *   - as B, naming A's → nothing of A;
 *   - anonymous → 401 UNAUTHENTICATED;
 *   - as A's low-privilege staff → 403 FORBIDDEN unless the registration role holds the permission.
 */
describe('two-tenant isolation + cross-role authorization over HTTP', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(async () => h.close());

  const sweep = ENDPOINTS.filter((e) => e.scope === 'tenant' && e.sweep !== false && e.request);
  const staffPerms = new Set(ROLE_TEMPLATES.find((t) => t.key === 'registration')!.permissions);
  // The administrator holds every permission now; the sweep keeps its earlier choice of caller (what the administrator held then),
  // or the cashier's, pharmacist's and practitioner's sessions would never be swept.
  const adminPerms = LEGACY_ADMIN_PERMISSIONS;
  const cashierPerms = new Set(ROLE_TEMPLATES.find((t) => t.key === 'cashier')!.permissions);
  const pharmacyPerms = new Set(ROLE_TEMPLATES.find((t) => t.key === 'pharmacy')!.permissions);
  const callerFor = (t: Tenant, ep: (typeof ENDPOINTS)[number]) =>
    ep.permission === 'authenticated' || (ep.permission ?? []).some((p) => adminPerms.has(p))
      ? t.admin
      : (ep.permission ?? []).some((p) => cashierPerms.has(p))
        ? t.cashier
        : (ep.permission ?? []).some((p) => pharmacyPerms.has(p))
          ? t.pharmacist
          : t.doctor;

  /**
   * Strings of `other` that must never appear in a response. Ids the request ITSELF named
   * (e.g. `GET /v1/users/<B id>`) are excluded: echoing the caller's own input back (a 404
   * message, an audit row of the attempt) is not a leak — B's data would be.
   */
  function leaks(body: string, other: Tenant, req?: { url?: string | { pathname?: string }; payload?: unknown }, scrub?: (json: unknown) => unknown): string[] {
    const supplied = `${typeof req?.url === 'string' ? req.url : (req?.url?.pathname ?? '')} ${JSON.stringify(req?.payload ?? '')}`;
    if (scrub && body) {
      try {
        body = JSON.stringify(scrub(JSON.parse(body)));
      } catch {
        /* not JSON — scan as is */
      }
    }
    const c = other.clinical;
    const needles = [
      other.id, other.siteId, other.marker, other.slug, other.admin.userId, other.staff.userId, other.admin.email, other.staff.email, other.doctor.userId, other.doctor.email,
      c.patientId, c.allergyId, c.historyId, c.medicationId, c.diagnosisSystemId, c.diagnosisCodeId, c.procedureSystemId, c.ticketId, c.encounterId, c.panelId, c.diagnosisId, c.procedureId, c.prescriptionId, c.signedEncounterId,
      other.cashier.userId, other.cashier.email,
      // Invoice/receipt numbers restart per clinic (INV-2026-000001 exists in both), so ids are the needles.
      other.billing.serviceId, other.billing.tariffId, other.billing.invoiceId, other.billing.paymentId, other.billing.draftInvoiceId, other.billing.lineId, other.billing.closingId,
      ...other.appointments.sessionIds, other.appointments.appointmentId, other.appointments.blockId,
      other.pharmacist.userId, other.pharmacist.email,
      other.pharmacy.tariffId, other.pharmacy.receiptId, other.pharmacy.batchId, other.pharmacy.encounterId, other.pharmacy.prescriptionId, other.pharmacy.prescriptionItemId, other.pharmacy.dispenseId, other.pharmacy.adjustmentId,
      ...Object.values(other.payers),
      other.orders.testId, other.orders.analyteId, other.orders.labId, other.orders.orderId, other.orders.resultedOrderId, other.orders.attachmentId,
    ];
    return needles.filter((n) => n && !supplied.includes(n) && body.includes(n));
  }

  for (const ep of sweep) {
    describe(`${ep.method} ${ep.url}`, () => {
      it('as A (naming B) returns nothing of B', async () => {
        const req = ep.request!(h.tenantA, h.tenantB);
        const res = await h.as(callerFor(h.tenantA, ep), req);
        expect(res.statusCode, res.body).not.toBe(500);
        expect(leaks(res.body, h.tenantB, req, ep.scrub), `leaked B into A: ${res.body}`).toEqual([]);
      });

      it('as B (naming A) returns nothing of A', async () => {
        const req = ep.request!(h.tenantB, h.tenantA);
        const res = await h.as(callerFor(h.tenantB, ep), req);
        expect(res.statusCode, res.body).not.toBe(500);
        expect(leaks(res.body, h.tenantA, req, ep.scrub), `leaked A into B: ${res.body}`).toEqual([]);
      });

      it('anonymous is refused with 401 UNAUTHENTICATED and sees no data', async () => {
        const res = await h.as(null, ep.request!(h.tenantA, h.tenantB));
        expect(res.statusCode).toBe(401);
        expect(res.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
        expect(leaks(res.body, h.tenantA)).toEqual([]);
        expect(leaks(res.body, h.tenantB)).toEqual([]);
      });

      it('a forged/stale cookie is treated as anonymous', async () => {
        const res = await h.as({ ...h.tenantA.admin, cookie: 'not-a-real-session-token' }, ep.request!(h.tenantA, h.tenantB));
        expect(res.statusCode).toBe(401);
      });

      const allowedForStaff = ep.permission === 'authenticated' || (ep.permission ?? []).some((p) => staffPerms.has(p));
      it(allowedForStaff ? 'low-privilege staff may call it (role holds the permission)' : 'low-privilege staff is refused with 403 FORBIDDEN', async () => {
        const req = ep.request!(h.tenantA, h.tenantB);
        const res = await h.as(h.tenantA.staff, req);
        if (allowedForStaff) {
          expect(res.statusCode, res.body).not.toBe(403);
        } else {
          expect(res.statusCode, res.body).toBe(403);
          expect(res.json()).toMatchObject({ code: 'FORBIDDEN' });
        }
        expect(leaks(res.body, h.tenantB, req, ep.scrub)).toEqual([]);
      });
    });
  }

  describe('scope enforcement', () => {
    it('platform route rejects a tenant caller (no key, no staff session)', async () => {
      const res = await h.as(h.tenantA.admin, { method: 'POST', url: '/v1/platform/organizations', payload: {} });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'PLATFORM_AUTH_REQUIRED' });
    });

    it('public routes work with no headers at all', async () => {
      const res = await h.app.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'ok', db: true });
    });

    it('mutations without the CSRF header are refused', async () => {
      const res = await h.app.inject({ method: 'POST', url: '/v1/sites', cookies: { ucms_session: h.tenantA.admin.cookie }, payload: { code: 'X1', name: 'x' } });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'CSRF_HEADER_MISSING' });
    });

    it('tenant A admin sees exactly its own organization', async () => {
      const res = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/organization' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: h.tenantA.id, slug: h.tenantA.slug });
    });

    it('tenant A admin sees only A users, and B admin by id is 404 for A', async () => {
      const list = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/users' });
      const users = list.json() as { id: string; email: string }[];
      const ids = users.map((u) => u.id);
      expect(ids).toContain(h.tenantA.admin.userId);
      expect(ids).toContain(h.tenantA.staff.userId);
      expect(ids).not.toContain(h.tenantB.admin.userId);
      expect(ids).not.toContain(h.tenantB.staff.userId);
      expect(users.every((u) => u.email.includes(`-a-`) || u.email.includes(h.tenantA.marker.toLowerCase()))).toBe(true);
      const byId = await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/users/${h.tenantB.admin.userId}` });
      expect(byId.statusCode).toBe(404);
    });

    it('authorization denials are written to the audit log with the missing permission', async () => {
      await h.as(h.tenantA.staff, { method: 'GET', url: '/v1/audit-events' }); // staff lacks audit.read → denied + audited
      const res = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/audit-events?category=authz&limit=50' });
      const events = res.json() as { action: string; actorUserId: string; resourceId: string; metadata: { missingPermission: string } }[];
      const hit = events.find((e) => e.action === 'authz.denied' && e.actorUserId === h.tenantA.staff.userId && e.resourceId === 'GET /v1/audit-events');
      expect(hit?.metadata.missingPermission).toBe('audit.read');
    });
  });
});
