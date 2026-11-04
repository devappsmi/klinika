-- ============================================================================
-- 0004 — Public sign-up, ToS/DPA acceptance, onboarding (WS-5)
--   ticket hph public sign-up + e-mail verification · hpj ToS/DPA versioned & recorded
--   ticket hpk provisioning · hpm sign-up abuse prevention · hpn setup wizard 1–4
--   ADR-001 §7.2: in the cloud edition Syntechmi is a data PROCESSOR — the DPA must be
--   accepted (and provably so) before a clinic stores its first patient.
--
-- New isolation primitive: PLATFORM SCOPE.
--   Sign-up requests, the platform e-mail outbox, the platform audit trail and the
--   disposable-domain list are not tenant data — there is no tenant yet when they are
--   written — but they hold personal data (e-mail, IP, password hash) that no tenant
--   request may ever read. They get RLS keyed on app.platform_scope, which is set ONLY by
--   TenantDb.withPlatform() via set_config(..., true). A tenant transaction never sets it,
--   so even a buggy tenant handler sees zero rows. Same fail-closed shape as WS-1.
--
-- Expand-only (BR-033): new tables and nullable/defaulted columns.
-- ============================================================================

CREATE OR REPLACE FUNCTION app.current_platform_scope() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.platform_scope', true), '')
$$;
COMMENT ON FUNCTION app.current_platform_scope() IS
  'Platform scope of the current transaction. Set ONLY via set_config(''app.platform_scope'', ''platform'', true) in TenantDb.withPlatform().';

CREATE OR REPLACE FUNCTION app.enable_platform_rls(p_table regclass)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS platform_scope ON %s', p_table);
  EXECUTE format(
    'CREATE POLICY platform_scope ON %s FOR ALL TO ucms_app
       USING (app.current_platform_scope() = ''platform'')
       WITH CHECK (app.current_platform_scope() = ''platform'')',
    p_table
  );
END
$$;
REVOKE EXECUTE ON FUNCTION app.enable_platform_rls(regclass) FROM ucms_app, PUBLIC;

-- ============================================================================
-- organization — lifecycle + onboarding (hpk, hpn)
--   provisioning → setup (provisioned, wizard not finished) → configured
-- ============================================================================
ALTER TABLE organization DROP CONSTRAINT IF EXISTS organization_status_check;
ALTER TABLE organization ADD CONSTRAINT organization_status_check
  CHECK (status IN ('provisioning','setup','pending_verification','configured','active','suspended','closed'));
ALTER TABLE organization
  ADD COLUMN IF NOT EXISTS onboarding     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {"steps":{"account":"<ts>",…},"starterContent":"v1"}
  ADD COLUMN IF NOT EXISTS configured_at  timestamptz,
  ADD COLUMN IF NOT EXISTS source         text NOT NULL DEFAULT 'platform' CHECK (source IN ('platform','signup'));

-- ============================================================================
-- legal_document / legal_document_text — ToS and DPA, versioned (hpj AC-1)
-- Platform reference data, identical for every tenant, no personal data → no RLS.
-- Immutable once published: an accepted text can never change underneath its acceptance.
-- ============================================================================
CREATE TABLE legal_document (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('tos','dpa')),
  version         text NOT NULL CHECK (version ~ '^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$'),
  effective_from  timestamptz NOT NULL,
  is_draft        boolean NOT NULL DEFAULT false,     -- placeholder text; refused for sign-up in production
  published_at    timestamptz NOT NULL DEFAULT now(),
  published_by    text,
  UNIQUE (kind, version)
);
CREATE INDEX legal_document_current_idx ON legal_document (kind, effective_from DESC, published_at DESC);

CREATE TABLE legal_document_text (
  document_id  uuid NOT NULL REFERENCES legal_document(id) ON DELETE RESTRICT,
  locale       text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body         text NOT NULL CHECK (length(body) BETWEEN 1 AND 200000),
  sha256       text NOT NULL,
  PRIMARY KEY (document_id, locale)
);
COMMENT ON COLUMN legal_document_text.sha256 IS 'Computed by trigger from title+body; recorded with every acceptance as proof of the exact text shown.';

CREATE OR REPLACE FUNCTION app.legal_text_hash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sha256 := encode(sha256(convert_to(NEW.title || E'\n\n' || NEW.body, 'UTF8')), 'hex');
  RETURN NEW;
END
$$;
CREATE TRIGGER legal_document_text_hash BEFORE INSERT ON legal_document_text
  FOR EACH ROW EXECUTE FUNCTION app.legal_text_hash();

REVOKE UPDATE, DELETE ON legal_document, legal_document_text FROM ucms_app;

-- Seed: DRAFT placeholders. The binding text is written with Legal (ticket hpx), never by
-- developers, and published as a new version through the platform API.
INSERT INTO legal_document (kind, version, effective_from, is_draft, published_by)
VALUES ('tos', '2026-10-draft', '2026-10-01T00:00:00Z', true, 'migration 0004'),
       ('dpa', '2026-10-draft', '2026-10-01T00:00:00Z', true, 'migration 0004');

INSERT INTO legal_document_text (document_id, locale, title, body, sha256)
SELECT id, 'en', 'UCMS Cloud — Terms of Service (DRAFT placeholder)',
$tos$THIS IS A PLACEHOLDER, NOT A CONTRACT.

The Terms of Service for UCMS Cloud are being prepared by PT Syntech Mitra Integrasi together with its legal counsel. This placeholder exists so the sign-up flow, version tracking and acceptance records can be built and tested. It will be replaced by a reviewed version before the public launch, and every clinic will be asked to accept that version.

What the final terms are expected to cover: who may use the service; the free Core edition and paid add-ons; acceptable use; availability and support; suspension and closure of an account; data export when leaving (BR-026 — a licence never locks clinic data); limitation of liability; governing law.$tos$, ''
FROM legal_document WHERE kind = 'tos' AND version = '2026-10-draft';

INSERT INTO legal_document_text (document_id, locale, title, body, sha256)
SELECT id, 'en', 'UCMS Cloud — Data Processing Agreement (DRAFT placeholder)',
$dpa$THIS IS A PLACEHOLDER, NOT A CONTRACT.

In the cloud edition the clinic is the data controller and PT Syntech Mitra Integrasi processes clinic data on the clinic's behalf. The Data Processing Agreement that governs this relationship is being prepared with legal counsel and will replace this placeholder before any clinic stores patient data in production.

What the final agreement is expected to cover: subject matter and duration of processing; categories of data and data subjects; the processor's obligations (confidentiality, security measures, sub-processors, assistance with data-subject requests, breach notification); data location; return and deletion of data at the end of the service; audits.$dpa$, ''
FROM legal_document WHERE kind = 'dpa' AND version = '2026-10-draft';

-- ============================================================================
-- legal_acceptance — who accepted which version, when, from where (hpj AC-2)
-- Tenant data: RLS. Append-only: acceptance is evidence and is never edited.
-- ============================================================================
CREATE TABLE legal_acceptance (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  document_id      uuid NOT NULL REFERENCES legal_document(id) ON DELETE RESTRICT,
  user_id          uuid REFERENCES app_user(id) ON DELETE SET NULL,
  user_email       text NOT NULL,                 -- kept even if the account is later removed
  accepted_at      timestamptz NOT NULL DEFAULT now(),
  locale           text NOT NULL,
  text_sha256      text NOT NULL CHECK (text_sha256 ~ '^[0-9a-f]{64}$'),
  ip               inet,
  user_agent       text,
  context          text NOT NULL CHECK (context IN ('signup','first_login','reacceptance')),
  UNIQUE (organization_id, document_id)
);
CREATE INDEX legal_acceptance_org_idx ON legal_acceptance (organization_id, accepted_at DESC);
SELECT app.enable_tenant_rls('legal_acceptance');
REVOKE UPDATE, DELETE ON legal_acceptance FROM ucms_app;

-- ============================================================================
-- signup_request — a public sign-up before (and after) it becomes a tenant (hph, hpm)
-- PLATFORM scope. One open request per e-mail: re-submitting resumes, never duplicates.
-- ============================================================================
CREATE TABLE signup_request (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                       text NOT NULL CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  email_domain                text NOT NULL,
  email_skeleton              text NOT NULL,      -- local part normalised for similarity detection
  display_name                text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  password_hash               text,               -- argon2id; cleared once copied to the admin account
  clinic_name                 text NOT NULL CHECK (length(clinic_name) BETWEEN 1 AND 200),
  country_code                char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  timezone                    text NOT NULL,
  locale                      text NOT NULL DEFAULT 'en',
  status                      text NOT NULL DEFAULT 'pending_verification'
                              CHECK (status IN ('pending_verification','held','provisioned','rejected')),
  verify_token_hash           text UNIQUE,
  verify_expires_at           timestamptz,
  verify_failed_attempts      int NOT NULL DEFAULT 0,
  verify_sent_count           int NOT NULL DEFAULT 0,
  last_sent_at                timestamptz,
  email_verified_at           timestamptz,
  tos_document_id             uuid NOT NULL REFERENCES legal_document(id),
  dpa_document_id             uuid NOT NULL REFERENCES legal_document(id),
  legal_locale                text NOT NULL,
  legal_accepted_at           timestamptz NOT NULL,
  ip                          inet,
  net_prefix                  text,               -- /24 (IPv4) or /48 (IPv6)
  user_agent                  text,
  fingerprint                 text,               -- client-side hash; advisory only
  risk_flags                  text[] NOT NULL DEFAULT '{}',
  reviewed_at                 timestamptz,
  reviewed_by                 text,
  review_note                 text,
  provisioned_organization_id uuid UNIQUE REFERENCES organization(id),
  provisioned_at              timestamptz,
  provisioning_ms             int,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX signup_request_open_email_uq ON signup_request (email) WHERE status IN ('pending_verification','held');
CREATE INDEX signup_request_created_idx  ON signup_request (created_at);
CREATE INDEX signup_request_net_idx      ON signup_request (net_prefix, created_at);
CREATE INDEX signup_request_skeleton_idx ON signup_request (email_domain, email_skeleton, created_at);
CREATE INDEX signup_request_fp_idx       ON signup_request (fingerprint, created_at) WHERE fingerprint IS NOT NULL;
CREATE INDEX signup_request_status_idx   ON signup_request (status, created_at);
CREATE TRIGGER signup_request_touch BEFORE UPDATE ON signup_request FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_platform_rls('signup_request');

-- ============================================================================
-- disposable_email_domain — updatable without a deploy (hpm AC-3). Platform scope.
-- ============================================================================
CREATE TABLE disposable_email_domain (
  domain    text PRIMARY KEY CHECK (domain = lower(domain) AND domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  source    text NOT NULL DEFAULT 'builtin',
  added_at  timestamptz NOT NULL DEFAULT now(),
  added_by  text
);
SELECT app.enable_platform_rls('disposable_email_domain');
-- A short built-in seed; operators import full community lists through the platform API.
-- (Inserted with the policy temporarily lifted: the migrator has no platform scope.)
ALTER TABLE disposable_email_domain NO FORCE ROW LEVEL SECURITY;
INSERT INTO disposable_email_domain (domain) VALUES
  ('mailinator.com'), ('guerrillamail.com'), ('guerrillamail.net'), ('sharklasers.com'), ('10minutemail.com'),
  ('temp-mail.org'), ('tempmail.com'), ('yopmail.com'), ('trashmail.com'), ('getnada.com'), ('dispostable.com'),
  ('maildrop.cc'), ('throwawaymail.com'), ('fakeinbox.com'), ('mintemail.com'), ('mohmal.com'), ('emailondeck.com'),
  ('tempail.com'), ('burnermail.io'), ('mail.tm')
ON CONFLICT DO NOTHING;
ALTER TABLE disposable_email_domain FORCE ROW LEVEL SECURITY;

-- ============================================================================
-- platform_email_outbox — e-mails sent before/without a tenant (verification, review
-- outcome). Platform scope. Delivered by MailDispatcher; secrets scrubbed after send.
-- ============================================================================
CREATE TABLE platform_email_outbox (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email    text NOT NULL,
  template    text NOT NULL,
  locale      text NOT NULL DEFAULT 'en',
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  attempts    int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error  text
);
CREATE INDEX platform_email_outbox_pending_idx ON platform_email_outbox (next_attempt_at) WHERE sent_at IS NULL;
SELECT app.enable_platform_rls('platform_email_outbox');

-- Tenant outbox gets the same retry schedule column.
ALTER TABLE email_outbox ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now();

-- ============================================================================
-- platform_audit_event — every sign-up step, review decision and provisioning run
-- (hph AC-6, hpk AC-7). Append-only, platform scope. Tenant-side events still go to
-- audit_event once the tenant exists.
-- ============================================================================
CREATE TABLE platform_audit_event (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_type    text NOT NULL CHECK (actor_type IN ('anonymous','platform','system')),
  actor_label   text,
  action        text NOT NULL,
  outcome       text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','denied','failure')),
  subject_type  text,
  subject_id    text,
  organization_id_ref uuid,      -- tenant concerned, if any (no FK: survives tenant closure)
  ip            inet,
  request_id    text,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX platform_audit_event_time_idx ON platform_audit_event (occurred_at DESC);
CREATE INDEX platform_audit_event_action_idx ON platform_audit_event (action, occurred_at DESC);
CREATE INDEX platform_audit_event_subject_idx ON platform_audit_event (subject_type, subject_id);
CREATE TRIGGER platform_audit_event_no_update BEFORE UPDATE OR DELETE ON platform_audit_event
  FOR EACH ROW EXECUTE FUNCTION app.audit_event_immutable();
SELECT app.enable_platform_rls('platform_audit_event');
REVOKE UPDATE, DELETE ON platform_audit_event FROM ucms_app;

-- ============================================================================
-- Cross-tenant backfill. The migrator owns the tables but FORCE RLS hides every row from
-- it; lifting FORCE for the duration of THIS transaction (ALTER takes an exclusive lock,
-- so no concurrent session observes the gap) is the only sanctioned way to touch all
-- tenants at once. rls.spec.ts asserts FORCE is back on every table.
-- ============================================================================
ALTER TABLE organization NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permission NO FORCE ROW LEVEL SECURITY;

-- Organizations provisioned before WS-5 were left in 'provisioning'; they are set up, not configured.
UPDATE organization SET status = 'setup' WHERE status = 'provisioning';

-- Clinic Administrators of existing tenants receive the new legal permissions (templates
-- in permissions.ts give them to new tenants).
INSERT INTO role_permission (organization_id, role_id, permission)
SELECT r.organization_id, r.id, p.permission
FROM role r CROSS JOIN (VALUES ('legal.read'), ('legal.accept')) AS p(permission)
WHERE r.key = 'clinic_admin' AND r.is_system
ON CONFLICT DO NOTHING;

ALTER TABLE organization FORCE ROW LEVEL SECURITY;
ALTER TABLE role FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permission FORCE ROW LEVEL SECURITY;
