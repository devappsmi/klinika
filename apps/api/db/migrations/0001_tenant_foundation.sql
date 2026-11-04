-- ============================================================================
-- 0001 — Tenant foundation (WS-1 · FR-CLD-001 · BR-002 · BR-030..032)
--
-- Runs as ucms_migrator (schema owner). The API connects as ucms_app, which
-- owns nothing and is subject to every policy below.
--
-- Pattern for EVERY clinic-data table from here on (Phase 2/3 included):
--   1. organization_id uuid NOT NULL REFERENCES organization(id)
--   2. site_id uuid REFERENCES site(id) where the data belongs to a site (BR-002)
--   3. SELECT app.enable_tenant_rls('table_name');
-- The test harness fails the build if (1) exists without (3).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS app;
GRANT USAGE ON SCHEMA app TO ucms_app;
GRANT USAGE ON SCHEMA public TO ucms_app;

-- ----------------------------------------------------------------------------
-- Tenant context accessor.
--   current_setting(name, missing_ok => true) returns NULL when never set and
--   '' after RESET; NULLIF folds both to NULL. A NULL here makes every policy
--   predicate NULL => no row passes => zero rows (BR-032, fail closed).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

COMMENT ON FUNCTION app.current_tenant_id() IS
  'Tenant of the current transaction. Set ONLY via set_config(''app.tenant_id'', <uuid>, true) — i.e. SET LOCAL (BR-030).';

-- ----------------------------------------------------------------------------
-- One-call RLS enablement. ENABLE + FORCE + a single ALL policy bound to the
-- tenant column. FORCE matters: without it the table owner bypasses RLS.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enable_tenant_rls(p_table regclass, p_column name DEFAULT 'organization_id')
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_policy text := 'tenant_isolation';
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %s', v_policy, p_table);
  EXECUTE format(
    'CREATE POLICY %I ON %s FOR ALL TO ucms_app USING (%I = app.current_tenant_id()) WITH CHECK (%I = app.current_tenant_id())',
    v_policy, p_table, p_column, p_column
  );
END
$$;

-- ----------------------------------------------------------------------------
-- updated_at trigger (shared)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- ============================================================================
-- organization — the tenant root. Its own id IS the tenant id.
-- ============================================================================
CREATE TABLE organization (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  country_code  char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  timezone      text NOT NULL,                      -- IANA, validated in app
  status        text NOT NULL DEFAULT 'provisioning'
                CHECK (status IN ('provisioning','pending_verification','configured','active','suspended','closed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE organization IS 'Tenant root (BRD §9.5 Tenant). RLS: id = app.current_tenant_id().';

CREATE TRIGGER organization_touch BEFORE UPDATE ON organization
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

SELECT app.enable_tenant_rls('organization', 'id');

-- ============================================================================
-- site — a branch/location of an organization (BR-002). Free Core = 1 site.
-- ============================================================================
CREATE TABLE site (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,15}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  timezone         text,                            -- NULL => inherit organization
  is_default       boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
CREATE UNIQUE INDEX site_one_default_per_org ON site (organization_id) WHERE is_default;
CREATE INDEX site_org_idx ON site (organization_id);

CREATE TRIGGER site_touch BEFORE UPDATE ON site
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

SELECT app.enable_tenant_rls('site');

-- ============================================================================
-- tenant_entitlement — paid modules as tenant attributes (BR-028). Checked
-- server-side only; nothing client-tamperable.
-- ============================================================================
CREATE TABLE tenant_entitlement (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  module           text NOT NULL CHECK (module ~ '^[a-z][a-z0-9_]{1,40}$'),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  valid_from       timestamptz NOT NULL DEFAULT now(),
  valid_to         timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, module)
);
CREATE INDEX tenant_entitlement_org_idx ON tenant_entitlement (organization_id);

CREATE TRIGGER tenant_entitlement_touch BEFORE UPDATE ON tenant_entitlement
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

SELECT app.enable_tenant_rls('tenant_entitlement');

-- ============================================================================
-- Privileges. ucms_app may read/write rows (subject to RLS) but may not alter
-- schema. Default privileges cover tables created by later migrations.
-- ============================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ucms_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ucms_app;
ALTER DEFAULT PRIVILEGES FOR ROLE ucms_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ucms_app;
ALTER DEFAULT PRIVILEGES FOR ROLE ucms_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO ucms_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO ucms_app;
ALTER DEFAULT PRIVILEGES FOR ROLE ucms_migrator IN SCHEMA app
  GRANT EXECUTE ON FUNCTIONS TO ucms_app;

-- enable_tenant_rls is DDL — the app role must never be able to call it.
REVOKE EXECUTE ON FUNCTION app.enable_tenant_rls(regclass, name) FROM ucms_app, PUBLIC;
