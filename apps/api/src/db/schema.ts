/**
 * Drizzle schema — a typed mirror of db/migrations/*.sql for query building.
 * The SQL files are the source of truth (ADR-001 §3.3: SQL-first, nothing hidden).
 * RLS policies live in SQL only; Drizzle never knows about tenants — TenantDb does.
 */
import { boolean, char, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const organization = pgTable('organization', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  timezone: text('timezone').notNull(),
  status: text('status', {
    enum: ['provisioning', 'setup', 'pending_verification', 'configured', 'active', 'suspended', 'closed'],
  })
    .notNull()
    .default('provisioning'),
  onboarding: jsonb('onboarding').$type<OnboardingState>().notNull().default({}),
  configuredAt: timestamp('configured_at', { withTimezone: true }),
  source: text('source', { enum: ['platform', 'signup'] }).notNull().default('platform'),
  legalName: text('legal_name'),
  address: jsonb('address').$type<Address>().notNull().default({}),
  phone: text('phone'),
  email: text('email'),
  website: text('website'),
  facilityIdentifier: text('facility_identifier'),
  facilityIdentifierLabel: text('facility_identifier_label'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export interface OnboardingState {
  /** step key → ISO timestamp of completion (hpn AC-5: progress survives sign-out). */
  steps?: Record<string, string>;
  /** Version of the starter content installed at provisioning (hpk AC-4). */
  starterContent?: string;
}

export interface Address {
  line1?: string;
  line2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  countryCode?: string;
}

export const site = pgTable(
  'site',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organization.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    timezone: text('timezone'),
    isDefault: boolean('is_default').notNull().default(false),
    address: jsonb('address').$type<Address>().notNull().default({}),
    phone: text('phone'),
    email: text('email'),
    status: text('status', { enum: ['active', 'inactive'] }).notNull().default('active'),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('site_org_code_uq').on(t.organizationId, t.code), index('site_org_idx').on(t.organizationId)],
);

export const tenantEntitlement = pgTable(
  'tenant_entitlement',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organization.id),
    module: text('module').notNull(),
    status: text('status', { enum: ['active', 'revoked'] }).notNull().default('active'),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull().defaultNow(),
    validTo: timestamp('valid_to', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('tenant_entitlement_org_module_uq').on(t.organizationId, t.module), index('tenant_entitlement_org_idx').on(t.organizationId)],
);

export type Organization = typeof organization.$inferSelect;
export type Site = typeof site.$inferSelect;
export type TenantEntitlement = typeof tenantEntitlement.$inferSelect;

// ---------------------------------------------------------------------------
// 0002 — identity, access, audit
// ---------------------------------------------------------------------------
import { inet, integer, primaryKey } from 'drizzle-orm/pg-core';

/** slug → tenant. No RLS by design (see migration 0002). Read-only for the app. */
export const organizationDirectory = pgTable('organization_directory', {
  slug: text('slug').primaryKey(),
  organizationId: uuid('organization_id').notNull().unique(),
  status: text('status').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const organizationSecurityPolicy = pgTable('organization_security_policy', {
  organizationId: uuid('organization_id').primaryKey().references(() => organization.id),
  minPasswordLength: integer('min_password_length').notNull().default(12),
  breachedPasswordCheck: boolean('breached_password_check').notNull().default(true),
  lockoutThreshold: integer('lockout_threshold').notNull().default(5),
  lockoutWindowMinutes: integer('lockout_window_minutes').notNull().default(15),
  lockoutDurationMinutes: integer('lockout_duration_minutes').notNull().default(15),
  passwordResetTtlMinutes: integer('password_reset_ttl_minutes').notNull().default(30),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const role = pgTable(
  'role',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organization.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    isSystem: boolean('is_system').notNull().default(false),
    mfaRequired: boolean('mfa_required').notNull().default(false),
    sessionIdleMinutes: integer('session_idle_minutes').notNull().default(30),
    sessionMaxHours: integer('session_max_hours').notNull().default(12),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('role_org_key_uq').on(t.organizationId, t.key)],
);

export const rolePermission = pgTable(
  'role_permission',
  {
    organizationId: uuid('organization_id').notNull().references(() => organization.id),
    roleId: uuid('role_id').notNull().references(() => role.id),
    permission: text('permission').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permission] })],
);

export const appUser = pgTable(
  'app_user',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organization.id),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }).notNull().defaultNow(),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    failedLoginWindowStart: timestamp('failed_login_window_start', { withTimezone: true }),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    mfaSecretEnc: text('mfa_secret_enc'),
    mfaPendingSecretEnc: text('mfa_pending_secret_enc'),
    mfaEnrolledAt: timestamp('mfa_enrolled_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('app_user_org_email_uq').on(t.organizationId, t.email)],
);

export const userRole = pgTable('user_role', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  roleId: uuid('role_id').notNull().references(() => role.id),
  siteId: uuid('site_id').references(() => site.id),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  grantedBy: uuid('granted_by'),
});

export const mfaRecoveryCode = pgTable('mfa_recovery_code', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  codeHash: text('code_hash').notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userSession = pgTable('user_session', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  tokenHash: text('token_hash').notNull().unique(),
  mfaVerified: boolean('mfa_verified').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  idleExpiresAt: timestamp('idle_expires_at', { withTimezone: true }).notNull(),
  absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: uuid('revoked_by'),
  revokeReason: text('revoke_reason'),
  ip: inet('ip'),
  userAgent: text('user_agent'),
});

export const authToken = pgTable('auth_token', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  purpose: text('purpose', { enum: ['password_reset', 'mfa_challenge', 'email_verify'] }).notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const breakGlassSession = pgTable('break_glass_session', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  reason: text('reason').notNull(),
  scope: jsonb('scope').$type<Record<string, unknown>>().notNull().default({}),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedBy: uuid('ended_by'),
});

export const inAppNotification = pgTable('in_app_notification', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  recipientUserId: uuid('recipient_user_id').notNull().references(() => appUser.id),
  type: text('type').notNull(),
  title: text('title').notNull(),
  body: text('body'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
});

export const emailOutbox = pgTable('email_outbox', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  toEmail: text('to_email').notNull(),
  template: text('template').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  lastError: text('last_error'),
});

/** Partitioned, append-only. INSERT and SELECT only — never UPDATE/DELETE (BR-012). */
export const auditEvent = pgTable('audit_event', {
  id: uuid('id').notNull().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  actorUserId: uuid('actor_user_id'),
  actorType: text('actor_type', { enum: ['user', 'system', 'platform'] }).notNull().default('user'),
  action: text('action').notNull(),
  category: text('category').notNull(),
  resourceType: text('resource_type'),
  resourceId: text('resource_id'),
  outcome: text('outcome', { enum: ['success', 'denied', 'failure'] }).notNull().default('success'),
  oldValue: jsonb('old_value'),
  newValue: jsonb('new_value'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  requestId: text('request_id'),
  ip: inet('ip'),
  breakGlassId: uuid('break_glass_id'),
});

export type AppUser = typeof appUser.$inferSelect;
export type Role = typeof role.$inferSelect;
export type UserSession = typeof userSession.$inferSelect;
export type AuditEventRow = typeof auditEvent.$inferSelect;
export type BreakGlassSession = typeof breakGlassSession.$inferSelect;

// ---------------------------------------------------------------------------
// 0003 — configuration
// ---------------------------------------------------------------------------
export const configSetting = pgTable('config_setting', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  siteId: uuid('site_id').references(() => site.id),
  key: text('key').notNull(),
  value: jsonb('value').notNull(),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
  effectiveTo: timestamp('effective_to', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
  note: text('note'),
});
export type ConfigSettingRow = typeof configSetting.$inferSelect;

// ---------------------------------------------------------------------------
// 0004 — sign-up, legal acceptance, platform scope (WS-5)
// ---------------------------------------------------------------------------
export const legalDocument = pgTable('legal_document', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind', { enum: ['tos', 'dpa'] }).notNull(),
  version: text('version').notNull(),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
  isDraft: boolean('is_draft').notNull().default(false),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  publishedBy: text('published_by'),
});
export type LegalDocumentRow = typeof legalDocument.$inferSelect;

export const legalDocumentText = pgTable('legal_document_text', {
  documentId: uuid('document_id').notNull().references(() => legalDocument.id),
  locale: text('locale').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  /** Computed by trigger; pass '' on insert. */
  sha256: text('sha256').notNull(),
});

export const legalAcceptance = pgTable('legal_acceptance', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organization.id),
  documentId: uuid('document_id').notNull().references(() => legalDocument.id),
  userId: uuid('user_id'),
  userEmail: text('user_email').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
  locale: text('locale').notNull(),
  textSha256: text('text_sha256').notNull(),
  ip: inet('ip'),
  userAgent: text('user_agent'),
  context: text('context', { enum: ['signup', 'first_login', 'reacceptance'] }).notNull(),
});

export const signupRequest = pgTable('signup_request', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  emailDomain: text('email_domain').notNull(),
  emailSkeleton: text('email_skeleton').notNull(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash'),
  clinicName: text('clinic_name').notNull(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  timezone: text('timezone').notNull(),
  locale: text('locale').notNull().default('en'),
  status: text('status', { enum: ['pending_verification', 'held', 'provisioned', 'rejected'] }).notNull().default('pending_verification'),
  verifyTokenHash: text('verify_token_hash'),
  verifyExpiresAt: timestamp('verify_expires_at', { withTimezone: true }),
  verifyFailedAttempts: integer('verify_failed_attempts').notNull().default(0),
  verifySentCount: integer('verify_sent_count').notNull().default(0),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  tosDocumentId: uuid('tos_document_id').notNull(),
  dpaDocumentId: uuid('dpa_document_id').notNull(),
  legalLocale: text('legal_locale').notNull(),
  legalAcceptedAt: timestamp('legal_accepted_at', { withTimezone: true }).notNull(),
  ip: inet('ip'),
  netPrefix: text('net_prefix'),
  userAgent: text('user_agent'),
  fingerprint: text('fingerprint'),
  riskFlags: text('risk_flags').array().notNull().default([]),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewedBy: text('reviewed_by'),
  reviewNote: text('review_note'),
  provisionedOrganizationId: uuid('provisioned_organization_id'),
  provisionedAt: timestamp('provisioned_at', { withTimezone: true }),
  provisioningMs: integer('provisioning_ms'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export type SignupRequestRow = typeof signupRequest.$inferSelect;

export const disposableEmailDomain = pgTable('disposable_email_domain', {
  domain: text('domain').primaryKey(),
  source: text('source').notNull().default('builtin'),
  addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  addedBy: text('added_by'),
});

export const platformEmailOutbox = pgTable('platform_email_outbox', {
  id: uuid('id').primaryKey().defaultRandom(),
  toEmail: text('to_email').notNull(),
  template: text('template').notNull(),
  locale: text('locale').notNull().default('en'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  lastError: text('last_error'),
});

/** Append-only (trigger + REVOKE), platform scope. */
export const platformAuditEvent = pgTable('platform_audit_event', {
  id: uuid('id').primaryKey().defaultRandom(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  actorType: text('actor_type', { enum: ['anonymous', 'platform', 'system'] }).notNull(),
  actorLabel: text('actor_label'),
  action: text('action').notNull(),
  outcome: text('outcome', { enum: ['success', 'denied', 'failure'] }).notNull().default('success'),
  subjectType: text('subject_type'),
  subjectId: text('subject_id'),
  organizationIdRef: uuid('organization_id_ref'),
  actorPlatformUserId: uuid('actor_platform_user_id'),
  ip: inet('ip'),
  requestId: text('request_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
});

// ---------------------------------------------------------------------------
// 0005 — platform staff (platform scope)
// ---------------------------------------------------------------------------
export const platformUser = pgTable('platform_user', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  role: text('role', { enum: ['admin', 'reviewer'] }).notNull(),
  status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
  passwordHash: text('password_hash').notNull(),
  mustChangePassword: boolean('must_change_password').notNull().default(true),
  passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }).notNull().defaultNow(),
  failedLoginCount: integer('failed_login_count').notNull().default(0),
  failedLoginWindowStart: timestamp('failed_login_window_start', { withTimezone: true }),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  mfaEnabled: boolean('mfa_enabled').notNull().default(false),
  mfaSecretEnc: text('mfa_secret_enc'),
  mfaPendingSecretEnc: text('mfa_pending_secret_enc'),
  mfaEnrolledAt: timestamp('mfa_enrolled_at', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: text('created_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export type PlatformUserRow = typeof platformUser.$inferSelect;

export const platformSession = pgTable('platform_session', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  mfaVerified: boolean('mfa_verified').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  idleExpiresAt: timestamp('idle_expires_at', { withTimezone: true }).notNull(),
  absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  ip: inet('ip'),
  userAgent: text('user_agent'),
});

export const platformAuthToken = pgTable('platform_auth_token', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  purpose: text('purpose', { enum: ['mfa_challenge'] }).notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 0006 — core clinical flow (Phase 2 MVP slice)
export * from './schema-clinical.js';

// 0007 — billing (cashier MVP slice)
export * from './schema-billing.js';

// 0008 — doctor schedules & appointments
export * from './schema-appointments.js';

// 0009 — pharmacy & stock
export * from './schema-pharmacy.js';

// 0011 — payers, enrolments, split billing and claims
export * from './schema-payers.js';
export * from './schema-consent.js';
export * from './schema-codesets.js';
export * from './schema-diagnostics.js';
