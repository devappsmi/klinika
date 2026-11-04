-- ============================================================================
-- 0002 — Identity & Access + Audit foundation (WS-2 · WS-4 core)
--   FR-ADM-003 users & roles · FR-ADM-005 audit trail · BR-003 server-side authz
--   BR-012 append-only audit · BR-019 break-glass · NFR-006 security
--
-- Every table here is tenant data and gets app.enable_tenant_rls(), with two
-- deliberate twists:
--   * user_session / auth_token are looked up by token BEFORE the tenant is known
--     (the token is what tells us the tenant). They get a dual policy:
--     organization_id = tenant  OR  token_hash = app.current_lookup_hash().
--     The hash is set with set_config(..., true) for that one transaction only.
--   * organization_directory holds slug → organization_id so login can resolve the
--     tenant. It carries no clinical or personal data and is the ONLY tenant-column
--     table without RLS (listed as exempt in test/support/db.ts with this reason).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Lookup-hash accessor (same shape as current_tenant_id)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_lookup_hash() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.lookup_hash', true), '')
$$;

CREATE OR REPLACE FUNCTION app.enable_tenant_or_lookup_rls(p_table regclass)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', p_table);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s FOR ALL TO ucms_app
       USING (organization_id = app.current_tenant_id() OR token_hash = app.current_lookup_hash())
       WITH CHECK (organization_id = app.current_tenant_id())',
    p_table
  );
END
$$;
REVOKE EXECUTE ON FUNCTION app.enable_tenant_or_lookup_rls(regclass) FROM ucms_app, PUBLIC;

-- ============================================================================
-- organization_directory — slug resolution for login (no RLS, no sensitive data)
-- ============================================================================
CREATE TABLE organization_directory (
  slug             text PRIMARY KEY,
  organization_id  uuid NOT NULL UNIQUE,
  status           text NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE organization_directory IS
  'slug → tenant for login resolution. Intentionally NOT under RLS: contains no clinical or personal data. Maintained by trigger.';

CREATE OR REPLACE FUNCTION app.sync_organization_directory() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM organization_directory WHERE organization_id = OLD.id;
    RETURN OLD;
  END IF;
  INSERT INTO organization_directory (slug, organization_id, status, updated_at)
  VALUES (NEW.slug, NEW.id, NEW.status, now())
  ON CONFLICT (organization_id) DO UPDATE SET slug = EXCLUDED.slug, status = EXCLUDED.status, updated_at = now();
  RETURN NEW;
END
$$;
CREATE TRIGGER organization_directory_sync
  AFTER INSERT OR UPDATE OF slug, status OR DELETE ON organization
  FOR EACH ROW EXECUTE FUNCTION app.sync_organization_directory();

-- Backfill for organizations provisioned before this migration.
INSERT INTO organization_directory (slug, organization_id, status)
SELECT slug, id, status FROM organization
ON CONFLICT DO NOTHING;

-- App may only read the directory; writes happen through the trigger (SECURITY DEFINER).
REVOKE INSERT, UPDATE, DELETE ON organization_directory FROM ucms_app;

-- ============================================================================
-- organization_security_policy — per-tenant auth policy (FR-ADM-003, NFR-006)
-- One row per organization, created at provisioning with conservative defaults.
-- ============================================================================
CREATE TABLE organization_security_policy (
  organization_id            uuid PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  min_password_length        int  NOT NULL DEFAULT 12 CHECK (min_password_length BETWEEN 8 AND 128),
  breached_password_check    boolean NOT NULL DEFAULT true,
  lockout_threshold          int  NOT NULL DEFAULT 5  CHECK (lockout_threshold BETWEEN 3 AND 50),
  lockout_window_minutes     int  NOT NULL DEFAULT 15 CHECK (lockout_window_minutes BETWEEN 1 AND 1440),
  lockout_duration_minutes   int  NOT NULL DEFAULT 15 CHECK (lockout_duration_minutes BETWEEN 1 AND 1440),
  password_reset_ttl_minutes int  NOT NULL DEFAULT 30 CHECK (password_reset_ttl_minutes BETWEEN 5 AND 1440),
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER organization_security_policy_touch BEFORE UPDATE ON organization_security_policy
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('organization_security_policy');

-- ============================================================================
-- role — templates copied per tenant at provisioning; Clinic Admin may adjust.
-- Session limits live on the role (hnz: timeout per peran).
-- ============================================================================
CREATE TABLE role (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  key                   text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name                  text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  description           text,
  is_system             boolean NOT NULL DEFAULT false,   -- shipped template; key is stable
  mfa_required          boolean NOT NULL DEFAULT false,
  session_idle_minutes  int NOT NULL DEFAULT 30  CHECK (session_idle_minutes BETWEEN 5 AND 1440),
  session_max_hours     int NOT NULL DEFAULT 12  CHECK (session_max_hours BETWEEN 1 AND 168),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, key)
);
CREATE INDEX role_org_idx ON role (organization_id);
CREATE TRIGGER role_touch BEFORE UPDATE ON role FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('role');

CREATE TABLE role_permission (
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  role_id          uuid NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  permission       text NOT NULL CHECK (permission ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  PRIMARY KEY (role_id, permission)
);
CREATE INDEX role_permission_org_idx ON role_permission (organization_id);
SELECT app.enable_tenant_rls('role_permission');

-- ============================================================================
-- app_user — local accounts. One organization per account (hny AC-6).
-- password_hash is a PHC string ($argon2id$v=19$m=...,t=...,p=...$salt$hash) so the
-- cost parameters travel with the hash and can be raised without a migration: the
-- service re-hashes on next successful login when the stored params are weaker.
-- ============================================================================
CREATE TABLE app_user (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  email                 text NOT NULL CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  display_name          text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  password_hash         text NOT NULL,
  password_changed_at   timestamptz NOT NULL DEFAULT now(),
  must_change_password  boolean NOT NULL DEFAULT false,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  failed_login_count    int NOT NULL DEFAULT 0,
  failed_login_window_start timestamptz,
  locked_until          timestamptz,
  mfa_enabled           boolean NOT NULL DEFAULT false,
  mfa_secret_enc        text,                 -- AES-256-GCM, base64; NULL until enrolled
  mfa_pending_secret_enc text,                -- enrolment in progress, not yet confirmed
  mfa_enrolled_at       timestamptz,
  last_login_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, email)
);
CREATE INDEX app_user_org_idx ON app_user (organization_id);
CREATE TRIGGER app_user_touch BEFORE UPDATE ON app_user FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('app_user');

CREATE TABLE user_role (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  role_id          uuid NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  site_id          uuid REFERENCES site(id) ON DELETE CASCADE,  -- NULL = whole organization (FR-ADM-004 later)
  granted_at       timestamptz NOT NULL DEFAULT now(),
  granted_by       uuid REFERENCES app_user(id)
);
CREATE UNIQUE INDEX user_role_uq ON user_role (user_id, role_id, COALESCE(site_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX user_role_user_idx ON user_role (user_id);
CREATE INDEX user_role_org_idx ON user_role (organization_id);
SELECT app.enable_tenant_rls('user_role');

-- Recovery codes: issued once, stored hashed, each usable once (hnz AC-3).
CREATE TABLE mfa_recovery_code (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  code_hash        text NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfa_recovery_code_user_idx ON mfa_recovery_code (user_id) WHERE used_at IS NULL;
CREATE INDEX mfa_recovery_code_org_idx ON mfa_recovery_code (organization_id);
SELECT app.enable_tenant_rls('mfa_recovery_code');

-- ============================================================================
-- user_session — opaque token in an HttpOnly cookie; only its SHA-256 is stored.
-- ============================================================================
CREATE TABLE user_session (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id              uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  token_hash           text NOT NULL UNIQUE,
  mfa_verified         boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  revoked_by           uuid REFERENCES app_user(id),
  revoke_reason        text,
  ip                   inet,
  user_agent           text
);
CREATE INDEX user_session_user_idx ON user_session (user_id) WHERE revoked_at IS NULL;
CREATE INDEX user_session_org_idx ON user_session (organization_id);
SELECT app.enable_tenant_or_lookup_rls('user_session');

-- ============================================================================
-- auth_token — single-use, time-limited tokens (password reset, MFA challenge, …)
-- ============================================================================
CREATE TABLE auth_token (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  purpose          text NOT NULL CHECK (purpose IN ('password_reset','mfa_challenge','email_verify')),
  token_hash       text NOT NULL UNIQUE,
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_token_user_idx ON auth_token (user_id, purpose);
CREATE INDEX auth_token_org_idx ON auth_token (organization_id);
SELECT app.enable_tenant_or_lookup_rls('auth_token');

-- ============================================================================
-- break_glass_session — BR-019. Time-boxed, reason mandatory, ends by itself.
-- ============================================================================
CREATE TABLE break_glass_session (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  reason           text NOT NULL CHECK (length(btrim(reason)) >= 10),
  scope            jsonb NOT NULL DEFAULT '{}'::jsonb,   -- e.g. {"patientId": "..."} once patients exist
  started_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  ended_at         timestamptz,
  ended_by         uuid REFERENCES app_user(id),
  CHECK (expires_at > started_at AND expires_at <= started_at + interval '4 hours')
);
CREATE INDEX break_glass_active_idx ON break_glass_session (user_id) WHERE ended_at IS NULL;
CREATE INDEX break_glass_org_idx ON break_glass_session (organization_id);
SELECT app.enable_tenant_rls('break_glass_session');

-- ============================================================================
-- in_app_notification — FR-NTF-001 minimal: break-glass alerts to Clinic Admins.
-- ============================================================================
CREATE TABLE in_app_notification (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  recipient_user_id  uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  type               text NOT NULL,
  title              text NOT NULL,
  body               text,
  data               jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  read_at            timestamptz
);
CREATE INDEX in_app_notification_recipient_idx ON in_app_notification (recipient_user_id) WHERE read_at IS NULL;
CREATE INDEX in_app_notification_org_idx ON in_app_notification (organization_id);
SELECT app.enable_tenant_rls('in_app_notification');

-- ============================================================================
-- email_outbox — queued e-mails (reset links, invitations). A worker sends them
-- (WS-5/WS-7); in development the Mailer also logs the link.
-- ============================================================================
CREATE TABLE email_outbox (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  to_email         text NOT NULL,
  template         text NOT NULL,
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  attempts         int NOT NULL DEFAULT 0,
  last_error       text
);
CREATE INDEX email_outbox_pending_idx ON email_outbox (created_at) WHERE sent_at IS NULL;
CREATE INDEX email_outbox_org_idx ON email_outbox (organization_id);
SELECT app.enable_tenant_rls('email_outbox');

-- ============================================================================
-- audit_event — append-only, monthly partitions (FR-ADM-005, BR-012, G-6)
-- Change events (old/new), access-denied events, auth/MFA events, break-glass,
-- and (WS-4) read-access events. Immutability is enforced three ways: trigger,
-- privilege revocation, and no UPDATE/DELETE path in the application.
-- ============================================================================
CREATE TABLE audit_event (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  actor_user_id    uuid,
  actor_type       text NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user','system','platform')),
  action           text NOT NULL,            -- e.g. auth.login.failed, user.updated, authz.denied, break_glass.started
  category         text NOT NULL,            -- auth | authz | change | read | break_glass | platform
  resource_type    text,
  resource_id      text,
  outcome          text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','denied','failure')),
  old_value        jsonb,
  new_value        jsonb,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id       text,
  ip               inet,
  break_glass_id   uuid,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX audit_event_org_time_idx   ON audit_event (organization_id, occurred_at DESC);
CREATE INDEX audit_event_actor_idx      ON audit_event (organization_id, actor_user_id, occurred_at DESC);
CREATE INDEX audit_event_resource_idx   ON audit_event (organization_id, resource_type, resource_id);
CREATE INDEX audit_event_category_idx   ON audit_event (organization_id, category, occurred_at DESC);

CREATE OR REPLACE FUNCTION app.audit_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_event is append-only (BR-012)' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER audit_event_no_update BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION app.audit_event_immutable();

-- RLS on the parent governs access through the parent. Each partition ALSO gets RLS
-- + FORCE + the policy, so addressing a partition by name is no bypass, and the
-- app role never receives UPDATE/DELETE on any of them.
ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_event FOR ALL TO ucms_app
  USING (organization_id = app.current_tenant_id())
  WITH CHECK (organization_id = app.current_tenant_id());
REVOKE UPDATE, DELETE ON audit_event FROM ucms_app;

-- Partition management: ensure partitions exist from a start month for N months.
-- Called here and by a scheduled platform job (WS-6) so a month never arrives without one.
CREATE OR REPLACE FUNCTION app.ensure_audit_partitions(p_from date, p_months int)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  m date := date_trunc('month', p_from)::date;
  i int;
  pname text;
BEGIN
  FOR i IN 0 .. p_months - 1 LOOP
    pname := format('audit_event_%s', to_char(m, 'YYYY_MM'));
    IF to_regclass(pname) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF audit_event FOR VALUES FROM (%L) TO (%L)', pname, m, (m + interval '1 month')::date);
      PERFORM app.enable_tenant_rls(pname::regclass);
      EXECUTE format('REVOKE UPDATE, DELETE ON %I FROM ucms_app', pname);
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
END
$$;
REVOKE EXECUTE ON FUNCTION app.ensure_audit_partitions(date, int) FROM ucms_app, PUBLIC;
SELECT app.ensure_audit_partitions(date '2026-10-01', 18);   -- through 2028-03
