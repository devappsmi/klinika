/**
 * What the Clinic Administrator role template held until 15 Nov 2026 (it holds the whole catalog now; migration 0015).
 * Two uses: the state of a clinic that was provisioned before that migration (admin-all-permissions.spec.ts), and the
 * cross-role sweep (cross-tenant.spec.ts), which keeps choosing the cashier, the pharmacist and the practitioner for the
 * routes the administrator used not to hold, so those roles' sessions stay covered.
 */
export const LEGACY_ADMIN_PERMISSIONS: ReadonlySet<string> = new Set([
  'organization.read', 'sites.read', 'organization.manage', 'sites.manage', 'entitlements.read', 'config.read', 'config.manage',
  'users.read', 'users.manage', 'roles.read', 'roles.manage', 'sessions.revoke', 'audit.read', 'breakglass.review', 'legal.read', 'legal.accept',
  'patients.read', 'patients.write', 'appointments.read', 'appointments.manage', 'queue.manage',
  'pharmacy.catalog', 'billing.invoice.create', 'billing.invoice.read', 'billing.void_refund.authorize', 'reports.full', 'data.export',
]);
