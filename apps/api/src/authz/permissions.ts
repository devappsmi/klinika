/**
 * Permission catalog and role templates (BRD v1.2 §3.1 RBAC matrix, carried into v1.3) — except the Clinic Administrator,
 * which holds the whole catalog by decision of the PO (15 Nov 2026); the BRD matrix has not been amended.
 *
 * Permissions are stable string codes `<resource>.<action>`. The catalog is the single
 * source of truth: a permission not listed here cannot be granted (validated on write)
 * and `@RequirePermission()` only accepts catalog members (typed).
 *
 * Phase 2/3 permissions are declared now so role templates are complete at provisioning
 * and clinics never have to "upgrade" their roles when clinical modules arrive.
 */
export const PERMISSIONS = [
  // Organization & configuration (WS-1/WS-3)
  'organization.read',
  'organization.manage',
  'sites.read',
  'sites.manage',
  'entitlements.read',
  'config.read',
  'config.manage',
  // Identity & access (WS-2)
  'users.read',
  'users.manage',
  'roles.read',
  'roles.manage',
  'sessions.revoke',
  // Audit & compliance (WS-4)
  'audit.read',
  'breakglass.use',
  'breakglass.review',
  // Legal — ToS/DPA acceptance on behalf of the clinic (WS-5, ticket hpj)
  'legal.read',
  'legal.accept',
  // Phase 2 — patients, scheduling, clinical, prescriptions
  'patients.read',
  'patients.write',
  'patients.read_limited',
  'appointments.read',
  'appointments.manage',
  'appointments.own_schedule',
  'queue.manage',
  'vitals.write',
  'clinical.read',
  'clinical.write',
  'clinical.write_authorized_sections',
  'clinical.finalize',
  'clinical.amend',
  'prescriptions.create',
  'prescriptions.read',
  // Phase 3 — pharmacy, billing, reporting
  'pharmacy.read',
  'pharmacy.dispense',
  'pharmacy.stock',
  'pharmacy.catalog',
  'billing.invoice.create',
  'billing.invoice.read',
  'billing.payment.record',
  'billing.closing',
  'billing.void_refund.authorize',
  'reports.aggregate',
  'reports.own_activity',
  'reports.pharmacy',
  'reports.cashier',
  'reports.full',
  'data.export',
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

export function isPermission(v: string): v is Permission {
  return PERMISSION_SET.has(v);
}

/**
 * Administrative permissions. The anti-escalation rule (ticket hp0 AC-6) applies to these:
 * nobody may grant — directly or via a role — an administrative permission they do not hold.
 * Operational/clinical permissions are exempt on purpose: someone who may manage users or roles
 * must be able to hand a doctor or a cashier their powers without holding them (BRD §3.1). The
 * Clinic Administrator holds every permission since 15 Nov 2026 (PO), so the rule only bites for
 * roles a clinic builds itself. Self-modification of roles/status is blocked separately.
 */
export const PRIVILEGED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'organization.manage', 'sites.manage', 'config.manage',
  'users.manage', 'roles.manage', 'sessions.revoke',
  'audit.read', 'breakglass.review', 'data.export', 'reports.full',
  'legal.read', 'legal.accept',
]);

export interface RoleTemplate {
  key: string;
  name: string;
  description: string;
  mfaRequired: boolean;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  permissions: Permission[];
}

const READ_ORG: Permission[] = ['organization.read', 'sites.read'];

/**
 * Templates copied into every new tenant (role.is_system = true). Clinic Admin may adjust
 * permissions on the copies; the keys stay stable so the product can reason about them.
 * Session limits (hnz AC-1): clinicians in a consult room get a longer idle window than
 * admins at a desk with configuration powers.
 */
export const ROLE_TEMPLATES: RoleTemplate[] = [
  {
    key: 'clinic_admin',
    name: 'Clinic Administrator',
    description: 'Configures the clinic and can do everything every other role can do: it holds every permission of the catalog (PO decision, 15 Nov 2026). MFA mandatory.',
    mfaRequired: true,
    sessionIdleMinutes: 20,
    sessionMaxHours: 10,
    // Every permission, so a permission added to the catalog later reaches the administrator of new clinics by itself
    // (a clinic that exists already needs a migration for it, as 0015 did; test/authz/admin-all-permissions.spec.ts guards both).
    permissions: [...PERMISSIONS],
  },
  {
    key: 'doctor',
    name: 'Doctor / Practitioner',
    description: 'Consultation, diagnosis, procedures, prescriptions and clinical sign-off.',
    mfaRequired: false,
    sessionIdleMinutes: 60,
    sessionMaxHours: 14,
    permissions: [
      ...READ_ORG, 'patients.read', 'patients.read_limited', 'appointments.read', 'appointments.own_schedule',
      'vitals.write', 'clinical.read', 'clinical.write', 'clinical.finalize', 'clinical.amend',
      'prescriptions.create', 'prescriptions.read', 'pharmacy.read', 'billing.invoice.read', 'reports.own_activity',
      'breakglass.use',
    ],
  },
  {
    key: 'nurse',
    name: 'Nurse / Medical Assistant',
    description: 'Initial assessment, vital signs and authorized documentation sections.',
    mfaRequired: false,
    sessionIdleMinutes: 60,
    sessionMaxHours: 14,
    permissions: [
      ...READ_ORG, 'patients.read', 'patients.read_limited', 'appointments.read', 'vitals.write',
      'clinical.read', 'clinical.write_authorized_sections', 'breakglass.use',
    ],
  },
  {
    key: 'registration',
    name: 'Registration / Receptionist',
    description: 'Patient registration, appointments and queue.',
    mfaRequired: false,
    sessionIdleMinutes: 45,
    sessionMaxHours: 12,
    permissions: [...READ_ORG, 'patients.read', 'patients.write', 'appointments.read', 'appointments.manage', 'queue.manage', 'billing.invoice.read'],
  },
  {
    key: 'pharmacy',
    name: 'Pharmacy',
    description: 'Drug catalog, stock, dispensing.',
    mfaRequired: false,
    sessionIdleMinutes: 45,
    sessionMaxHours: 12,
    permissions: [...READ_ORG, 'patients.read_limited', 'prescriptions.read', 'pharmacy.read', 'pharmacy.dispense', 'pharmacy.stock', 'pharmacy.catalog', 'reports.pharmacy'],
  },
  {
    key: 'cashier',
    name: 'Cashier',
    description: 'Invoices, payments, cashier closing.',
    mfaRequired: false,
    sessionIdleMinutes: 30,
    sessionMaxHours: 12,
    permissions: [...READ_ORG, 'patients.read_limited', 'billing.invoice.create', 'billing.invoice.read', 'billing.payment.record', 'billing.closing', 'reports.cashier'],
  },
  {
    key: 'manager',
    name: 'Clinic Manager / Owner',
    description: 'Aggregate dashboards and reports; no patient-identifiable clinical content by default.',
    mfaRequired: false,
    sessionIdleMinutes: 30,
    sessionMaxHours: 10,
    permissions: [...READ_ORG, 'appointments.read', 'billing.invoice.read', 'reports.aggregate', 'audit.read', 'breakglass.review'],
  },
];
