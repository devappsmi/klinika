-- ============================================================================
-- 0014 — Code sets bundled with UCMS (OD-05: bundled, not imported by each clinic;
-- FR-CLN-011 in the cloud: one shared system catalog, not a copy per clinic).
--
-- system_code_system / system_code hold reference data that is the same for every clinic:
-- no organization_id, no row-level security, READ-ONLY for the application role. They are
-- written only by the migrator role's loader (src/db/codesets.ts) from the files in
-- db/codesets/. A clinic chooses which bundled sets it codes with (configuration
-- clinical.bundled_code_sets); its own imported sets (code_system / code) keep working.
-- ============================================================================

CREATE TABLE system_code_system (
  id           uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('diagnosis', 'procedure')),
  key          text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9._-]{1,40}$'),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  version      text NOT NULL CHECK (length(version) BETWEEN 1 AND 40),
  publisher    text NOT NULL CHECK (length(publisher) BETWEEN 1 AND 200),
  -- How the content may be used (shown to the clinic; e.g. a licence still to obtain).
  licence      text NOT NULL CHECK (length(licence) BETWEEN 1 AND 500),
  -- The version new codings use; earlier versions stay for what was recorded with them.
  current      boolean NOT NULL DEFAULT false,
  code_count   integer NOT NULL DEFAULT 0 CHECK (code_count >= 0),
  -- SHA-256 of the bundled file it was loaded from: the loader reloads nothing twice.
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  loaded_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, version)
);
CREATE UNIQUE INDEX system_code_system_one_current ON system_code_system (key) WHERE current;

CREATE TABLE system_code (
  id         uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  system_id  uuid NOT NULL REFERENCES system_code_system(id) ON DELETE RESTRICT,
  code       text NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
  -- At most what a diagnosis row can hold (encounter_diagnosis.display ≤ 500).
  display    text NOT NULL CHECK (length(display) BETWEEN 1 AND 500),
  -- A code with no codes under it (WHO: a subcategory, or a category without any;
  -- ICD-10-CM: a billable code). Coding at the most specific level is usually required.
  leaf       boolean NOT NULL,
  search     text GENERATED ALWAYS AS (lower(code || ' ' || display)) STORED,
  UNIQUE (system_id, code)
);
-- Search indexes are PER SET, partial on system_id, created by the loader with each set
-- (src/db/codesets.ts): a clinic that codes with one set never scans another set's rows.
-- Per set: trigram GIN on `search` (words), trigram GiST on `search` (closest texts, KNN),
-- and the code without case or dot ("j069" finds J06.9).

-- Read-only for the application (the default privileges of 0001 granted it everything).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON system_code_system, system_code FROM ucms_app;

-- ----------------------------------------------------------------------------
-- A diagnosis coded from a bundled set points at the shared code; the code, its set@version
-- and its text are still copied onto the row (the record reads the same whatever happens
-- to catalogs later). At most one source: the clinic's own code, or a bundled one.
-- ----------------------------------------------------------------------------
ALTER TABLE encounter_diagnosis ADD COLUMN system_code_id uuid REFERENCES system_code(id);
ALTER TABLE encounter_diagnosis DROP CONSTRAINT diagnosis_coded_or_free;
ALTER TABLE encounter_diagnosis ADD CONSTRAINT diagnosis_coded_or_free CHECK (
  (code_id IS NULL OR system_code_id IS NULL)
  AND (code IS NULL) = (code_id IS NULL AND system_code_id IS NULL)
);

-- Favourite bundled codes, per practitioner (FR-CLN-004), next to favourite clinic codes.
CREATE TABLE system_code_favourite (
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL,
  system_code_id   uuid NOT NULL REFERENCES system_code(id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id, system_code_id),
  FOREIGN KEY (organization_id, user_id) REFERENCES app_user (organization_id, id) ON DELETE CASCADE
);
SELECT app.enable_tenant_rls('system_code_favourite');
