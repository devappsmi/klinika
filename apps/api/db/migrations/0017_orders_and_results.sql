-- ============================================================================
-- 0017 — Orders and results of diagnostic tests: laboratory and radiology (PO request, 16 Nov 2026;
-- FR-ORD-001…008, proposals in docs/Function-List §5.14, open decision OD-22).
--
--   diagnostic_test            the clinic's catalog of tests, each with an optional LOINC code (FR-ORD-002)
--   diagnostic_test_analyte    what a test measures: unit and reference range, optional LOINC (FR-ORD-005)
--   partner_lab                outside laboratories an order can be sent to (FR-ORD-003)
--   diagnostic_order           one test ordered from a visit; its status from ordered to resulted, or cancelled
--                              (FR-ORD-001, 003, 004); the doctor's "read" mark (FR-ORD-008)
--   diagnostic_result          one structured result line with its reference range and abnormal flag (FR-ORD-005, 006)
--   diagnostic_attachment      an outside result as a PDF, kept in the database and linked to the order (FR-ORD-007)
--
-- The database enforces the rules (CLAUDE.md rule 5), not only the application:
--   · an order starts as "ordered", on a visit in progress or signed, for that visit's patient and site;
--   · its status moves only ordered → in progress → resulted, or to cancelled (with a reason) from either of the first
--     two; a resulted order is marked "read" once (who and when) and is otherwise frozen; a cancelled order never changes;
--   · an order becomes "resulted" only with something to show: a result line or an attachment;
--   · result lines and attachments are append-only, written while the order is still open (lines) or not cancelled
--     (attachments); a numeric result outside its reference range cannot be stored without the low or high flag;
--   · an attachment is a real PDF (its first bytes), at most 5 MB, at most ten per order, the same file once;
--   · nothing is deleted (BR-016): the catalog is switched off, never removed, so history keeps its meaning.
-- Orders keep a snapshot of the test (code, name, LOINC) and result lines a snapshot of unit and range, so a later
-- change of the catalog never rewrites what was ordered or reported.
-- Expand-only: new tables; the previous application image is unaffected.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Catalog
-- ----------------------------------------------------------------------------
CREATE TABLE diagnostic_test (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  code             text NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  category         text NOT NULL CHECK (category IN ('laboratory', 'radiology')),
  loinc_code       text CHECK (loinc_code IS NULL OR loinc_code ~ '^[0-9]{1,7}-[0-9]$'),
  active           boolean NOT NULL DEFAULT true,
  name_search      text GENERATED ALWAYS AS (lower(code || ' ' || name)) STORED,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX diagnostic_test_code_uq ON diagnostic_test (organization_id, lower(code));
CREATE INDEX diagnostic_test_search_trgm ON diagnostic_test USING gin (name_search gin_trgm_ops);
CREATE TRIGGER diagnostic_test_touch BEFORE UPDATE ON diagnostic_test FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('diagnostic_test');

CREATE TABLE diagnostic_test_analyte (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  test_id          uuid NOT NULL,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  loinc_code       text CHECK (loinc_code IS NULL OR loinc_code ~ '^[0-9]{1,7}-[0-9]$'),
  unit             text CHECK (unit IS NULL OR length(unit) <= 30),
  ref_low          numeric(18,6),
  ref_high         numeric(18,6),
  ref_text         text CHECK (ref_text IS NULL OR length(ref_text) <= 200),
  sort             integer NOT NULL DEFAULT 0,
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, test_id) REFERENCES diagnostic_test (organization_id, id),
  CHECK (ref_low IS NULL OR ref_high IS NULL OR ref_low <= ref_high)
);
CREATE INDEX diagnostic_test_analyte_test_idx ON diagnostic_test_analyte (organization_id, test_id, sort);
CREATE TRIGGER diagnostic_test_analyte_touch BEFORE UPDATE ON diagnostic_test_analyte FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('diagnostic_test_analyte');

CREATE TABLE partner_lab (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  contact          text CHECK (contact IS NULL OR length(contact) <= 500),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX partner_lab_name_uq ON partner_lab (organization_id, lower(name));
CREATE TRIGGER partner_lab_touch BEFORE UPDATE ON partner_lab FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('partner_lab');

-- ----------------------------------------------------------------------------
-- Orders
-- ----------------------------------------------------------------------------
CREATE TABLE diagnostic_order (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id           uuid NOT NULL,
  patient_id        uuid NOT NULL,
  encounter_id      uuid NOT NULL,
  test_id           uuid NOT NULL,
  number            text NOT NULL,
  -- What was ordered, as it was when it was ordered.
  category          text NOT NULL CHECK (category IN ('laboratory', 'radiology')),
  test_code         text NOT NULL,
  test_name         text NOT NULL,
  test_loinc        text,
  destination       text NOT NULL CHECK (destination IN ('internal', 'partner')),
  partner_lab_id    uuid,
  partner_lab_name  text,
  status            text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'in_progress', 'resulted', 'cancelled')),
  note              text CHECK (note IS NULL OR length(note) <= 500),
  ordered_by        uuid NOT NULL,
  ordered_at        timestamptz NOT NULL DEFAULT now(),
  in_progress_at    timestamptz,
  in_progress_by    uuid,
  resulted_at       timestamptz,
  resulted_by       uuid,
  cancelled_at      timestamptz,
  cancelled_by      uuid,
  cancel_reason     text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  acknowledged_at   timestamptz,
  acknowledged_by   uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  row_version       integer NOT NULL DEFAULT 1,
  UNIQUE (organization_id, number),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id),
  FOREIGN KEY (organization_id, test_id) REFERENCES diagnostic_test (organization_id, id),
  FOREIGN KEY (organization_id, partner_lab_id) REFERENCES partner_lab (organization_id, id),
  FOREIGN KEY (organization_id, ordered_by) REFERENCES app_user (organization_id, id),
  CHECK ((destination = 'partner') = (partner_lab_id IS NOT NULL))
);
CREATE INDEX diagnostic_order_patient_idx ON diagnostic_order (organization_id, patient_id, ordered_at DESC);
CREATE INDEX diagnostic_order_encounter_idx ON diagnostic_order (organization_id, encounter_id);
CREATE INDEX diagnostic_order_site_idx ON diagnostic_order (organization_id, site_id, ordered_at DESC, id DESC);
CREATE INDEX diagnostic_order_open_idx ON diagnostic_order (organization_id, site_id) WHERE status IN ('ordered', 'in_progress');
CREATE INDEX diagnostic_order_unread_idx ON diagnostic_order (organization_id, site_id) WHERE status = 'resulted' AND acknowledged_at IS NULL;
CREATE TRIGGER diagnostic_order_touch BEFORE UPDATE ON diagnostic_order FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('diagnostic_order');

CREATE OR REPLACE FUNCTION app.diagnostic_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_enc    record;
  changed  text[];
  allowed  text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ordered' OR NEW.in_progress_at IS NOT NULL OR NEW.resulted_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL
       OR NEW.acknowledged_at IS NOT NULL OR NEW.cancel_reason IS NOT NULL THEN
      RAISE EXCEPTION 'ORDER_STATE: an order starts as ordered' USING ERRCODE = 'UC001';
    END IF;
    -- The visit is share-locked, so cancelling it at the same moment waits for this order or sees it.
    SELECT status, patient_id, site_id INTO v_enc FROM encounter WHERE id = NEW.encounter_id FOR SHARE;
    IF NOT FOUND OR v_enc.patient_id IS DISTINCT FROM NEW.patient_id OR v_enc.site_id IS DISTINCT FROM NEW.site_id THEN
      RAISE EXCEPTION 'ORDER_STATE: an order belongs to the patient and the site of its visit' USING ERRCODE = 'UC001';
    END IF;
    IF v_enc.status NOT IN ('in_progress', 'finalized', 'amended') THEN
      RAISE EXCEPTION 'ENCOUNTER_STATE: tests are ordered from a visit that is in progress or signed' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  SELECT coalesce(array_agg(o.key), '{}') INTO changed
    FROM jsonb_each(to_jsonb(OLD)) o JOIN jsonb_each(to_jsonb(NEW)) n USING (key)
   WHERE o.value IS DISTINCT FROM n.value AND o.key NOT IN ('updated_at', 'row_version');

  IF changed && ARRAY['id', 'organization_id', 'site_id', 'patient_id', 'encounter_id', 'test_id', 'number', 'category', 'test_code',
                      'test_name', 'test_loinc', 'destination', 'partner_lab_id', 'partner_lab_name', 'note', 'ordered_by', 'ordered_at', 'created_at'] THEN
    RAISE EXCEPTION 'ORDER_LOCKED: what was ordered, for whom and by whom never changes' USING ERRCODE = 'UC001';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'ordered' AND NEW.status IN ('in_progress', 'resulted', 'cancelled'))
    OR (OLD.status = 'in_progress' AND NEW.status IN ('resulted', 'cancelled'))) THEN
    RAISE EXCEPTION 'ORDER_STATE: a % order cannot become %', OLD.status, NEW.status USING ERRCODE = 'UC001';
  END IF;

  IF OLD.status = 'resulted' THEN
    -- Frozen, except for the doctor's "read" mark, once.
    allowed := ARRAY['acknowledged_at', 'acknowledged_by'];
    IF NOT (changed <@ allowed) THEN
      RAISE EXCEPTION 'ORDER_LOCKED: a resulted order changes only by being marked as read' USING ERRCODE = 'UC001';
    END IF;
    IF changed && allowed AND (OLD.acknowledged_at IS NOT NULL OR NEW.acknowledged_at IS NULL OR NEW.acknowledged_by IS NULL) THEN
      RAISE EXCEPTION 'ORDER_STATE: a result is marked as read once, with who and when' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'cancelled' THEN
    IF changed <> '{}' THEN
      RAISE EXCEPTION 'ORDER_LOCKED: a cancelled order stays as it was' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  -- ordered or in progress
  IF changed && ARRAY['acknowledged_at', 'acknowledged_by'] THEN
    RAISE EXCEPTION 'ORDER_STATE: only a result is marked as read' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.status = OLD.status THEN
    IF changed <> '{}' THEN
      RAISE EXCEPTION 'ORDER_STATE: the steps of an order are written only by taking that step' USING ERRCODE = 'UC001';
    END IF;
  ELSIF NEW.status = 'in_progress' THEN
    allowed := ARRAY['status', 'in_progress_at', 'in_progress_by'];
    IF NEW.in_progress_at IS NULL OR NEW.in_progress_by IS NULL THEN
      RAISE EXCEPTION 'ORDER_STATE: starting an order records who and when' USING ERRCODE = 'UC001';
    END IF;
  ELSIF NEW.status = 'resulted' THEN
    allowed := ARRAY['status', 'resulted_at', 'resulted_by'];
    IF NEW.resulted_at IS NULL OR NEW.resulted_by IS NULL THEN
      RAISE EXCEPTION 'ORDER_STATE: a result records who reported it and when' USING ERRCODE = 'UC001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM diagnostic_result WHERE order_id = NEW.id)
       AND NOT EXISTS (SELECT 1 FROM diagnostic_attachment WHERE order_id = NEW.id) THEN
      RAISE EXCEPTION 'ORDER_STATE: an order is resulted with a result line or an attached report' USING ERRCODE = 'UC001';
    END IF;
  ELSE -- cancelled
    allowed := ARRAY['status', 'cancelled_at', 'cancelled_by', 'cancel_reason'];
    IF NEW.cancelled_at IS NULL OR NEW.cancelled_by IS NULL OR NEW.cancel_reason IS NULL OR length(btrim(NEW.cancel_reason)) < 3 THEN
      RAISE EXCEPTION 'ORDER_STATE: a cancellation records who, when and why' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  IF allowed IS NOT NULL AND NOT (changed <@ allowed) THEN
    RAISE EXCEPTION 'ORDER_STATE: the steps of an order are written only by taking that step' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER diagnostic_order_guard BEFORE INSERT OR UPDATE ON diagnostic_order FOR EACH ROW EXECUTE FUNCTION app.diagnostic_order_guard();

-- ----------------------------------------------------------------------------
-- Results: structured lines
-- ----------------------------------------------------------------------------
CREATE TABLE diagnostic_result (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  order_id         uuid NOT NULL,
  analyte_id       uuid,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  loinc_code       text CHECK (loinc_code IS NULL OR loinc_code ~ '^[0-9]{1,7}-[0-9]$'),
  value_numeric    numeric(18,6),
  value_text       text CHECK (value_text IS NULL OR length(value_text) <= 4000),
  unit             text CHECK (unit IS NULL OR length(unit) <= 30),
  ref_low          numeric(18,6),
  ref_high         numeric(18,6),
  ref_text         text CHECK (ref_text IS NULL OR length(ref_text) <= 200),
  flag             text CHECK (flag IS NULL OR flag IN ('low', 'high', 'abnormal', 'normal')),
  sort             integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  FOREIGN KEY (organization_id, order_id) REFERENCES diagnostic_order (organization_id, id),
  FOREIGN KEY (organization_id, analyte_id) REFERENCES diagnostic_test_analyte (organization_id, id),
  CHECK (value_numeric IS NOT NULL OR value_text IS NOT NULL),
  CHECK (ref_low IS NULL OR ref_high IS NULL OR ref_low <= ref_high),
  -- A number outside its reference range is flagged: it cannot be stored as normal or unflagged.
  CHECK (value_numeric IS NULL
         OR ((ref_low IS NULL OR value_numeric >= ref_low OR flag IS NOT DISTINCT FROM 'low')
         AND (ref_high IS NULL OR value_numeric <= ref_high OR flag IS NOT DISTINCT FROM 'high')))
);
CREATE INDEX diagnostic_result_order_idx ON diagnostic_result (organization_id, order_id, sort);
SELECT app.enable_tenant_rls('diagnostic_result');

CREATE OR REPLACE FUNCTION app.diagnostic_result_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_order record;
BEGIN
  SELECT status, test_id INTO v_order FROM diagnostic_order WHERE id = NEW.order_id FOR SHARE;
  IF NOT FOUND OR v_order.status NOT IN ('ordered', 'in_progress') THEN
    RAISE EXCEPTION 'ORDER_STATE: results are recorded while the order is open, once' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.analyte_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM diagnostic_test_analyte WHERE id = NEW.analyte_id AND test_id = v_order.test_id) THEN
    RAISE EXCEPTION 'ORDER_STATE: a result line is for a measure of the ordered test' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER diagnostic_result_guard BEFORE INSERT ON diagnostic_result FOR EACH ROW EXECUTE FUNCTION app.diagnostic_result_guard();
CREATE TRIGGER diagnostic_result_append_only BEFORE UPDATE OR DELETE ON diagnostic_result FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- ----------------------------------------------------------------------------
-- Results: an outside report as a PDF
-- ----------------------------------------------------------------------------
CREATE TABLE diagnostic_attachment (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  order_id         uuid NOT NULL,
  file_name        text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  content_type     text NOT NULL CHECK (content_type = 'application/pdf'),
  size_bytes       integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  data             bytea NOT NULL,
  uploaded_by      uuid NOT NULL,
  uploaded_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, order_id) REFERENCES diagnostic_order (organization_id, id),
  CHECK (octet_length(data) = size_bytes),
  CHECK (substring(data FROM 1 FOR 5) = '\x255044462d'::bytea) -- "%PDF-"
);
CREATE UNIQUE INDEX diagnostic_attachment_once_uq ON diagnostic_attachment (organization_id, order_id, sha256);
CREATE INDEX diagnostic_attachment_order_idx ON diagnostic_attachment (organization_id, order_id, uploaded_at);
SELECT app.enable_tenant_rls('diagnostic_attachment');

CREATE OR REPLACE FUNCTION app.diagnostic_attachment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
  v_read   timestamptz;
BEGIN
  -- The order row is locked, so two reports inserted at the same moment cannot both pass the count below.
  SELECT status, acknowledged_at INTO v_status, v_read FROM diagnostic_order WHERE id = NEW.order_id FOR UPDATE;
  IF v_status IS NULL OR v_status = 'cancelled' THEN
    RAISE EXCEPTION 'ORDER_STATE: a report is attached to an order that is not cancelled' USING ERRCODE = 'UC001';
  END IF;
  -- The doctor has read the result as it was: a report that arrives later would change it without anyone noticing.
  IF v_read IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_STATE: no report is attached after the result was marked as read' USING ERRCODE = 'UC001';
  END IF;
  IF (SELECT count(*) FROM diagnostic_attachment WHERE order_id = NEW.order_id) >= 10 THEN
    RAISE EXCEPTION 'ATTACHMENT_LIMIT: at most ten reports are attached to an order' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER diagnostic_attachment_guard BEFORE INSERT ON diagnostic_attachment FOR EACH ROW EXECUTE FUNCTION app.diagnostic_attachment_guard();
CREATE TRIGGER diagnostic_attachment_append_only BEFORE UPDATE OR DELETE ON diagnostic_attachment FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- ----------------------------------------------------------------------------
-- BR-016: nothing is deleted; results and reports are never changed.
-- ----------------------------------------------------------------------------
REVOKE DELETE ON diagnostic_test, diagnostic_test_analyte, partner_lab, diagnostic_order FROM ucms_app;
REVOKE UPDATE, DELETE ON diagnostic_result, diagnostic_attachment FROM ucms_app;
