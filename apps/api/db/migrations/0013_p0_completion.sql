-- ============================================================================
-- 0013 — P0 completion (BRD §5): patient consent (FR-PAT-008), master data import
-- history (FR-ADM-016), full data export log (FR-PLT-015). Document templates (FR-ADM-011)
-- are effective-dated configuration (no table: config_setting already versions them).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Consent forms: the text a patient agrees to, per kind, versioned. A form is never edited —
-- a change is a new version; what a patient agreed to stays readable as it was.
-- ----------------------------------------------------------------------------
CREATE TABLE consent_form (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  kind             text NOT NULL CHECK (kind IN ('treatment', 'data_processing', 'communication')),
  version          integer NOT NULL CHECK (version >= 1),
  title            text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  body             text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 20000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL,
  UNIQUE (organization_id, kind, version),
  UNIQUE (organization_id, id, kind),
  FOREIGN KEY (organization_id, created_by) REFERENCES app_user (organization_id, id)
);
SELECT app.enable_tenant_rls('consent_form');
CREATE TRIGGER consent_form_append_only BEFORE UPDATE OR DELETE ON consent_form FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- The database numbers the versions (the next of its kind) and stamps when.
CREATE OR REPLACE FUNCTION app.consent_form_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- One writer of a kind's versions at a time: the next number is decided under this lock.
  PERFORM pg_advisory_xact_lock(hashtext('consent_form:' || NEW.organization_id::text || ':' || NEW.kind));
  NEW.version := coalesce((SELECT max(version) FROM consent_form WHERE organization_id = NEW.organization_id AND kind = NEW.kind), 0) + 1;
  -- The clock after the lock: versions and times go in the same order.
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER consent_form_guard BEFORE INSERT ON consent_form FOR EACH ROW EXECUTE FUNCTION app.consent_form_guard();

-- ----------------------------------------------------------------------------
-- Patient consent decisions (FR-PAT-008): append-only. The patient's status for a kind is
-- the latest decision; a withdrawal is a new decision, never an edit. What was agreed to is
-- the form version shown at the time.
-- ----------------------------------------------------------------------------
CREATE TABLE patient_consent (
  id                         uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id            uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  patient_id                 uuid NOT NULL,
  kind                       text NOT NULL CHECK (kind IN ('treatment', 'data_processing', 'communication')),
  form_id                    uuid NOT NULL,
  decision                   text NOT NULL CHECK (decision IN ('granted', 'refused', 'withdrawn')),
  -- Communication: the channels the patient agreed to be contacted on (granted only).
  channels                   text[] NOT NULL DEFAULT '{}',
  method                     text NOT NULL CHECK (method IN ('signed_paper', 'electronic', 'verbal')),
  signed_by                  text NOT NULL CHECK (signed_by IN ('patient', 'representative')),
  representative_name        text CHECK (representative_name IS NULL OR length(btrim(representative_name)) BETWEEN 1 AND 200),
  representative_relationship text CHECK (representative_relationship IS NULL OR length(btrim(representative_relationship)) BETWEEN 1 AND 100),
  note                       text CHECK (note IS NULL OR length(note) <= 1000),
  recorded_at                timestamptz NOT NULL DEFAULT now(),
  recorded_by                uuid NOT NULL,
  CONSTRAINT patient_consent_representative CHECK ((signed_by = 'representative') = (representative_name IS NOT NULL AND representative_relationship IS NOT NULL)),
  CONSTRAINT patient_consent_channels CHECK (
    channels <@ ARRAY['sms', 'email', 'phone', 'whatsapp', 'post']::text[]
    AND (kind = 'communication' AND decision = 'granted') = (cardinality(channels) > 0)),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, form_id, kind) REFERENCES consent_form (organization_id, id, kind),
  FOREIGN KEY (organization_id, recorded_by) REFERENCES app_user (organization_id, id)
);
SELECT app.enable_tenant_rls('patient_consent');
CREATE INDEX patient_consent_patient_idx ON patient_consent (organization_id, patient_id, kind, recorded_at DESC);
CREATE TRIGGER patient_consent_append_only BEFORE UPDATE OR DELETE ON patient_consent FOR EACH ROW EXECUTE FUNCTION app.append_only();

CREATE OR REPLACE FUNCTION app.patient_consent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_last text;
BEGIN
  -- Decisions of one patient on one kind are written one at a time, in order.
  PERFORM 1 FROM patient WHERE id = NEW.patient_id FOR UPDATE;
  -- The clock once the patient is locked, not the transaction's start: decisions recorded one
  -- after the other are ordered as they were recorded (the latest is the status).
  NEW.recorded_at := clock_timestamp();
  IF NEW.decision = 'withdrawn' THEN
    SELECT decision INTO v_last FROM patient_consent
     WHERE organization_id = NEW.organization_id AND patient_id = NEW.patient_id AND kind = NEW.kind
     ORDER BY recorded_at DESC, id DESC LIMIT 1;
    IF v_last IS DISTINCT FROM 'granted' THEN
      RAISE EXCEPTION 'CONSENT_NOT_GRANTED: only a consent that is in force can be withdrawn' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER patient_consent_guard BEFORE INSERT ON patient_consent FOR EACH ROW EXECUTE FUNCTION app.patient_consent_guard();
REVOKE UPDATE, DELETE ON consent_form, patient_consent FROM ucms_app;

-- ----------------------------------------------------------------------------
-- Master data imports (FR-ADM-016): one row per file committed — what, from which file
-- (its SHA-256), how many rows, what was created, by whom and when. All or nothing: a file
-- with an error creates nothing and leaves no row here. Kept as history (append-only).
-- ----------------------------------------------------------------------------
CREATE TABLE data_import (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  entity           text NOT NULL CHECK (entity IN ('patients', 'practitioners', 'services', 'tariffs', 'drugs', 'payers')),
  file_name        text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  file_sha256      text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  row_count        integer NOT NULL CHECK (row_count >= 1),
  created          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(created) = 'object'),
  imported_at      timestamptz NOT NULL DEFAULT now(),
  imported_by      uuid NOT NULL,
  FOREIGN KEY (organization_id, imported_by) REFERENCES app_user (organization_id, id)
);
CREATE INDEX data_import_recent_idx ON data_import (organization_id, imported_at DESC);
SELECT app.enable_tenant_rls('data_import');
CREATE TRIGGER data_import_append_only BEFORE UPDATE OR DELETE ON data_import FOR EACH ROW EXECUTE FUNCTION app.append_only();
REVOKE UPDATE, DELETE ON data_import FROM ucms_app;
