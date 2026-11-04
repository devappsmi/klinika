-- ============================================================================
-- 0006 — Core clinical flow (Phase 2 MVP slice: patient → queue → encounter → Rx → sign-off)
--   FR-PAT-001…007, 011, 012 · FR-APT-005…007, 012 · FR-CLN-001…011, 013…016, 018
--   FR-RX-001…006, 008, 009 · FR-ADM-010 (practitioner registry, minimal) · G-6 read log
--
-- Rules carried into the database, not just the application:
--   * Every table carries organization_id and is RLS ENABLED + FORCED (BR-031, G-1/G-2).
--   * Every relation between tenant rows is a COMPOSITE foreign key (organization_id, id).
--     PostgreSQL checks foreign keys without RLS, so a single-column FK would let a row of
--     clinic A point at a guessed id of clinic B. The composite key makes that impossible.
--   * Finalized clinical content cannot be changed silently (BR-007, FR-CLN-009): triggers
--     refuse edits of a finalized/amended/closed/cancelled encounter and of its diagnoses,
--     procedures and vital signs — unless the transaction is the correction flow, which sets
--     app.encounter_correction (SET LOCAL) to that encounter's id and writes a new version.
--   * Medical record numbers are immutable (FR-PAT-001).
--   * No hard delete of clinical records (BR-016): the app role has no DELETE on patients,
--     allergies, history, encounters, vital signs, prescriptions, versions, addenda, queue.
--     Mistakes are marked entered_in_error / cancelled, never removed.
--   * Signed versions and addenda are append-only.
-- Expand-only (BR-033).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Composite-key targets on existing tenant tables (expand-only: indexes, no change of data).
CREATE UNIQUE INDEX IF NOT EXISTS site_org_id_uq ON site (organization_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS app_user_org_id_uq ON app_user (organization_id, id);
ALTER TABLE site ADD CONSTRAINT site_org_id_key UNIQUE USING INDEX site_org_id_uq;
ALTER TABLE app_user ADD CONSTRAINT app_user_org_id_key UNIQUE USING INDEX app_user_org_id_uq;

-- Errors raised by the lock triggers carry SQLSTATE UC001 so the API can answer 409.
CREATE OR REPLACE FUNCTION app.correction_target() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.encounter_correction', true), '')
$$;

-- ----------------------------------------------------------------------------
-- Per-tenant counters (MRN, queue numbers, prescription numbers)
-- ----------------------------------------------------------------------------
CREATE TABLE org_counter (
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  scope            text NOT NULL,               -- 'mrn' | 'rx' | 'queue:<site uuid>'
  period           text NOT NULL DEFAULT '',    -- '' or a service date 'YYYY-MM-DD'
  value            bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, scope, period)
);
SELECT app.enable_tenant_rls('org_counter');

-- ----------------------------------------------------------------------------
-- Practitioner registry (FR-ADM-010, minimal). A practitioner is a clinic user with a
-- profession and, optionally, a professional licence. BR-022: when the clinic turns
-- licence enforcement on, clinical sign-off requires an unexpired licence.
-- ----------------------------------------------------------------------------
CREATE TABLE practitioner (
  organization_id     uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL,
  profession          text NOT NULL CHECK (profession IN ('physician','nurse','midwife','dentist','pharmacist','clinical_officer','other')),
  license_number      text CHECK (license_number IS NULL OR length(license_number) BETWEEN 1 AND 100),
  license_issuer      text CHECK (license_issuer IS NULL OR length(license_issuer) <= 200),
  license_expires_on  date,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  PRIMARY KEY (organization_id, user_id),
  FOREIGN KEY (organization_id, user_id) REFERENCES app_user (organization_id, id) ON DELETE CASCADE
);
CREATE TRIGGER practitioner_touch BEFORE UPDATE ON practitioner FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('practitioner');

-- ----------------------------------------------------------------------------
-- Patient (FR-PAT-001…007, 011, 012)
-- ----------------------------------------------------------------------------
CREATE TABLE patient (
  id                       uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id          uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id                  uuid NOT NULL,                       -- registered at
  mrn                      text NOT NULL CHECK (length(mrn) BETWEEN 1 AND 40),
  given_name               text CHECK (given_name IS NULL OR length(given_name) <= 200),
  family_name              text CHECK (family_name IS NULL OR length(family_name) <= 200),
  sex                      text NOT NULL DEFAULT 'unknown' CHECK (sex IN ('female','male','other','unknown')),
  date_of_birth            date CHECK (date_of_birth IS NULL OR date_of_birth > '1850-01-01'),
  birth_date_estimated     boolean NOT NULL DEFAULT false,
  phone                    text CHECK (phone IS NULL OR length(phone) <= 40),
  email                    text CHECK (email IS NULL OR length(email) <= 254),
  address                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- FR-PAT-012: urgent/unidentified patients are served and billed; the flag stays until completed.
  identity_incomplete      boolean NOT NULL DEFAULT false,
  -- 'unknown' (never asked) is NOT the same as 'no_known' (asked: none). Only 'recorded'
  -- or 'no_known' count as reviewed for the prescribing allergy gate.
  allergy_status           text NOT NULL DEFAULT 'unknown' CHECK (allergy_status IN ('unknown','no_known','recorded')),
  status                   text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','deceased')),
  name_search              text GENERATED ALWAYS AS (lower(coalesce(given_name, '') || ' ' || coalesce(family_name, ''))) STORED,
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               uuid,
  row_version              integer NOT NULL DEFAULT 1,
  CONSTRAINT patient_has_a_name CHECK (identity_incomplete OR given_name IS NOT NULL OR family_name IS NOT NULL),
  UNIQUE (organization_id, mrn),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id)
);
CREATE INDEX patient_name_trgm ON patient USING gin (name_search gin_trgm_ops);
CREATE INDEX patient_dob_idx ON patient (organization_id, date_of_birth);
CREATE INDEX patient_phone_idx ON patient (organization_id, regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'));
CREATE TRIGGER patient_touch BEFORE UPDATE ON patient FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE OR REPLACE FUNCTION app.patient_mrn_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.mrn IS DISTINCT FROM OLD.mrn THEN
    RAISE EXCEPTION 'MRN_IMMUTABLE: a medical record number never changes' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER patient_mrn_immutable BEFORE UPDATE ON patient FOR EACH ROW EXECUTE FUNCTION app.patient_mrn_immutable();
SELECT app.enable_tenant_rls('patient');

-- Configured identifier types (config 'identifiers.patient_types'): one value per type per
-- patient; uniqueness is copied from the type's rule at write time so the database itself
-- refuses a second patient with the same unique identifier (race-free).
CREATE TABLE patient_identifier (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  patient_id        uuid NOT NULL,
  type_key          text NOT NULL CHECK (type_key ~ '^[a-z][a-z0-9_]{1,30}$'),
  value             text NOT NULL CHECK (length(value) BETWEEN 1 AND 100),
  normalized_value  text NOT NULL,
  enforce_unique    boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (patient_id, type_key),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id)
);
CREATE UNIQUE INDEX patient_identifier_unique_value ON patient_identifier (organization_id, type_key, normalized_value) WHERE enforce_unique;
CREATE INDEX patient_identifier_lookup ON patient_identifier (organization_id, normalized_value);
SELECT app.enable_tenant_rls('patient_identifier');

-- FR-PAT-006 / FR-CLN-006
CREATE TABLE allergy (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  patient_id       uuid NOT NULL,
  category         text NOT NULL CHECK (category IN ('medication','food','environment','other')),
  substance        text NOT NULL CHECK (length(substance) BETWEEN 1 AND 200),
  reaction         text CHECK (reaction IS NULL OR length(reaction) <= 500),
  severity         text NOT NULL DEFAULT 'unknown' CHECK (severity IN ('mild','moderate','severe','unknown')),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','entered_in_error')),
  source           text NOT NULL DEFAULT 'patient' CHECK (source IN ('patient','family','record','clinician','other')),
  noted_on         date,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  recorded_by      uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id)
);
CREATE INDEX allergy_patient_idx ON allergy (organization_id, patient_id) WHERE status = 'active';
CREATE TRIGGER allergy_touch BEFORE UPDATE ON allergy FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('allergy');

-- FR-CLN-014 medical history (past illness, medication, surgery, family, social)
CREATE TABLE patient_history (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  patient_id       uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('condition','medication','surgery','family','social','other')),
  description      text NOT NULL CHECK (length(description) BETWEEN 1 AND 1000),
  onset            text CHECK (onset IS NULL OR length(onset) <= 100),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','resolved','entered_in_error')),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  recorded_by      uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id)
);
CREATE INDEX patient_history_patient_idx ON patient_history (organization_id, patient_id);
CREATE TRIGGER patient_history_touch BEFORE UPDATE ON patient_history FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('patient_history');

-- ----------------------------------------------------------------------------
-- Coding catalogs (FR-CLN-011). Imported per clinic — no bundled code set until OD-05
-- (licensing) is decided. Free-text diagnoses are always possible (FR-CLN-004).
-- ----------------------------------------------------------------------------
CREATE TABLE code_system (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  kind             text NOT NULL CHECK (kind IN ('diagnosis','procedure')),
  key              text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9._-]{1,40}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  version          text NOT NULL CHECK (length(version) BETWEEN 1 AND 40),
  active           boolean NOT NULL DEFAULT true,
  code_count       integer NOT NULL DEFAULT 0,
  imported_at      timestamptz NOT NULL DEFAULT now(),
  imported_by      uuid,
  UNIQUE (organization_id, key, version),
  UNIQUE (organization_id, id)
);
SELECT app.enable_tenant_rls('code_system');

CREATE TABLE code (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  code_system_id   uuid NOT NULL,
  code             text NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
  display          text NOT NULL CHECK (length(display) BETWEEN 1 AND 500),
  search           text GENERATED ALWAYS AS (lower(code || ' ' || display)) STORED,
  UNIQUE (code_system_id, code),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, code_system_id) REFERENCES code_system (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX code_search_trgm ON code USING gin (search gin_trgm_ops);
CREATE INDEX code_prefix_idx ON code (organization_id, code_system_id, lower(code) text_pattern_ops);
SELECT app.enable_tenant_rls('code');

-- FR-CLN-004 "with favourites" — per practitioner.
CREATE TABLE code_favourite (
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL,
  code_id          uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id, code_id),
  FOREIGN KEY (organization_id, user_id) REFERENCES app_user (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, code_id) REFERENCES code (organization_id, id) ON DELETE CASCADE
);
SELECT app.enable_tenant_rls('code_favourite');

-- ----------------------------------------------------------------------------
-- Medication catalog (FR-RX-001) — clinic-managed; optional external code.
-- ----------------------------------------------------------------------------
CREATE TABLE medication (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  generic_name     text CHECK (generic_name IS NULL OR length(generic_name) <= 200),
  form             text CHECK (form IS NULL OR length(form) <= 60),
  strength         text CHECK (strength IS NULL OR length(strength) <= 60),
  dispense_unit    text CHECK (dispense_unit IS NULL OR length(dispense_unit) <= 30),
  default_route    text CHECK (default_route IS NULL OR length(default_route) <= 40),
  external_code    text CHECK (external_code IS NULL OR length(external_code) <= 60),
  external_system  text CHECK (external_system IS NULL OR length(external_system) <= 60),
  active           boolean NOT NULL DEFAULT true,
  name_search      text GENERATED ALWAYS AS (lower(name || ' ' || coalesce(generic_name, '') || ' ' || coalesce(strength, ''))) STORED,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX medication_identity_uq ON medication (organization_id, lower(name), lower(coalesce(strength, '')), lower(coalesce(form, '')));
CREATE INDEX medication_search_trgm ON medication USING gin (name_search gin_trgm_ops);
CREATE TRIGGER medication_touch BEFORE UPDATE ON medication FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('medication');

-- ----------------------------------------------------------------------------
-- Queue (FR-APT-005…007, 012). A walk-in is a ticket, never a fictitious appointment.
-- Creating the ticket IS the check-in (recorded once: arrived_at, immutable).
-- ----------------------------------------------------------------------------
CREATE TABLE queue_ticket (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id       uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id               uuid NOT NULL,
  service_date          date NOT NULL,                 -- in the site's time zone
  number                integer NOT NULL CHECK (number > 0),
  label                 text NOT NULL,
  patient_id            uuid NOT NULL,
  practitioner_user_id  uuid,                          -- requested/assigned practitioner, optional
  kind                  text NOT NULL DEFAULT 'walk_in' CHECK (kind IN ('walk_in','appointment')),
  priority              text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','urgent')),
  reason                text CHECK (reason IS NULL OR length(reason) <= 500),
  status                text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','called','in_consultation','completed','cancelled','no_show')),
  arrived_at            timestamptz NOT NULL DEFAULT now(),
  called_at             timestamptz,
  called_by             uuid,
  completed_at          timestamptz,
  cancel_reason         text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  encounter_id          uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, site_id, service_date, number),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, practitioner_user_id) REFERENCES app_user (organization_id, id)
);
-- One active ticket per patient per site per day: a double click cannot queue someone twice.
CREATE UNIQUE INDEX queue_ticket_one_active ON queue_ticket (organization_id, site_id, service_date, patient_id) WHERE status IN ('waiting','called','in_consultation');
CREATE INDEX queue_ticket_board ON queue_ticket (organization_id, site_id, service_date, status);
CREATE TRIGGER queue_ticket_touch BEFORE UPDATE ON queue_ticket FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE OR REPLACE FUNCTION app.queue_arrival_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.arrived_at IS DISTINCT FROM OLD.arrived_at OR NEW.number IS DISTINCT FROM OLD.number OR NEW.patient_id IS DISTINCT FROM OLD.patient_id THEN
    RAISE EXCEPTION 'QUEUE_TICKET_IMMUTABLE: check-in time, number and patient are recorded once' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER queue_ticket_immutable BEFORE UPDATE ON queue_ticket FOR EACH ROW EXECUTE FUNCTION app.queue_arrival_immutable();
SELECT app.enable_tenant_rls('queue_ticket');

-- ----------------------------------------------------------------------------
-- Encounter (FR-CLN-001, 003, 005, 008, 013) — states per BRD §7.1:
--   draft (pre-consultation: triage/vitals) → in_progress → finalized → amended → closed
--   cancelled = administrative, only before finalization; content is kept (BR-016).
-- ----------------------------------------------------------------------------
CREATE TABLE encounter (
  id                       uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id          uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id                  uuid NOT NULL,
  patient_id               uuid NOT NULL,
  practitioner_user_id     uuid NOT NULL,              -- responsible practitioner
  queue_ticket_id          uuid,
  status                   text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('draft','in_progress','finalized','amended','closed','cancelled')),
  chief_complaint          text CHECK (chief_complaint IS NULL OR length(chief_complaint) <= 2000),
  reason_for_visit         text CHECK (reason_for_visit IS NULL OR length(reason_for_visit) <= 2000),
  -- SOAP + plan sections (FR-CLN-003/005): {subjective, objective, assessment, plan, education, followUp}
  note                     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Allergy acknowledgement gate (design direction 03): when, and by whom, the allergies
  -- shown at the top of the encounter were explicitly acknowledged.
  allergies_reviewed_at    timestamptz,
  allergies_reviewed_by    uuid,
  started_at               timestamptz NOT NULL DEFAULT now(),
  finalized_at             timestamptz,
  finalized_by             uuid,
  version                  integer NOT NULL DEFAULT 0,  -- number of signed versions
  closed_at                timestamptz,
  cancelled_at             timestamptz,
  cancel_reason            text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               uuid,
  row_version              integer NOT NULL DEFAULT 1,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, practitioner_user_id) REFERENCES app_user (organization_id, id),
  FOREIGN KEY (organization_id, queue_ticket_id) REFERENCES queue_ticket (organization_id, id)
);
CREATE INDEX encounter_patient_idx ON encounter (organization_id, patient_id, started_at DESC);
CREATE INDEX encounter_open_idx ON encounter (organization_id, site_id, status) WHERE status IN ('draft','in_progress');
-- At most one open encounter per queue ticket.
CREATE UNIQUE INDEX encounter_one_per_ticket ON encounter (organization_id, queue_ticket_id) WHERE queue_ticket_id IS NOT NULL AND status <> 'cancelled';
CREATE TRIGGER encounter_touch BEFORE UPDATE ON encounter FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
ALTER TABLE queue_ticket ADD CONSTRAINT queue_ticket_encounter_fk FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id);

CREATE OR REPLACE FUNCTION app.encounter_locked(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT status IN ('finalized','amended','closed','cancelled') FROM encounter WHERE id = p_id), false)
$$;

-- Finalized content is immutable except through the correction flow (BR-007).
-- Deny by default: every column that changed must be one this transition may change.
--   draft → in_progress (take-over) | cancelled        in_progress → finalized | cancelled
--   finalized/amended → closed                          finalized/amended → amended (correction only)
--   closed, cancelled → nothing
CREATE OR REPLACE FUNCTION app.encounter_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- coalesce: outside a correction the setting is NULL, and NOT NULL would skip the lock.
  correcting boolean := coalesce(app.correction_target() = OLD.id::text, false);
  changed    text[];
  allowed    text[];
BEGIN
  SELECT coalesce(array_agg(o.key), '{}') INTO changed
    FROM jsonb_each(to_jsonb(OLD)) o JOIN jsonb_each(to_jsonb(NEW)) n USING (key)
   WHERE o.value IS DISTINCT FROM n.value AND o.key NOT IN ('updated_at', 'updated_by', 'row_version');

  IF changed && ARRAY['id', 'organization_id', 'site_id', 'patient_id', 'started_at', 'created_at', 'created_by'] THEN
    RAISE EXCEPTION 'ENCOUNTER_LOCKED: the patient, site and start of an encounter never change' USING ERRCODE = 'UC001';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('in_progress', 'cancelled'))
    OR (OLD.status = 'in_progress' AND NEW.status IN ('finalized', 'cancelled'))
    OR (OLD.status IN ('finalized', 'amended') AND NEW.status = 'closed')
    OR (OLD.status = 'finalized' AND NEW.status = 'amended' AND correcting)) THEN
    RAISE EXCEPTION 'ENCOUNTER_STATE: a % encounter cannot become %', OLD.status, NEW.status USING ERRCODE = 'UC001';
  END IF;

  IF OLD.status IN ('draft', 'in_progress') THEN
    IF NEW.status = 'finalized' THEN
      IF NEW.version <> 1 OR NEW.finalized_at IS NULL OR NEW.finalized_by IS NULL THEN
        RAISE EXCEPTION 'ENCOUNTER_STATE: signing records version 1, who signed and when' USING ERRCODE = 'UC001';
      END IF;
    ELSIF changed && ARRAY['version', 'finalized_at', 'finalized_by', 'closed_at'] THEN
      RAISE EXCEPTION 'ENCOUNTER_STATE: signing fields are written only by signing' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.status = 'cancelled' THEN
      IF NEW.cancelled_at IS NULL OR NEW.cancel_reason IS NULL THEN
        RAISE EXCEPTION 'ENCOUNTER_STATE: a cancellation records when and why' USING ERRCODE = 'UC001';
      END IF;
    ELSIF changed && ARRAY['cancelled_at', 'cancel_reason'] THEN
      RAISE EXCEPTION 'ENCOUNTER_STATE: cancellation fields are written only by cancelling' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  -- Signed or cancelled.
  IF correcting AND OLD.status IN ('finalized', 'amended') AND NEW.status = 'amended' THEN
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'ENCOUNTER_STATE: a correction adds exactly one version' USING ERRCODE = 'UC001';
    END IF;
    allowed := ARRAY['status', 'chief_complaint', 'reason_for_visit', 'note', 'version'];
  ELSIF OLD.status IN ('finalized', 'amended') AND NEW.status = 'closed' THEN
    allowed := ARRAY['status', 'closed_at'];
  ELSE
    allowed := '{}';
  END IF;
  IF NOT (changed <@ allowed) THEN
    RAISE EXCEPTION 'ENCOUNTER_LOCKED: a signed encounter is corrected through a new version or an addendum' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER encounter_guard BEFORE UPDATE ON encounter FOR EACH ROW EXECUTE FUNCTION app.encounter_guard();

-- Same protection for rows that belong to an encounter.
CREATE OR REPLACE FUNCTION app.encounter_child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_enc uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.encounter_id ELSE NEW.encounter_id END;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.encounter_id IS DISTINCT FROM NEW.encounter_id AND OLD.encounter_id IS NOT NULL
     AND app.encounter_locked(OLD.encounter_id) AND app.correction_target() IS DISTINCT FROM OLD.encounter_id::text THEN
    RAISE EXCEPTION 'ENCOUNTER_LOCKED' USING ERRCODE = 'UC001';
  END IF;
  IF v_enc IS NOT NULL AND app.encounter_locked(v_enc) AND app.correction_target() IS DISTINCT FROM v_enc::text THEN
    RAISE EXCEPTION 'ENCOUNTER_LOCKED: this encounter is signed; record a correction or an addendum' USING ERRCODE = 'UC001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
SELECT app.enable_tenant_rls('encounter');

-- FR-CLN-004 diagnoses — coded (from an imported catalog) or free text; one primary.
CREATE TABLE encounter_diagnosis (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  encounter_id     uuid NOT NULL,
  code_id          uuid,
  code_system      text,                -- snapshot: key@version
  code             text,                -- snapshot
  display          text NOT NULL CHECK (length(display) BETWEEN 1 AND 500),
  rank             text NOT NULL DEFAULT 'secondary' CHECK (rank IN ('primary','secondary')),
  certainty        text NOT NULL DEFAULT 'confirmed' CHECK (certainty IN ('confirmed','provisional','differential')),
  note             text CHECK (note IS NULL OR length(note) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  CONSTRAINT diagnosis_coded_or_free CHECK ((code_id IS NULL) = (code IS NULL)),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id),
  FOREIGN KEY (organization_id, code_id) REFERENCES code (organization_id, id)
);
CREATE UNIQUE INDEX encounter_one_primary_dx ON encounter_diagnosis (encounter_id) WHERE rank = 'primary';
CREATE INDEX encounter_diagnosis_enc_idx ON encounter_diagnosis (organization_id, encounter_id);
CREATE TRIGGER encounter_diagnosis_guard BEFORE INSERT OR UPDATE OR DELETE ON encounter_diagnosis FOR EACH ROW EXECUTE FUNCTION app.encounter_child_guard();
SELECT app.enable_tenant_rls('encounter_diagnosis');

-- FR-CLN-015 procedures / treatments performed.
CREATE TABLE encounter_procedure (
  id                  uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  encounter_id        uuid NOT NULL,
  code_id             uuid,
  code_system         text,
  code                text,
  display             text NOT NULL CHECK (length(display) BETWEEN 1 AND 500),
  performer_user_id   uuid,
  performed_at        timestamptz NOT NULL DEFAULT now(),
  note                text CHECK (note IS NULL OR length(note) <= 1000),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  CONSTRAINT procedure_coded_or_free CHECK ((code_id IS NULL) = (code IS NULL)),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id),
  FOREIGN KEY (organization_id, code_id) REFERENCES code (organization_id, id),
  FOREIGN KEY (organization_id, performer_user_id) REFERENCES app_user (organization_id, id)
);
CREATE INDEX encounter_procedure_enc_idx ON encounter_procedure (organization_id, encounter_id);
CREATE TRIGGER encounter_procedure_guard BEFORE INSERT OR UPDATE OR DELETE ON encounter_procedure FOR EACH ROW EXECUTE FUNCTION app.encounter_child_guard();
SELECT app.enable_tenant_rls('encounter_procedure');

-- FR-CLN-002 vital signs as a TIME SERIES (BRD v1.3 §5.5): one row per measurement, in a
-- canonical unit; a blood pressure reading is two rows sharing panel_id.
CREATE TABLE vital_sign (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id          uuid NOT NULL,
  patient_id       uuid NOT NULL,
  encounter_id     uuid,
  panel_id         uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('bp_systolic','bp_diastolic','heart_rate','respiratory_rate','temperature','spo2','weight','height','pain_score','blood_glucose')),
  value            numeric(10,3) NOT NULL,
  unit             text NOT NULL,          -- canonical: mmHg, /min, Cel, %, kg, cm, {score}, mmol/L
  measured_at      timestamptz NOT NULL,
  status           text NOT NULL DEFAULT 'final' CHECK (status IN ('final','entered_in_error')),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  recorded_by      uuid,
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id)
);
CREATE INDEX vital_sign_series ON vital_sign (organization_id, patient_id, kind, measured_at DESC);
CREATE INDEX vital_sign_enc_idx ON vital_sign (organization_id, encounter_id);
CREATE TRIGGER vital_sign_guard BEFORE INSERT OR UPDATE OR DELETE ON vital_sign FOR EACH ROW EXECUTE FUNCTION app.encounter_child_guard();
SELECT app.enable_tenant_rls('vital_sign');

-- Signed versions (FR-CLN-009): the complete content as signed. Append-only.
CREATE TABLE encounter_version (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  encounter_id     uuid NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  kind             text NOT NULL CHECK (kind IN ('final','correction')),
  reason           text CHECK (reason IS NULL OR length(reason) <= 1000),
  content          jsonb NOT NULL,
  signed_by        uuid NOT NULL,
  signed_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (encounter_id, version),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id)
);
SELECT app.enable_tenant_rls('encounter_version');

CREATE TABLE encounter_addendum (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  encounter_id     uuid NOT NULL,
  text             text NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
  author_user_id   uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id)
);
CREATE INDEX encounter_addendum_enc_idx ON encounter_addendum (organization_id, encounter_id, created_at);
SELECT app.enable_tenant_rls('encounter_addendum');

CREATE OR REPLACE FUNCTION app.append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY: % rows are never changed or removed', TG_TABLE_NAME USING ERRCODE = 'UC001';
END $$;
CREATE TRIGGER encounter_version_append_only BEFORE UPDATE OR DELETE ON encounter_version FOR EACH ROW EXECUTE FUNCTION app.append_only();
CREATE TRIGGER encounter_addendum_append_only BEFORE UPDATE OR DELETE ON encounter_addendum FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- A version is written only by signing (version 1) or by a correction (the next number, inside
-- the correction transaction) — always the number the encounter itself now carries. Nobody can
-- slip in a later "latest version" for the summary to pick up.
CREATE OR REPLACE FUNCTION app.encounter_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status  text;
  v_version integer;
BEGIN
  SELECT status, version INTO v_status, v_version FROM encounter WHERE id = NEW.encounter_id;
  IF v_status IS NULL OR NEW.version IS DISTINCT FROM v_version
     OR (NEW.kind = 'final' AND (NEW.version <> 1 OR v_status <> 'finalized'))
     OR (NEW.kind = 'correction' AND (NEW.version < 2 OR v_status <> 'amended' OR app.correction_target() IS DISTINCT FROM NEW.encounter_id::text)) THEN
    RAISE EXCEPTION 'VERSION_INVALID: a signed version is written only by signing or correcting the encounter' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER encounter_version_guard BEFORE INSERT ON encounter_version FOR EACH ROW EXECUTE FUNCTION app.encounter_version_guard();

CREATE OR REPLACE FUNCTION app.encounter_addendum_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM encounter WHERE id = NEW.encounter_id AND status IN ('finalized', 'amended', 'closed')) THEN
    RAISE EXCEPTION 'ENCOUNTER_STATE: addenda are added to signed encounters' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER encounter_addendum_guard BEFORE INSERT ON encounter_addendum FOR EACH ROW EXECUTE FUNCTION app.encounter_addendum_guard();

-- ----------------------------------------------------------------------------
-- Prescription (FR-RX-002…006, 008, 009). States: draft → finalized → cancelled
-- (dispensing states arrive with pharmacy in Phase 3). Finalized = immutable; correct by
-- cancelling and prescribing again.
-- ----------------------------------------------------------------------------
CREATE TABLE prescription (
  id                       uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id          uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id                  uuid NOT NULL,
  patient_id               uuid NOT NULL,
  encounter_id             uuid NOT NULL,
  prescriber_user_id       uuid NOT NULL,
  number                   text NOT NULL,
  status                   text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','finalized','cancelled')),
  note                     text CHECK (note IS NULL OR length(note) <= 1000),
  -- FR-RX-005: allergies were shown as a hard warning; the prescriber's explicit answer.
  allergy_review           jsonb,
  finalized_at             timestamptz,
  finalized_by             uuid,
  cancelled_at             timestamptz,
  cancelled_by             uuid,
  cancel_reason            text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  row_version              integer NOT NULL DEFAULT 1,
  UNIQUE (organization_id, number),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id),
  FOREIGN KEY (organization_id, prescriber_user_id) REFERENCES app_user (organization_id, id)
);
CREATE INDEX prescription_patient_idx ON prescription (organization_id, patient_id, created_at DESC);
CREATE INDEX prescription_enc_idx ON prescription (organization_id, encounter_id);
CREATE TRIGGER prescription_touch BEFORE UPDATE ON prescription FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- A prescription belongs to an encounter and follows it: written while the encounter is open,
-- signed (with the prescriber's allergy review) while it is open, never edited once signed.
-- Cancelling a signed prescription stays possible after the visit is signed — it is a status
-- with a reason and a trail, never an edit of what was prescribed.
CREATE OR REPLACE FUNCTION app.prescription_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_enc text;
  v_open boolean;
BEGIN
  SELECT status INTO v_enc FROM encounter WHERE id = NEW.encounter_id;
  v_open := v_enc IN ('draft', 'in_progress');
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.finalized_at IS NOT NULL OR NEW.allergy_review IS NOT NULL OR NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a prescription starts as a draft' USING ERRCODE = 'UC001';
    END IF;
    IF NOT coalesce(v_open, false) THEN
      RAISE EXCEPTION 'ENCOUNTER_LOCKED: prescriptions are written during an open encounter' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.number IS DISTINCT FROM OLD.number OR NEW.site_id IS DISTINCT FROM OLD.site_id
     OR NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.encounter_id IS DISTINCT FROM OLD.encounter_id
     OR NEW.prescriber_user_id IS DISTINCT FROM OLD.prescriber_user_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'PRESCRIPTION_LOCKED: number, patient, encounter and prescriber never change' USING ERRCODE = 'UC001';
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a cancelled prescription stays as it was' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.status = 'cancelled' AND (NEW.cancelled_at IS NULL OR NEW.cancel_reason IS NULL) THEN
    RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a cancellation records when and why' USING ERRCODE = 'UC001';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status <> 'cancelled' AND NOT coalesce(v_open, false) THEN
      RAISE EXCEPTION 'ENCOUNTER_LOCKED: this encounter is no longer open' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.status = 'finalized' THEN
      IF NEW.allergy_review IS NULL OR NEW.finalized_at IS NULL OR NEW.finalized_by IS DISTINCT FROM NEW.prescriber_user_id THEN
        RAISE EXCEPTION 'PRESCRIPTION_LOCKED: signing records the prescriber''s allergy review, who and when' USING ERRCODE = 'UC001';
      END IF;
    ELSIF NEW.finalized_at IS NOT NULL OR NEW.finalized_by IS NOT NULL OR NEW.allergy_review IS NOT NULL THEN
      RAISE EXCEPTION 'PRESCRIPTION_LOCKED: signing fields are written only by signing' USING ERRCODE = 'UC001';
    END IF;
  END IF;

  IF OLD.status = 'finalized' THEN
    IF NEW.status <> 'cancelled'
       OR NEW.note IS DISTINCT FROM OLD.note OR NEW.allergy_review IS DISTINCT FROM OLD.allergy_review
       OR NEW.finalized_at IS DISTINCT FROM OLD.finalized_at OR NEW.finalized_by IS DISTINCT FROM OLD.finalized_by THEN
      RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a finalized prescription is cancelled and prescribed again, never edited' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prescription_guard BEFORE INSERT OR UPDATE ON prescription FOR EACH ROW EXECUTE FUNCTION app.prescription_guard();
SELECT app.enable_tenant_rls('prescription');

CREATE TABLE prescription_item (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  prescription_id   uuid NOT NULL,
  medication_id     uuid,
  medication_name   text NOT NULL CHECK (length(medication_name) BETWEEN 1 AND 200),
  form              text CHECK (form IS NULL OR length(form) <= 60),
  strength          text CHECK (strength IS NULL OR length(strength) <= 60),
  dose              numeric(12,3) CHECK (dose IS NULL OR dose > 0),
  dose_unit         text CHECK (dose_unit IS NULL OR length(dose_unit) <= 30),
  frequency         text CHECK (frequency IS NULL OR length(frequency) <= 60),
  route             text CHECK (route IS NULL OR length(route) <= 40),
  duration          numeric(8,2) CHECK (duration IS NULL OR duration > 0),
  duration_unit     text CHECK (duration_unit IS NULL OR duration_unit IN ('day','week','month')),
  quantity          numeric(12,3) CHECK (quantity IS NULL OR quantity > 0),
  quantity_unit     text CHECK (quantity_unit IS NULL OR length(quantity_unit) <= 30),
  as_needed         boolean NOT NULL DEFAULT false,
  instructions      text CHECK (instructions IS NULL OR length(instructions) <= 1000),
  sort              integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, prescription_id) REFERENCES prescription (organization_id, id),
  FOREIGN KEY (organization_id, medication_id) REFERENCES medication (organization_id, id)
);
CREATE INDEX prescription_item_rx_idx ON prescription_item (organization_id, prescription_id);

CREATE OR REPLACE FUNCTION app.prescription_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_rx uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.prescription_id ELSE NEW.prescription_id END;
  v_status text;
BEGIN
  SELECT status INTO v_status FROM prescription WHERE id = v_rx;
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'PRESCRIPTION_LOCKED: items change only while the prescription is a draft' USING ERRCODE = 'UC001';
  END IF;
  -- An item cannot be moved out of a signed prescription either.
  IF TG_OP = 'UPDATE' AND OLD.prescription_id IS DISTINCT FROM NEW.prescription_id THEN
    SELECT status INTO v_status FROM prescription WHERE id = OLD.prescription_id;
    IF v_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'PRESCRIPTION_LOCKED: items change only while the prescription is a draft' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER prescription_item_guard BEFORE INSERT OR UPDATE OR DELETE ON prescription_item FOR EACH ROW EXECUTE FUNCTION app.prescription_item_guard();
SELECT app.enable_tenant_rls('prescription_item');

-- ----------------------------------------------------------------------------
-- BR-016: no hard delete of clinical records by the application, ever. Drafts' child rows
-- (a diagnosis removed before signing, a prescription line) stay deletable — they were
-- never part of a signed record, and the lock triggers stop it once they are. A patient
-- identifier (a mistyped passport number) is demographic data and may be removed; the
-- audit row keeps the old value.
-- ----------------------------------------------------------------------------
REVOKE DELETE ON patient, allergy, patient_history, queue_ticket, encounter, vital_sign,
                 encounter_version, encounter_addendum, prescription FROM ucms_app;
REVOKE UPDATE ON encounter_version, encounter_addendum FROM ucms_app;
