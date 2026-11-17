/**
 * Endpoint registry for the two-tenant + cross-role harness (FR-CLD-003, BR-003).
 *
 * EVERY route the API exposes must appear here with its scope and, for tenant routes, the
 * permission it demands and how to call it. `routes-registered.spec.ts` compares this
 * list with what Fastify registered and fails the build on any route that is missing.
 * That is the mechanism that makes "forgot to think about isolation / authorization"
 * impossible to merge. Adding an endpoint = adding one entry here, consciously.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { InjectOptions } from 'fastify';
import type { Permission } from '../../src/authz/permissions.js';
import type { Tenant } from '../support/app.js';

export type EndpointScope = 'tenant' | 'platform' | 'public';

export interface EndpointSpec {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Fastify route pattern exactly as registered, e.g. '/v1/sites' or '/v1/users/:id'. */
  url: string;
  scope: EndpointScope;
  /**
   * Platform routes: who may call. Absent = the key OR any MFA-verified staff member.
   * Must equal the handler's @PlatformAccess metadata (routes-registered.spec.ts).
   */
  platform?: { staffOnly?: boolean; role?: 'admin' };
  /** Tenant routes: permissions (any of) or 'authenticated' for signed-in-only routes. */
  permission?: Permission[] | 'authenticated';
  /**
   * Builds a concrete request for the calling tenant. `other` is the OTHER tenant so the
   * request can name its ids — the response must still show nothing of it.
   */
  request?: (self: Tenant, other: Tenant) => InjectOptions;
  /** Skip the generic leak/role sweep (destructive to the caller's own session); covered by auth.spec. */
  sweep?: false;
  /**
   * Remove fields that legitimately echo the CALLER's own input before leak scanning
   * (an audit row's resourceId holds the URL the caller requested, which may name a foreign id).
   */
  scrub?: (json: unknown) => unknown;
}

const IMPORTERS: Permission[] = ['config.manage', 'users.manage', 'pharmacy.catalog'];
const REPORT_PERMS: Permission[] = ['reports.aggregate', 'reports.own_activity', 'reports.pharmacy', 'reports.cashier', 'reports.full'];

const E = (
  method: EndpointSpec['method'],
  url: string,
  permission: EndpointSpec['permission'],
  request: EndpointSpec['request'],
  extra: Partial<EndpointSpec> = {},
): EndpointSpec => ({ method, url, scope: 'tenant', permission, request, ...extra });

export const ENDPOINTS: EndpointSpec[] = [
  // --- public ---------------------------------------------------------------
  { method: 'GET', url: '/health', scope: 'public' },
  { method: 'GET', url: '/health/ready', scope: 'public' },
  { method: 'POST', url: '/v1/auth/login', scope: 'public' },
  { method: 'POST', url: '/v1/auth/mfa/verify', scope: 'public' },
  { method: 'POST', url: '/v1/auth/password/forgot', scope: 'public' },
  { method: 'POST', url: '/v1/auth/password/reset', scope: 'public' },
  // WS-5: legal texts are readable before sign-up; the sign-up flow itself
  { method: 'GET', url: '/v1/legal/current', scope: 'public' },
  { method: 'GET', url: '/v1/legal/documents/:id', scope: 'public' },
  { method: 'GET', url: '/v1/signup/config', scope: 'public' },
  { method: 'POST', url: '/v1/signup', scope: 'public' },
  { method: 'POST', url: '/v1/signup/resend', scope: 'public' },
  { method: 'POST', url: '/v1/signup/verify', scope: 'public' },

  // --- platform -------------------------------------------------------------
  { method: 'POST', url: '/v1/platform/organizations', scope: 'platform', platform: { role: 'admin' } },
  { method: 'GET', url: '/v1/platform/legal-documents', scope: 'platform' },
  { method: 'POST', url: '/v1/platform/legal-documents', scope: 'platform', platform: { staffOnly: true, role: 'admin' } },
  { method: 'GET', url: '/v1/platform/signups', scope: 'platform' },
  { method: 'GET', url: '/v1/platform/signups/metrics', scope: 'platform' },
  { method: 'POST', url: '/v1/platform/signups/:id/release', scope: 'platform', platform: { staffOnly: true } },
  { method: 'POST', url: '/v1/platform/signups/:id/reject', scope: 'platform', platform: { staffOnly: true } },
  { method: 'POST', url: '/v1/platform/signups/maintenance', scope: 'platform' },
  { method: 'GET', url: '/v1/platform/disposable-domains', scope: 'platform' },
  { method: 'POST', url: '/v1/platform/disposable-domains', scope: 'platform', platform: { staffOnly: true } },
  { method: 'DELETE', url: '/v1/platform/disposable-domains/:domain', scope: 'platform', platform: { staffOnly: true } },
  // Platform staff (named accounts with MFA)
  { method: 'POST', url: '/v1/platform/auth/login', scope: 'public' },
  { method: 'POST', url: '/v1/platform/auth/mfa/verify', scope: 'public' },
  { method: 'GET', url: '/v1/platform/auth/me', scope: 'platform', platform: { staffOnly: true } },
  { method: 'POST', url: '/v1/platform/auth/logout', scope: 'platform', platform: { staffOnly: true } },
  { method: 'POST', url: '/v1/platform/auth/password/change', scope: 'platform', platform: { staffOnly: true } },
  { method: 'POST', url: '/v1/platform/auth/mfa/enroll', scope: 'platform', platform: { staffOnly: true } },
  { method: 'POST', url: '/v1/platform/auth/mfa/enroll/confirm', scope: 'platform', platform: { staffOnly: true } },
  { method: 'GET', url: '/v1/platform/staff', scope: 'platform', platform: { staffOnly: true, role: 'admin' } },
  { method: 'POST', url: '/v1/platform/staff', scope: 'platform', platform: { role: 'admin' } },
  { method: 'PATCH', url: '/v1/platform/staff/:id', scope: 'platform', platform: { staffOnly: true, role: 'admin' } },
  { method: 'POST', url: '/v1/platform/staff/:id/mfa/reset', scope: 'platform', platform: { staffOnly: true, role: 'admin' } },

  // --- tenant · own account (any signed-in user) ----------------------------
  E('GET', '/v1/auth/me', 'authenticated', () => ({ method: 'GET', url: '/v1/auth/me' })),
  E('GET', '/v1/auth/sessions', 'authenticated', () => ({ method: 'GET', url: '/v1/auth/sessions' })),
  E('DELETE', '/v1/auth/sessions/:id', 'authenticated', (_s, o) => ({ method: 'DELETE', url: `/v1/auth/sessions/${crypto.randomUUID()}`, headers: { 'x-other': o.id } })),
  E('GET', '/v1/notifications', 'authenticated', () => ({ method: 'GET', url: '/v1/notifications' })),
  E('PATCH', '/v1/notifications/:id/read', 'authenticated', () => ({ method: 'PATCH', url: `/v1/notifications/${crypto.randomUUID()}/read` })),
  E('POST', '/v1/auth/logout', 'authenticated', undefined, { sweep: false }),
  E('POST', '/v1/auth/password/change', 'authenticated', undefined, { sweep: false }),
  E('POST', '/v1/auth/mfa/enroll', 'authenticated', undefined, { sweep: false }),
  E('POST', '/v1/auth/mfa/enroll/confirm', 'authenticated', undefined, { sweep: false }),
  E('POST', '/v1/auth/mfa/disable', 'authenticated', undefined, { sweep: false }),
  E('POST', '/v1/auth/mfa/recovery-codes', 'authenticated', undefined, { sweep: false }),

  // --- tenant · organization ------------------------------------------------
  E('GET', '/v1/organization', ['organization.read'], () => ({ method: 'GET', url: '/v1/organization' })),
  E('PATCH', '/v1/organization', ['organization.manage'], (s) => ({ method: 'PATCH', url: '/v1/organization', payload: { name: `Clinic ${s.marker}` } })),
  E('GET', '/v1/sites', ['sites.read'], () => ({ method: 'GET', url: '/v1/sites' })),
  E('POST', '/v1/sites', ['sites.manage'], (s) => ({ method: 'POST', url: '/v1/sites', payload: { code: `H${Date.now().toString(36).slice(-6).toUpperCase()}`, name: `Harness ${s.marker}` } })),
  E('PATCH', '/v1/sites/:id', ['sites.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/sites/${o.siteId}`, payload: { name: 'pwned' } })),
  E('GET', '/v1/entitlements', ['entitlements.read'], () => ({ method: 'GET', url: '/v1/entitlements' })),

  // --- tenant · configuration (WS-3) ----------------------------------------
  E('GET', '/v1/config/catalog', ['config.read', 'config.manage'], () => ({ method: 'GET', url: '/v1/config/catalog' })),
  E('GET', '/v1/config', ['config.read', 'config.manage'], (_s, o) => ({ method: 'GET', url: `/v1/config?siteId=${o.siteId}` })),
  E('GET', '/v1/config/localization', ['organization.read'], () => ({ method: 'GET', url: '/v1/config/localization' })),
  E('GET', '/v1/config/:key/history', ['config.read', 'config.manage'], (_s, o) => ({ method: 'GET', url: `/v1/config/localization.locale/history?siteId=${o.siteId}` })),
  E('PUT', '/v1/config/:key', ['config.manage'], (_s, o) => ({ method: 'PUT', url: '/v1/config/localization.date_style', payload: { value: 'long', siteId: o.siteId } })),
  E('DELETE', '/v1/config/scheduled/:id', ['config.manage'], () => ({ method: 'DELETE', url: `/v1/config/scheduled/${crypto.randomUUID()}` })),

  // --- tenant · legal & onboarding (WS-5) -------------------------------------
  E('GET', '/v1/legal/status', 'authenticated', () => ({ method: 'GET', url: '/v1/legal/status' })),
  E('POST', '/v1/legal/accept', ['legal.accept'], () => ({ method: 'POST', url: '/v1/legal/accept', payload: { documentIds: [crypto.randomUUID()], locale: 'en' } })),
  E('GET', '/v1/legal/acceptances', ['legal.read'], () => ({ method: 'GET', url: '/v1/legal/acceptances' })),
  E('GET', '/v1/onboarding', ['organization.read'], () => ({ method: 'GET', url: '/v1/onboarding' })),
  E('POST', '/v1/onboarding/steps/:step/complete', ['organization.manage'], () => ({ method: 'POST', url: '/v1/onboarding/steps/account/complete' })),

  // --- tenant · users & roles -----------------------------------------------
  E('GET', '/v1/users', ['users.read', 'users.manage'], () => ({ method: 'GET', url: '/v1/users' })),
  E('GET', '/v1/users/:id', ['users.read', 'users.manage'], (_s, o) => ({ method: 'GET', url: `/v1/users/${o.admin.userId}` })),
  E('POST', '/v1/users', ['users.manage'], (s) => ({
    method: 'POST',
    url: '/v1/users',
    payload: { email: `h-${Date.now().toString(36)}-${s.marker.toLowerCase()}@example.test`, displayName: `H ${s.marker}`, roleIds: [s.roleIds.cashier] },
  })),
  E('PATCH', '/v1/users/:id', ['users.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/users/${o.staff.userId}`, payload: { displayName: 'pwned' } })),
  E('POST', '/v1/users/:id/mfa/reset', ['users.manage'], (_s, o) => ({ method: 'POST', url: `/v1/users/${o.admin.userId}/mfa/reset` })),
  E('POST', '/v1/users/:id/password/reset', ['users.manage'], (_s, o) => ({ method: 'POST', url: `/v1/users/${o.staff.userId}/password/reset` })),
  E('POST', '/v1/users/:id/unlock', ['users.manage'], (_s, o) => ({ method: 'POST', url: `/v1/users/${o.staff.userId}/unlock` })),
  E('DELETE', '/v1/users/:id/sessions', ['sessions.revoke'], (_s, o) => ({ method: 'DELETE', url: `/v1/users/${o.admin.userId}/sessions` })),
  E('GET', '/v1/roles/catalog', ['roles.read', 'roles.manage'], () => ({ method: 'GET', url: '/v1/roles/catalog' })),
  E('GET', '/v1/roles', ['roles.read', 'roles.manage', 'users.manage'], () => ({ method: 'GET', url: '/v1/roles' })),
  E('POST', '/v1/roles', ['roles.manage'], (s) => ({
    method: 'POST',
    url: '/v1/roles',
    payload: { key: `h_${Date.now().toString(36)}`, name: `Harness ${s.marker}`, permissions: ['sites.read'] },
  })),
  E('PATCH', '/v1/roles/:id', ['roles.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/roles/${o.roleIds.cashier}`, payload: { name: 'pwned' } })),
  E('DELETE', '/v1/roles/:id', ['roles.manage'], (_s, o) => ({ method: 'DELETE', url: `/v1/roles/${o.roleIds.cashier}` })),

  // --- tenant · audit & break-glass -----------------------------------------
  E('GET', '/v1/audit-events/export', ['audit.read'], () => ({ method: 'GET', url: '/v1/audit-events/export?category=change' })),
  E('GET', '/v1/audit-events', ['audit.read'], () => ({ method: 'GET', url: '/v1/audit-events?limit=200' }), {
    scrub: (json) => (Array.isArray(json) ? json.map((row) => { const { resourceId: _r, metadata: _m, ...rest } = row as Record<string, unknown>; return rest; }) : json),
  }),
  E('POST', '/v1/break-glass', ['breakglass.use'], () => ({ method: 'POST', url: '/v1/break-glass', payload: { reason: 'Harness sweep: unconscious patient, attending unreachable', minutes: 5 } })),
  E('GET', '/v1/break-glass/mine', ['breakglass.use'], () => ({ method: 'GET', url: '/v1/break-glass/mine' })),
  E('DELETE', '/v1/break-glass/mine', ['breakglass.use'], () => ({ method: 'DELETE', url: '/v1/break-glass/mine' })),
  E('GET', '/v1/break-glass', ['breakglass.review'], () => ({ method: 'GET', url: '/v1/break-glass' })),
  E('DELETE', '/v1/break-glass/:id', ['breakglass.review'], () => ({ method: 'DELETE', url: `/v1/break-glass/${crypto.randomUUID()}` })),
  // --- tenant · clinical core (Phase 2 MVP slice) ----------------------------
  // Requests name the OTHER tenant's records: the only correct answer is "not found".
  E('GET', '/v1/patients', ['patients.read', 'patients.read_limited'], (_s, o) => ({ method: 'GET', url: `/v1/patients?q=${encodeURIComponent(`Patient${o.marker}`)}` })),
  E('GET', '/v1/patients/rules', ['patients.write', 'patients.read'], () => ({ method: 'GET', url: '/v1/patients/rules' })),
  E('POST', '/v1/patients/duplicates', ['patients.write'], (_s, o) => ({ method: 'POST', url: '/v1/patients/duplicates', payload: { givenName: 'Pat', familyName: `Patient${o.marker}`, dateOfBirth: '1980-05-01', identifiers: [{ type: 'national_id', value: `NID-${o.marker}` }] } })),
  E('POST', '/v1/patients', ['patients.write'], (_s, o) => ({ method: 'POST', url: '/v1/patients', payload: { givenName: 'Sweep', familyName: `Copy${o.marker}`, sex: 'male', dateOfBirth: '1990-01-01', identifiers: [{ type: 'national_id', value: `NID-${o.marker}` }] } })),
  E('GET', '/v1/patients/:id', ['patients.read', 'patients.read_limited'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}` })),
  E('PATCH', '/v1/patients/:id', ['patients.write'], (_s, o) => ({ method: 'PATCH', url: `/v1/patients/${o.clinical.patientId}`, payload: { familyName: 'pwned', rowVersion: 1 } })),
  E('PUT', '/v1/patients/:id/identifiers', ['patients.write'], (_s, o) => ({ method: 'PUT', url: `/v1/patients/${o.clinical.patientId}/identifiers`, payload: { identifiers: [], rowVersion: 1 } })),
  E('GET', '/v1/patients/:id/allergies', ['clinical.read', 'prescriptions.read'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}/allergies?all=true` })),
  E('POST', '/v1/patients/:id/allergies', ['clinical.write', 'clinical.write_authorized_sections'], (_s, o) => ({ method: 'POST', url: `/v1/patients/${o.clinical.patientId}/allergies`, payload: { category: 'food', substance: 'Peanut' } })),
  E('PATCH', '/v1/patients/:id/allergies/:allergyId', ['clinical.write', 'clinical.write_authorized_sections'], (_s, o) => ({ method: 'PATCH', url: `/v1/patients/${o.clinical.patientId}/allergies/${o.clinical.allergyId}`, payload: { status: 'inactive' } })),
  E('POST', '/v1/patients/:id/allergy-status', ['clinical.write', 'clinical.write_authorized_sections'], (_s, o) => ({ method: 'POST', url: `/v1/patients/${o.clinical.patientId}/allergy-status`, payload: { status: 'no_known' } })),
  E('GET', '/v1/patients/:id/history', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}/history` })),
  E('POST', '/v1/patients/:id/history', ['clinical.write', 'clinical.write_authorized_sections'], (_s, o) => ({ method: 'POST', url: `/v1/patients/${o.clinical.patientId}/history`, payload: { kind: 'surgery', description: 'pwned' } })),
  E('PATCH', '/v1/patients/:id/history/:entryId', ['clinical.write', 'clinical.write_authorized_sections'], (_s, o) => ({ method: 'PATCH', url: `/v1/patients/${o.clinical.patientId}/history/${o.clinical.historyId}`, payload: { status: 'resolved' } })),
  E('GET', '/v1/patients/:id/encounters', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}/encounters` })),
  E('GET', '/v1/visits', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/visits?q=${encodeURIComponent(o.marker)}&period=all` })),
  E('GET', '/v1/visits/:id', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/visits/${o.clinical.encounterId}` })),
  E('GET', '/v1/patients/:id/vitals', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}/vitals` })),
  E('GET', '/v1/patients/:id/prescriptions', ['prescriptions.read', 'clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}/prescriptions` })),

  E('GET', '/v1/queue', ['queue.manage', 'clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/queue?siteId=${o.siteId}` })),
  E('POST', '/v1/queue', ['queue.manage'], (_s, o) => ({ method: 'POST', url: '/v1/queue', payload: { patientId: o.clinical.patientId, practitionerUserId: o.doctor.userId } })),
  E('POST', '/v1/queue/:id/call', ['queue.manage', 'clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/queue/${o.clinical.ticketId}/call` })),
  E('POST', '/v1/queue/:id/cancel', ['queue.manage'], (_s, o) => ({ method: 'POST', url: `/v1/queue/${o.clinical.ticketId}/cancel`, payload: { reason: 'pwned' } })),
  E('POST', '/v1/queue/:id/no-show', ['queue.manage'], (_s, o) => ({ method: 'POST', url: `/v1/queue/${o.clinical.ticketId}/no-show` })),

  E('GET', '/v1/encounters', ['clinical.read'], () => ({ method: 'GET', url: '/v1/encounters?mine=false' })),
  E('POST', '/v1/encounters', ['clinical.write', 'clinical.write_authorized_sections'], (_s, o) => ({ method: 'POST', url: '/v1/encounters', payload: { patientId: o.clinical.patientId, queueTicketId: o.clinical.ticketId, practitionerUserId: o.doctor.userId } })),
  E('GET', '/v1/encounters/:id', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/encounters/${o.clinical.encounterId}` })),
  E('PATCH', '/v1/encounters/:id', ['clinical.write', 'clinical.write_authorized_sections'], (_s, o) => ({ method: 'PATCH', url: `/v1/encounters/${o.clinical.encounterId}`, payload: { chiefComplaint: 'pwned', rowVersion: 99 } })),
  E('POST', '/v1/encounters/:id/take-over', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/take-over` })),
  E('POST', '/v1/encounters/:id/allergies-reviewed', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/allergies-reviewed` })),
  E('POST', '/v1/encounters/:id/vitals', ['vitals.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/vitals`, payload: { readings: [{ kind: 'heart_rate', value: 80 }] } })),
  E('POST', '/v1/encounters/:id/vitals/:panelId/entered-in-error', ['vitals.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/vitals/${o.clinical.panelId}/entered-in-error` })),
  E('POST', '/v1/encounters/:id/diagnoses', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/diagnoses`, payload: { codeId: o.clinical.diagnosisCodeId } })),
  E('PATCH', '/v1/encounters/:id/diagnoses/:dxId', ['clinical.write'], (_s, o) => ({ method: 'PATCH', url: `/v1/encounters/${o.clinical.encounterId}/diagnoses/${o.clinical.diagnosisId}`, payload: { certainty: 'provisional' } })),
  E('DELETE', '/v1/encounters/:id/diagnoses/:dxId', ['clinical.write'], (_s, o) => ({ method: 'DELETE', url: `/v1/encounters/${o.clinical.encounterId}/diagnoses/${o.clinical.diagnosisId}` })),
  E('POST', '/v1/encounters/:id/procedures', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/procedures`, payload: { display: 'pwned' } })),
  E('DELETE', '/v1/encounters/:id/procedures/:procId', ['clinical.write'], (_s, o) => ({ method: 'DELETE', url: `/v1/encounters/${o.clinical.encounterId}/procedures/${o.clinical.procedureId}` })),
  E('POST', '/v1/encounters/:id/finalize', ['clinical.finalize'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/finalize`, payload: { rowVersion: 1 } })),
  E('POST', '/v1/encounters/:id/corrections', ['clinical.amend'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.signedEncounterId}/corrections`, payload: { reason: 'pwned', rowVersion: 1, changes: { chiefComplaint: 'pwned' } } })),
  E('POST', '/v1/encounters/:id/addenda', ['clinical.amend', 'clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.signedEncounterId}/addenda`, payload: { text: 'pwned' } })),
  E('POST', '/v1/encounters/:id/close', ['clinical.finalize'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.signedEncounterId}/close` })),
  E('POST', '/v1/encounters/:id/cancel', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/cancel`, payload: { reason: 'pwned' } })),
  E('GET', '/v1/encounters/:id/summary', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/encounters/${o.clinical.signedEncounterId}/summary` })),

  E('POST', '/v1/encounters/:id/prescriptions', ['prescriptions.create'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/prescriptions`, payload: { items: [] } })),
  E('POST', '/v1/encounters/:id/supplementary-prescriptions', ['prescriptions.create'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.encounterId}/supplementary-prescriptions`, payload: { reason: 'pwned pwned pwned', items: [] } })),
  E('GET', '/v1/prescriptions/:id', ['prescriptions.read', 'clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/prescriptions/${o.clinical.prescriptionId}` })),
  E('PUT', '/v1/prescriptions/:id/items', ['prescriptions.create'], (_s, o) => ({ method: 'PUT', url: `/v1/prescriptions/${o.clinical.prescriptionId}/items`, payload: { items: [], rowVersion: 1 } })),
  E('PATCH', '/v1/prescriptions/:id', ['prescriptions.create'], (_s, o) => ({ method: 'PATCH', url: `/v1/prescriptions/${o.clinical.prescriptionId}`, payload: { note: 'pwned', rowVersion: 1 } })),
  E('GET', '/v1/prescriptions/:id/allergy-check', ['prescriptions.create'], (_s, o) => ({ method: 'GET', url: `/v1/prescriptions/${o.clinical.prescriptionId}/allergy-check` })),
  E('POST', '/v1/prescriptions/:id/finalize', ['prescriptions.create'], (_s, o) => ({ method: 'POST', url: `/v1/prescriptions/${o.clinical.prescriptionId}/finalize`, payload: { allergiesReviewed: true, overrideReason: 'pwned', rowVersion: 1 } })),
  E('POST', '/v1/prescriptions/:id/cancel', ['prescriptions.create'], (_s, o) => ({ method: 'POST', url: `/v1/prescriptions/${o.clinical.prescriptionId}/cancel`, payload: { reason: 'pwned' } })),
  E('GET', '/v1/prescriptions/:id/print', ['prescriptions.read', 'clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/prescriptions/${o.clinical.prescriptionId}/print` })),

  E('GET', '/v1/medications', ['prescriptions.create', 'pharmacy.read', 'pharmacy.catalog'], (_s, o) => ({ method: 'GET', url: `/v1/medications?q=${encodeURIComponent(o.marker)}&all=true` })),
  E('POST', '/v1/medications', ['pharmacy.catalog'], () => ({ method: 'POST', url: '/v1/medications', payload: { name: `Sweep ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` } })),
  E('PATCH', '/v1/medications/:id', ['pharmacy.catalog'], (_s, o) => ({ method: 'PATCH', url: `/v1/medications/${o.clinical.medicationId}`, payload: { active: false } })),
  E('GET', '/v1/code-systems', ['config.manage', 'clinical.read', 'clinical.write'], () => ({ method: 'GET', url: '/v1/code-systems' })),
  E('GET', '/v1/code-systems/bundled', ['config.manage', 'clinical.read', 'clinical.write'], () => ({ method: 'GET', url: '/v1/code-systems/bundled' })),
  E('POST', '/v1/code-systems', ['config.manage'], () => ({ method: 'POST', url: '/v1/code-systems', payload: { kind: 'diagnosis', key: `sweep-${Date.now().toString(36)}`, name: 'Sweep', version: '1' } })),
  E('POST', '/v1/code-systems/:id/codes', ['config.manage'], (_s, o) => ({ method: 'POST', url: `/v1/code-systems/${o.clinical.diagnosisSystemId}/codes`, payload: { rows: [{ code: 'X99', display: 'pwned' }] } })),
  E('PATCH', '/v1/code-systems/:id', ['config.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/code-systems/${o.clinical.diagnosisSystemId}`, payload: { active: false } })),
  E('GET', '/v1/codes', ['clinical.read', 'clinical.write'], (_s, o) => ({ method: 'GET', url: `/v1/codes?kind=diagnosis&q=${encodeURIComponent(o.marker)}` })),
  E('GET', '/v1/codes/favourites', ['clinical.write'], () => ({ method: 'GET', url: '/v1/codes/favourites?kind=diagnosis' })),
  E('PUT', '/v1/codes/favourites/:codeId', ['clinical.write'], (_s, o) => ({ method: 'PUT', url: `/v1/codes/favourites/${o.clinical.diagnosisCodeId}` })),
  E('DELETE', '/v1/codes/favourites/:codeId', ['clinical.write'], (_s, o) => ({ method: 'DELETE', url: `/v1/codes/favourites/${o.clinical.diagnosisCodeId}` })),
  E('GET', '/v1/practitioners', ['users.read', 'clinical.read', 'queue.manage'], () => ({ method: 'GET', url: '/v1/practitioners' })),
  E('PUT', '/v1/practitioners/:userId', ['users.manage'], (_s, o) => ({ method: 'PUT', url: `/v1/practitioners/${o.doctor.userId}`, payload: { profession: 'other' } })),

  // --- tenant · tests, orders and results (0017) ---------------------------
  // Requests name the OTHER tenant's tests, labs, orders and reports: only "not found" is correct.
  E('GET', '/v1/diagnostic-tests', ['clinical.read', 'config.manage'], () => ({ method: 'GET', url: '/v1/diagnostic-tests?all=true' })),
  E('GET', '/v1/diagnostic-tests/:id', ['clinical.read', 'config.manage'], (_s, o) => ({ method: 'GET', url: `/v1/diagnostic-tests/${o.orders.testId}` })),
  E('POST', '/v1/diagnostic-tests', ['config.manage'], () => ({ method: 'POST', url: '/v1/diagnostic-tests', payload: { code: `SW-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: 'Sweep test', category: 'laboratory' } })),
  // The sweep only counts (dryRun): it must not fill the harness clinics' catalogs.
  E('POST', '/v1/diagnostic-tests/samples', ['config.manage'], () => ({ method: 'POST', url: '/v1/diagnostic-tests/samples?dryRun=true', payload: { labs: true } })),
  E('PATCH', '/v1/diagnostic-tests/:id', ['config.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/diagnostic-tests/${o.orders.testId}`, payload: { name: 'pwned' } })),
  E('GET', '/v1/partner-labs', ['clinical.read', 'config.manage'], () => ({ method: 'GET', url: '/v1/partner-labs?all=true' })),
  E('POST', '/v1/partner-labs', ['config.manage'], () => ({ method: 'POST', url: '/v1/partner-labs', payload: { name: `Sweep lab ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` } })),
  E('PATCH', '/v1/partner-labs/:id', ['config.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/partner-labs/${o.orders.labId}`, payload: { name: 'pwned' } })),
  E('GET', '/v1/loinc/lab-orders', ['config.manage', 'clinical.read'], () => ({ method: 'GET', url: '/v1/loinc/lab-orders?q=hemoglobin' })),
  E('POST', '/v1/encounters/:id/orders', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/encounters/${o.clinical.signedEncounterId}/orders`, payload: { testIds: [o.orders.testId] } })),
  E('GET', '/v1/encounters/:id/orders', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/encounters/${o.clinical.signedEncounterId}/orders` })),
  E('GET', '/v1/orders', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/orders?q=${encodeURIComponent(o.marker)}` })),
  E('GET', '/v1/orders/:id', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/orders/${o.orders.resultedOrderId}` })),
  E('POST', '/v1/orders/:id/start', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/orders/${o.orders.orderId}/start` })),
  E('POST', '/v1/orders/:id/results', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/orders/${o.orders.orderId}/results`, payload: { lines: [{ analyteId: o.orders.analyteId, valueNumeric: 1 }] } })),
  E('POST', '/v1/orders/:id/cancel', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/orders/${o.orders.orderId}/cancel`, payload: { reason: 'pwned pwned' } })),
  E('POST', '/v1/orders/:id/acknowledge', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/orders/${o.orders.resultedOrderId}/acknowledge` })),
  E('POST', '/v1/orders/:id/attachments', ['clinical.write'], (_s, o) => ({ method: 'POST', url: `/v1/orders/${o.orders.orderId}/attachments?fileName=pwned.pdf`, headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from(`%PDF-1.4\n% sweep ${randomUUID()}\n%%EOF\n`) })),
  E('GET', '/v1/orders/:id/attachments/:attachmentId', ['clinical.read'], (_s, o) => ({ method: 'GET', url: `/v1/orders/${o.orders.resultedOrderId}/attachments/${o.orders.attachmentId}` })),

  // --- tenant · billing (cashier MVP slice) --------------------------------
  // Requests name the OTHER tenant's invoices, payments, services: only "not found" is correct.
  E('GET', '/v1/billing/services', ['config.manage', 'billing.invoice.read', 'billing.invoice.create'], () => ({ method: 'GET', url: '/v1/billing/services?all=true' })),
  E('POST', '/v1/billing/services', ['config.manage'], () => ({ method: 'POST', url: '/v1/billing/services', payload: { code: `SW-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: 'Sweep service' } })),
  E('PATCH', '/v1/billing/services/:id', ['config.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/billing/services/${o.billing.serviceId}`, payload: { name: 'pwned' } })),
  E('GET', '/v1/billing/medication-prices', ['config.manage', 'pharmacy.catalog', 'billing.invoice.read'], () => ({ method: 'GET', url: '/v1/billing/medication-prices' })),
  E('PATCH', '/v1/billing/medications/:id/tax', ['config.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/billing/medications/${o.clinical.medicationId}/tax`, payload: { taxKey: null } })),
  E('GET', '/v1/billing/tariffs', ['config.manage', 'billing.invoice.read'], (_s, o) => ({ method: 'GET', url: `/v1/billing/tariffs?itemKind=service&itemId=${o.billing.serviceId}` })),
  E('POST', '/v1/billing/tariffs', ['config.manage'], (_s, o) => ({ method: 'POST', url: '/v1/billing/tariffs', payload: { itemKind: 'service', itemId: o.billing.serviceId, priceMinor: 1 } })),
  E('GET', '/v1/billing/worklist', ['billing.invoice.create'], () => ({ method: 'GET', url: '/v1/billing/worklist' })),
  E('GET', '/v1/billing/options', ['billing.invoice.read', 'billing.payment.record', 'config.manage'], () => ({ method: 'GET', url: '/v1/billing/options' })),
  E('GET', '/v1/invoices', ['billing.invoice.read'], (_s, o) => ({ method: 'GET', url: `/v1/invoices?patientId=${o.clinical.patientId}` })),
  E('POST', '/v1/invoices', ['billing.invoice.create'], (_s, o) => ({ method: 'POST', url: '/v1/invoices', payload: { encounterId: o.clinical.signedEncounterId } })),
  E('GET', '/v1/invoices/:id', ['billing.invoice.read'], (_s, o) => ({ method: 'GET', url: `/v1/invoices/${o.billing.invoiceId}` })),
  E('GET', '/v1/invoices/:id/print', ['billing.invoice.read'], (_s, o) => ({ method: 'GET', url: `/v1/invoices/${o.billing.invoiceId}/print` })),
  E('POST', '/v1/invoices/:id/regenerate', ['billing.invoice.create'], (_s, o) => ({ method: 'POST', url: `/v1/invoices/${o.billing.draftInvoiceId}/regenerate`, payload: { rowVersion: 1 } })),
  E('POST', '/v1/invoices/:id/lines', ['billing.invoice.create'], (_s, o) => ({ method: 'POST', url: `/v1/invoices/${o.billing.draftInvoiceId}/lines`, payload: { serviceId: o.billing.serviceId } })),
  E('PATCH', '/v1/invoices/:id/lines/:lineId', ['billing.invoice.create'], (_s, o) => ({ method: 'PATCH', url: `/v1/invoices/${o.billing.draftInvoiceId}/lines/${o.billing.lineId}`, payload: { quantity: 9, rowVersion: 1 } })),
  E('DELETE', '/v1/invoices/:id/lines/:lineId', ['billing.invoice.create'], (_s, o) => ({ method: 'DELETE', url: `/v1/invoices/${o.billing.draftInvoiceId}/lines/${o.billing.lineId}?rowVersion=1` })),
  E('POST', '/v1/invoices/:id/lines/:lineId/price-exception', ['billing.void_refund.authorize'], (_s, o) => ({ method: 'POST', url: `/v1/invoices/${o.billing.draftInvoiceId}/lines/${o.billing.lineId}/price-exception`, payload: { unitPriceMinor: 0, reason: 'pwned', rowVersion: 1 } })),
  E('POST', '/v1/invoices/:id/finalize', ['billing.invoice.create'], (_s, o) => ({ method: 'POST', url: `/v1/invoices/${o.billing.draftInvoiceId}/finalize`, payload: { rowVersion: 1 } })),
  E('POST', '/v1/invoices/:id/void', ['billing.void_refund.authorize'], (_s, o) => ({ method: 'POST', url: `/v1/invoices/${o.billing.invoiceId}/void`, payload: { reason: 'pwned' } })),
  E('POST', '/v1/invoices/:id/payments', ['billing.payment.record'], (_s, o) => ({ method: 'POST', url: `/v1/invoices/${o.billing.invoiceId}/payments`, payload: { amountMinor: 1, method: 'cash', idempotencyKey: `sweep-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}` } })),
  E('POST', '/v1/payments/:id/refund', ['billing.void_refund.authorize'], (_s, o) => ({ method: 'POST', url: `/v1/payments/${o.billing.paymentId}/refund`, payload: { amountMinor: 1, reason: 'pwned', idempotencyKey: `sweep-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}` } })),
  E('GET', '/v1/payments/:id/receipt', ['billing.invoice.read', 'billing.payment.record'], (_s, o) => ({ method: 'GET', url: `/v1/payments/${o.billing.paymentId}/receipt` })),
  E('GET', '/v1/billing/closing/preview', ['billing.closing'], () => ({ method: 'GET', url: '/v1/billing/closing/preview' })),
  E('POST', '/v1/billing/closings', ['billing.closing'], () => ({ method: 'POST', url: '/v1/billing/closings', payload: { declared: {} } })),
  E('GET', '/v1/billing/closings', ['billing.closing', 'reports.full'], () => ({ method: 'GET', url: '/v1/billing/closings' })),
  E('GET', '/v1/billing/closings/:id', ['billing.closing', 'reports.full'], (_s, o) => ({ method: 'GET', url: `/v1/billing/closings/${o.billing.closingId}` })),

  // --- tenant · payers, guarantors, split billing, claims (0011) -------------------
  E('GET', '/v1/billing/payers', ['config.manage', 'billing.invoice.read', 'patients.read', 'patients.write'], () => ({ method: 'GET', url: '/v1/billing/payers?all=true' })),
  E('GET', '/v1/billing/price-lists', ['config.manage', 'billing.invoice.read'], () => ({ method: 'GET', url: '/v1/billing/price-lists' })),
  E('GET', '/v1/billing/payers/:id', ['config.manage', 'billing.invoice.read', 'patients.read', 'patients.write'], (_s, o) => ({ method: 'GET', url: `/v1/billing/payers/${o.payers.payerId}` })),
  E('POST', '/v1/billing/payers', ['config.manage'], () => ({ method: 'POST', url: '/v1/billing/payers', payload: { code: `SW-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: 'Sweep payer', kind: 'other' } })),
  E('PATCH', '/v1/billing/payers/:id', ['config.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/billing/payers/${o.payers.payerId}`, payload: { name: 'pwned' } })),
  E('POST', '/v1/billing/payers/:id/contracts', ['config.manage'], (_s, o) => ({ method: 'POST', url: `/v1/billing/payers/${o.payers.payerId}/contracts`, payload: { validFrom: '2099-01-01', covered: ['other'] } })),
  E('PATCH', '/v1/billing/payer-contracts/:id', ['config.manage'], (_s, o) => ({ method: 'PATCH', url: `/v1/billing/payer-contracts/${o.payers.contractId}`, payload: { validTo: '2020-01-01' } })),
  E('GET', '/v1/patients/:id/payers', ['patients.read', 'billing.invoice.read'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.payers.patientId}/payers` })),
  E('POST', '/v1/patients/:id/payers', ['patients.write', 'billing.invoice.create'], (_s, o) => ({ method: 'POST', url: `/v1/patients/${o.payers.patientId}/payers`, payload: { payerId: o.payers.payerId, memberId: 'PWN-1', validFrom: '2020-01-01' } })),
  E('PATCH', '/v1/patient-payers/:id', ['patients.write', 'billing.invoice.create'], (_s, o) => ({ method: 'PATCH', url: `/v1/patient-payers/${o.payers.enrolmentId}`, payload: { active: false } })),
  E('PUT', '/v1/invoices/:id/payer', ['billing.invoice.create'], (_s, o) => ({ method: 'PUT', url: `/v1/invoices/${o.payers.draftInvoiceId}/payer`, payload: { patientPayerId: null, rowVersion: 1 } })),
  E('POST', '/v1/invoices/:id/allocate', ['billing.invoice.create'], (_s, o) => ({ method: 'POST', url: `/v1/invoices/${o.payers.draftInvoiceId}/allocate`, payload: { rowVersion: 1 } })),
  E('PUT', '/v1/invoices/:id/lines/:lineId/payer', ['billing.invoice.create'], (_s, o) => ({ method: 'PUT', url: `/v1/invoices/${o.payers.draftInvoiceId}/lines/${o.payers.draftLineId}/payer`, payload: { payer: 'patient', reason: 'pwned', rowVersion: 1 } })),
  E('GET', '/v1/billing/claims', ['billing.invoice.read', 'reports.full'], (_s, o) => ({ method: 'GET', url: `/v1/billing/claims?payerId=${o.payers.payerId}` })),
  E('GET', '/v1/billing/receivables', ['billing.invoice.read', 'reports.full'], () => ({ method: 'GET', url: '/v1/billing/receivables' })),
  E('GET', '/v1/billing/claims/:id', ['billing.invoice.read', 'reports.full'], (_s, o) => ({ method: 'GET', url: `/v1/billing/claims/${o.payers.claimId}` })),
  E('GET', '/v1/billing/claims/:id/pack', ['billing.invoice.create'], (_s, o) => ({ method: 'GET', url: `/v1/billing/claims/${o.payers.claimId}/pack` })),
  E('POST', '/v1/billing/claims/:id/submit', ['billing.invoice.create'], (_s, o) => ({ method: 'POST', url: `/v1/billing/claims/${o.payers.claimId}/submit`, payload: { submittedOn: '2026-01-01', reference: 'pwned' } })),
  E('POST', '/v1/billing/claims/:id/write-off', ['billing.void_refund.authorize'], (_s, o) => ({ method: 'POST', url: `/v1/billing/claims/${o.payers.claimId}/write-off`, payload: { reason: 'pwned' } })),

  // --- tenant · pharmacy & stock (MVP slice) --------------------------------------
  E('GET', '/v1/pharmacy/settings', ['pharmacy.read'], () => ({ method: 'GET', url: '/v1/pharmacy/settings' })),
  E('GET', '/v1/pharmacy/stock', ['pharmacy.read'], () => ({ method: 'GET', url: '/v1/pharmacy/stock?filter=all' })),
  E('GET', '/v1/pharmacy/alerts', ['pharmacy.read'], () => ({ method: 'GET', url: '/v1/pharmacy/alerts' })),
  E('GET', '/v1/pharmacy/batches', ['pharmacy.read'], (_s, o) => ({ method: 'GET', url: `/v1/pharmacy/batches?medicationId=${o.pharmacy.medicationId}` })),
  E('GET', '/v1/pharmacy/stock/:medicationId', ['pharmacy.read'], (_s, o) => ({ method: 'GET', url: `/v1/pharmacy/stock/${o.pharmacy.medicationId}?batchId=${o.pharmacy.batchId}` })),
  E('POST', '/v1/pharmacy/receipts', ['pharmacy.stock'], (_s, o) => ({ method: 'POST', url: '/v1/pharmacy/receipts', payload: { requestId: randomUUID(), supplierName: 'pwned', receivedOn: '2026-01-01', lines: [{ medicationId: o.pharmacy.medicationId, batchNo: 'PWN-1', expiryDate: '2030-01-01', quantity: 1, totalCostMinor: 0 }] } })),
  E('GET', '/v1/pharmacy/receipts', ['pharmacy.read'], () => ({ method: 'GET', url: '/v1/pharmacy/receipts' })),
  E('GET', '/v1/pharmacy/receipts/:id', ['pharmacy.read'], (_s, o) => ({ method: 'GET', url: `/v1/pharmacy/receipts/${o.pharmacy.receiptId}` })),
  E('POST', '/v1/pharmacy/adjustments', ['pharmacy.stock'], (_s, o) => ({ method: 'POST', url: '/v1/pharmacy/adjustments', payload: { requestId: randomUUID(), kind: 'adjustment', reason: 'pwned', lines: [{ batchId: o.pharmacy.batchId, systemQuantity: 94, quantity: -1 }] } })),
  E('GET', '/v1/pharmacy/adjustments', ['pharmacy.read'], () => ({ method: 'GET', url: '/v1/pharmacy/adjustments' })),
  E('GET', '/v1/pharmacy/adjustments/:id', ['pharmacy.read'], (_s, o) => ({ method: 'GET', url: `/v1/pharmacy/adjustments/${o.pharmacy.adjustmentId}` })),
  E('GET', '/v1/pharmacy/worklist', ['pharmacy.read'], () => ({ method: 'GET', url: '/v1/pharmacy/worklist' })),
  E('GET', '/v1/pharmacy/prescriptions/:id', ['pharmacy.read'], (_s, o) => ({ method: 'GET', url: `/v1/pharmacy/prescriptions/${o.pharmacy.prescriptionId}` })),
  E('POST', '/v1/pharmacy/prescriptions/:id/dispense', ['pharmacy.dispense'], (_s, o) => ({ method: 'POST', url: `/v1/pharmacy/prescriptions/${o.pharmacy.prescriptionId}/dispense`, payload: { requestId: randomUUID(), allergiesReviewed: true, lines: [{ prescriptionItemId: o.pharmacy.prescriptionItemId, batchId: o.pharmacy.batchId, quantity: 1 }] } })),
  E('GET', '/v1/pharmacy/dispenses/:id/label', ['pharmacy.read'], (_s, o) => ({ method: 'GET', url: `/v1/pharmacy/dispenses/${o.pharmacy.dispenseId}/label` })),

  // --- tenant · dashboard & core reports (0012) -------------------------------------
  // Figures of the caller's own tenant only; a foreign site is "not found".
  E('GET', '/v1/dashboard', 'authenticated', () => ({ method: 'GET', url: '/v1/dashboard' })),
  E('GET', '/v1/reports', REPORT_PERMS, () => ({ method: 'GET', url: '/v1/reports' })),
  E('GET', '/v1/reports/:key', REPORT_PERMS, () => ({ method: 'GET', url: '/v1/reports/revenue' })),
  E('GET', '/v1/reports/:key/export', REPORT_PERMS, (_s, o) => ({ method: 'GET', url: `/v1/reports/payments/export?format=csv&siteId=${o.siteId}` })),

  // --- tenant · document templates (FR-ADM-011) -----------------------------------------
  E('GET', '/v1/document-templates', 'authenticated', (_s, o) => ({ method: 'GET', url: `/v1/document-templates?siteId=${o.siteId}` })),

  // --- tenant · consent (0013) ---------------------------------------------------------
  // ---- full data export (FR-PLT-015): the archive holds the caller's clinic only (scanned for B's ids by the sweep).
  E('GET', '/v1/data-export', ['data.export'], () => ({ method: 'GET', url: '/v1/data-export' })),
  E('POST', '/v1/data-export', ['data.export'], () => ({ method: 'POST', url: '/v1/data-export?format=jsonl' })),
  // ---- master data import (FR-ADM-016): the file is the body; a commit creates in the caller's own clinic.
  E('GET', '/v1/imports', IMPORTERS, () => ({ method: 'GET', url: '/v1/imports' })),
  E('GET', '/v1/imports/:entity/template', IMPORTERS, () => ({ method: 'GET', url: '/v1/imports/payers/template?format=xlsx' })),
  E('POST', '/v1/imports/:entity/check', IMPORTERS, () => ({ method: 'POST', url: '/v1/imports/payers/check?fileName=payers.csv', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from(`code,name,kind\r\nH${Date.now().toString(36)},Sweep payer,insurer\r\n`) })),
  E('POST', '/v1/imports/:entity', IMPORTERS, () => {
    const file = Buffer.from(`code,name,kind\r\nH${randomUUID().slice(0, 8)},Sweep payer,insurer\r\n`);
    return { method: 'POST', url: `/v1/imports/payers?fileName=payers.csv&sha256=${createHash('sha256').update(file).digest('hex')}`, headers: { 'content-type': 'application/octet-stream' }, payload: file };
  }),
  E('GET', '/v1/consent-forms', ['patients.read', 'patients.read_limited', 'patients.write', 'config.manage'], () => ({ method: 'GET', url: '/v1/consent-forms' })),
  E('GET', '/v1/consent-forms/:id', ['patients.read', 'patients.read_limited', 'patients.write', 'config.manage'], (_s, o) => ({ method: 'GET', url: `/v1/consent-forms/${o.consents.formId}` })),
  E('POST', '/v1/consent-forms', ['config.manage'], () => ({ method: 'POST', url: '/v1/consent-forms', payload: { kind: 'communication', title: 'Contact', body: 'We may contact you about your care.' } })),
  E('GET', '/v1/patients/:id/consents', ['patients.read', 'patients.read_limited', 'patients.write'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}/consents` })),
  E('POST', '/v1/patients/:id/consents', ['patients.write'], (_s, o) => ({ method: 'POST', url: `/v1/patients/${o.clinical.patientId}/consents`, payload: { kind: 'data_processing', decision: 'withdrawn', method: 'verbal', signedBy: 'patient' } })),
  E('GET', '/v1/patients/:id/consents/print', ['patients.write'], (_s, o) => ({ method: 'GET', url: `/v1/patients/${o.clinical.patientId}/consents/print?kind=data_processing` })),

  // --- tenant · schedules & appointments (MVP slice) --------------------------------
  E('GET', '/v1/schedules', ['appointments.read', 'config.manage', 'appointments.own_schedule'], (_s, o) => ({ method: 'GET', url: `/v1/schedules?practitionerUserId=${o.doctor.userId}` })),
  E('POST', '/v1/schedules/sessions', ['config.manage', 'appointments.own_schedule'], (_s, o) => ({ method: 'POST', url: '/v1/schedules/sessions', payload: { practitionerUserId: o.doctor.userId, onDate: new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10), startTime: '21:30', endTime: '22:30', slotMinutes: 15 } })),
  E('PATCH', '/v1/schedules/sessions/:id', ['config.manage', 'appointments.own_schedule'], (_s, o) => ({ method: 'PATCH', url: `/v1/schedules/sessions/${o.appointments.sessionIds[0]}`, payload: { note: 'pwned' } })),
  E('POST', '/v1/schedules/blocks', ['config.manage', 'appointments.manage', 'appointments.own_schedule'], (_s, o) => ({ method: 'POST', url: '/v1/schedules/blocks', payload: { practitionerUserId: o.doctor.userId, fromDate: '2030-01-01', toDate: '2030-01-02', reason: 'pwned' } })),
  E('POST', '/v1/schedules/blocks/:id/cancel', ['config.manage', 'appointments.manage', 'appointments.own_schedule'], (_s, o) => ({ method: 'POST', url: `/v1/schedules/blocks/${o.appointments.blockId}/cancel` })),
  E('GET', '/v1/appointments/slots', ['appointments.read'], (_s, o) => ({ method: 'GET', url: `/v1/appointments/slots?practitionerUserId=${o.doctor.userId}&days=3` })),
  E('GET', '/v1/appointments', ['appointments.read'], (_s, o) => ({ method: 'GET', url: `/v1/appointments?patientId=${o.clinical.patientId}` })),
  E('POST', '/v1/appointments', ['appointments.manage'], (_s, o) => ({ method: 'POST', url: '/v1/appointments', payload: { patientId: o.clinical.patientId, practitionerUserId: o.doctor.userId, startsAt: o.appointments.appointmentStartsAt } })),
  E('GET', '/v1/appointments/:id', ['appointments.read'], (_s, o) => ({ method: 'GET', url: `/v1/appointments/${o.appointments.appointmentId}` })),
  E('POST', '/v1/appointments/:id/reschedule', ['appointments.manage'], (_s, o) => ({ method: 'POST', url: `/v1/appointments/${o.appointments.appointmentId}/reschedule`, payload: { startsAt: o.appointments.appointmentStartsAt, reason: 'pwned', rowVersion: 1 } })),
  E('POST', '/v1/appointments/:id/reason', ['appointments.manage'], (_s, o) => ({ method: 'POST', url: `/v1/appointments/${o.appointments.appointmentId}/reason`, payload: { reason: 'pwned', rowVersion: 1 } })),
  E('POST', '/v1/appointments/:id/confirm', ['appointments.manage'], (_s, o) => ({ method: 'POST', url: `/v1/appointments/${o.appointments.appointmentId}/confirm`, payload: { rowVersion: 1 } })),
  E('POST', '/v1/appointments/:id/cancel', ['appointments.manage'], (_s, o) => ({ method: 'POST', url: `/v1/appointments/${o.appointments.appointmentId}/cancel`, payload: { reason: 'pwned', rowVersion: 1 } })),
  E('POST', '/v1/appointments/:id/no-show', ['appointments.manage', 'queue.manage'], (_s, o) => ({ method: 'POST', url: `/v1/appointments/${o.appointments.appointmentId}/no-show`, payload: { rowVersion: 1 } })),
  E('POST', '/v1/appointments/:id/check-in', ['appointments.manage', 'queue.manage'], (_s, o) => ({ method: 'POST', url: `/v1/appointments/${o.appointments.appointmentId}/check-in`, payload: { rowVersion: 1 } })),
];
