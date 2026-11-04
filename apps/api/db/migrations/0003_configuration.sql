-- ============================================================================
-- 0003 — Organization profile, sites, versioned configuration (WS-3)
--   FR-ADM-001 clinic setup · FR-ADM-006 localization & regulatory parameters
--   FR-ADM-017 configuration change history · BR-015 effective-dated config
--   FR-LOC-002 regional formats · FR-LOC-003 identifier types · FR-LOC-005 record-keeping
--
-- Expand-only: columns are added nullable/defaulted, nothing is dropped (BR-033).
-- ============================================================================

-- btree_gist lets an EXCLUDE constraint combine equality on uuid/text with range overlap.
-- It is a trusted extension, so the database owner (ucms_migrator) may create it.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ----------------------------------------------------------------------------
-- organization — clinic profile (ticket hp7 AC-2)
-- ----------------------------------------------------------------------------
ALTER TABLE organization
  ADD COLUMN IF NOT EXISTS legal_name              text,
  ADD COLUMN IF NOT EXISTS address                 jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {line1,line2,city,region,postalCode,countryCode}
  ADD COLUMN IF NOT EXISTS phone                   text,
  ADD COLUMN IF NOT EXISTS email                   text,
  ADD COLUMN IF NOT EXISTS website                 text,
  ADD COLUMN IF NOT EXISTS facility_identifier     text,    -- licence / registration number as issued locally
  ADD COLUMN IF NOT EXISTS facility_identifier_label text;  -- what the clinic calls it ("SIO", "NPI", "CQC ID", …)

-- ----------------------------------------------------------------------------
-- site — profile + deactivation without deletion (hp7 AC-3)
-- ----------------------------------------------------------------------------
ALTER TABLE site
  ADD COLUMN IF NOT EXISTS address         jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS phone           text,
  ADD COLUMN IF NOT EXISTS email           text,
  ADD COLUMN IF NOT EXISTS status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  ADD COLUMN IF NOT EXISTS deactivated_at  timestamptz;

-- The default site can never be the one deactivated.
CREATE OR REPLACE FUNCTION app.site_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'inactive' AND NEW.is_default THEN
    RAISE EXCEPTION 'The default site cannot be deactivated' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'inactive' AND OLD.status = 'active' THEN NEW.deactivated_at := now(); END IF;
  IF NEW.status = 'active' THEN NEW.deactivated_at := NULL; END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER site_guard BEFORE UPDATE ON site FOR EACH ROW EXECUTE FUNCTION app.site_guard();

-- ============================================================================
-- config_setting — effective-dated, versioned configuration (BR-015, FR-ADM-017)
--
-- One row = one value of one key for one scope over one half-open interval
-- [effective_from, effective_to). effective_to NULL = open-ended.
-- Reads are always "as of a timestamp": tstzrange(effective_from, effective_to) @> $asOf.
-- Site rows override organization rows for that site; missing rows fall back to the
-- catalog default in code (src/config/config-catalog.ts), which is conservative by design.
--
-- Overlap is impossible by construction: the EXCLUDE constraint below is the database's
-- guarantee, not application validation (ticket hpb AC-5).
-- ============================================================================
CREATE TABLE config_setting (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  site_id          uuid REFERENCES site(id) ON DELETE CASCADE,       -- NULL = organization scope
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  value            jsonb NOT NULL,
  effective_from   timestamptz NOT NULL,
  effective_to     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES app_user(id),
  note             text,
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  -- site_id NULL must still collide with site_id NULL: fold it to a sentinel.
  EXCLUDE USING gist (
    organization_id WITH =,
    COALESCE(site_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =,
    key WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  )
);
CREATE INDEX config_setting_lookup_idx ON config_setting (organization_id, key, effective_from DESC);
CREATE INDEX config_setting_site_idx ON config_setting (site_id) WHERE site_id IS NOT NULL;
SELECT app.enable_tenant_rls('config_setting');

COMMENT ON TABLE config_setting IS
  'Effective-dated configuration. Read as-of a timestamp; never "current value". Overlap is prevented by the EXCLUDE constraint.';
