-- ============================================================================
-- 0009 — Pharmacy and stock (BRD §4.5, UC-04; FR-PHM-001…009; BR-016, BR-018, BR-024; UAT-009)
--
-- Stock is held per site in batches (batch number + expiry date). Every change of a batch's
-- quantity is a row of the stock ledger, written by the database itself from the document
-- that caused it — a goods receipt line, a dispensing line, an adjustment or stock-count line —
-- so the ledger is complete and append-only whatever the service does (FR-PHM-006, BR-024).
-- The database refuses what must never happen:
--   · a batch below zero — dispensing or adjusting more than is on hand (FR-PHM-004);
--   · dispensing from an expired batch, judged by the site's calendar (FR-PHM-005);
--   · dispensing more of a prescription line than was prescribed, from a prescription that is
--     not finalized, already closed, or cancelled; a substitution without the prescriber's
--     approval recorded (UC-04);
--   · a stock count posted against a quantity that changed since it was counted;
--   · a ledger row, a batch quantity or a document line written any other way, or changed
--     afterwards; anything deleted (BR-016);
--   · cancelling a prescription that has nothing left to dispense;
--   · billing one dispensed line twice, or for more than was dispensed (BR-018).
-- Prescription states (BRD §7.1) Partially Dispensed / Dispensed are derived from these rows.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- The site's calendar in SQL — the same rule as the application's siteTimeZone():
-- the site's own zone, else the configured `localization.timezone` (site row, then clinic
-- row, effective now), else UTC.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.site_timezone(p_site uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT s.timezone FROM site s WHERE s.id = p_site),
    (SELECT c.value #>> '{}' FROM config_setting c
      WHERE c.key = 'localization.timezone' AND (c.site_id = p_site OR c.site_id IS NULL)
        AND c.effective_from <= now() AND (c.effective_to IS NULL OR c.effective_to > now())
      ORDER BY c.site_id NULLS LAST LIMIT 1),
    'UTC')
$$;

CREATE OR REPLACE FUNCTION app.site_today(p_site uuid) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE app.site_timezone(p_site))::date
$$;

-- ----------------------------------------------------------------------------
-- FR-PHM-001: the medication catalog doubles as the drug & consumables master.
-- ----------------------------------------------------------------------------
ALTER TABLE medication
  ADD COLUMN item_type text NOT NULL DEFAULT 'drug' CHECK (item_type IN ('drug', 'consumable')),
  -- FR-PHM-008: alert when a site's usable stock is at or below this (dispense units).
  ADD COLUMN min_stock numeric(12,3) CHECK (min_stock IS NULL OR (min_stock >= 0 AND min_stock <= 1000000));

-- ----------------------------------------------------------------------------
-- Batches (FR-PHM-005). One row per site × item × batch number; the quantity on hand is
-- maintained by the ledger only.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_batch (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id          uuid NOT NULL,
  medication_id    uuid NOT NULL,
  batch_no         text NOT NULL CHECK (length(batch_no) BETWEEN 1 AND 60 AND batch_no = btrim(batch_no)),
  expiry_date      date NOT NULL CHECK (expiry_date BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  on_hand          numeric(12,3) NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- BR-024: stock is never negative — the last line of defence behind the ledger trigger.
  CONSTRAINT stock_batch_never_negative CHECK (on_hand >= 0 AND on_hand <= 100000000),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, medication_id) REFERENCES medication (organization_id, id)
);
CREATE UNIQUE INDEX stock_batch_identity_uq ON stock_batch (organization_id, site_id, medication_id, upper(batch_no));
CREATE INDEX stock_batch_fefo_idx ON stock_batch (organization_id, site_id, medication_id, expiry_date) WHERE on_hand > 0;
CREATE TRIGGER stock_batch_touch BEFORE UPDATE ON stock_batch FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE OR REPLACE FUNCTION app.stock_batch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.on_hand <> 0 THEN
      RAISE EXCEPTION 'STOCK_LEDGER: a batch starts empty; stock arrives through a goods receipt' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'on_hand' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'on_hand' - 'updated_at') THEN
    RAISE EXCEPTION 'BATCH_LOCKED: a batch''s number, item, site and expiry never change' USING ERRCODE = 'UC001';
  END IF;
  -- Only the ledger trigger moves stock (a direct UPDATE runs at depth 1).
  IF NEW.on_hand IS DISTINCT FROM OLD.on_hand AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'STOCK_LEDGER: stock changes only through a receipt, a dispensing or an adjustment' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_batch_guard BEFORE INSERT OR UPDATE ON stock_batch FOR EACH ROW EXECUTE FUNCTION app.stock_batch_guard();
SELECT app.enable_tenant_rls('stock_batch');

-- ----------------------------------------------------------------------------
-- Goods receipt (FR-PHM-002): supplier, batch, expiry, quantity and cost. Posted once, never
-- edited — a wrong receipt is corrected by an adjustment with a reason.
-- ----------------------------------------------------------------------------
CREATE TABLE goods_receipt (
  id                 uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id            uuid NOT NULL,
  number             text NOT NULL CHECK (length(number) BETWEEN 1 AND 40),
  supplier_name      text NOT NULL CHECK (length(supplier_name) BETWEEN 1 AND 200),
  supplier_ref       text CHECK (supplier_ref IS NULL OR length(supplier_ref) <= 100),
  received_on        date NOT NULL CHECK (received_on >= DATE '2000-01-01'),
  currency           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  currency_decimals  smallint NOT NULL CHECK (currency_decimals BETWEEN 0 AND 4),
  note               text CHECK (note IS NULL OR length(note) <= 1000),
  request_id         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid NOT NULL,
  UNIQUE (organization_id, number),
  UNIQUE (organization_id, request_id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, created_by) REFERENCES app_user (organization_id, id)
);
CREATE INDEX goods_receipt_site_idx ON goods_receipt (organization_id, site_id, received_on DESC);

CREATE OR REPLACE FUNCTION app.goods_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.received_on > app.site_today(NEW.site_id) THEN
    RAISE EXCEPTION 'RECEIPT_DATE_FUTURE: goods are received today or earlier' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.created_at <> now() THEN
    RAISE EXCEPTION 'RECEIPT_LOCKED: a receipt is recorded when it is posted' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER goods_receipt_guard BEFORE INSERT ON goods_receipt FOR EACH ROW EXECUTE FUNCTION app.goods_receipt_guard();
SELECT app.enable_tenant_rls('goods_receipt');

CREATE TABLE goods_receipt_line (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  receipt_id        uuid NOT NULL,
  batch_id          uuid NOT NULL,
  medication_id     uuid NOT NULL,
  quantity          numeric(12,3) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  total_cost_minor  bigint NOT NULL CHECK (total_cost_minor >= 0 AND total_cost_minor <= 1000000000000),
  sort              integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, receipt_id) REFERENCES goods_receipt (organization_id, id),
  FOREIGN KEY (organization_id, batch_id) REFERENCES stock_batch (organization_id, id),
  FOREIGN KEY (organization_id, medication_id) REFERENCES medication (organization_id, id)
);
CREATE INDEX goods_receipt_line_receipt_idx ON goods_receipt_line (organization_id, receipt_id, sort);
CREATE INDEX goods_receipt_line_batch_idx ON goods_receipt_line (organization_id, batch_id);

CREATE OR REPLACE FUNCTION app.goods_receipt_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  b record;
BEGIN
  SELECT site_id, created_at INTO r FROM goods_receipt WHERE id = NEW.receipt_id;
  IF r.created_at IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'RECEIPT_LOCKED: lines are posted with their receipt, never added later' USING ERRCODE = 'UC001';
  END IF;
  SELECT site_id, medication_id, expiry_date INTO b FROM stock_batch WHERE id = NEW.batch_id;
  IF b.site_id IS DISTINCT FROM r.site_id OR b.medication_id IS DISTINCT FROM NEW.medication_id THEN
    RAISE EXCEPTION 'RECEIPT_INVALID: a line receives the batch of its own item at the receipt''s site' USING ERRCODE = 'UC001';
  END IF;
  IF b.expiry_date < app.site_today(r.site_id) THEN
    RAISE EXCEPTION 'BATCH_EXPIRED: an expired batch is not received into stock' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER goods_receipt_line_guard BEFORE INSERT ON goods_receipt_line FOR EACH ROW EXECUTE FUNCTION app.goods_receipt_line_guard();
SELECT app.enable_tenant_rls('goods_receipt_line');

-- ----------------------------------------------------------------------------
-- Dispensing (FR-PHM-003, UC-04). One dispensing = one visit of the patient to the pharmacy
-- counter for one prescription: lines per batch handed out, and optionally the decision that
-- the rest will not be dispensed (closes the prescription, with a reason).
-- ----------------------------------------------------------------------------
CREATE TABLE dispense (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id           uuid NOT NULL,
  number            text NOT NULL CHECK (length(number) BETWEEN 1 AND 40),
  prescription_id   uuid NOT NULL,
  patient_id        uuid NOT NULL,
  encounter_id      uuid NOT NULL,
  closes_remainder  boolean NOT NULL DEFAULT false,
  close_reason      text CHECK (close_reason IS NULL OR length(close_reason) BETWEEN 3 AND 500),
  note              text CHECK (note IS NULL OR length(note) <= 1000),
  -- The pharmacist confirmed reviewing the patient's allergies; the reason to go on past a
  -- match on a medication the prescriber did not choose (a substitution).
  allergy_override_reason text CHECK (allergy_override_reason IS NULL OR length(allergy_override_reason) BETWEEN 3 AND 500),
  request_id        uuid NOT NULL,
  dispensed_by      uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dispense_close_reason CHECK (closes_remainder = (close_reason IS NOT NULL)),
  UNIQUE (organization_id, number),
  UNIQUE (organization_id, request_id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, prescription_id) REFERENCES prescription (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id),
  FOREIGN KEY (organization_id, dispensed_by) REFERENCES app_user (organization_id, id)
);
CREATE INDEX dispense_rx_idx ON dispense (organization_id, prescription_id);
CREATE INDEX dispense_site_idx ON dispense (organization_id, site_id, created_at DESC);
CREATE INDEX dispense_encounter_idx ON dispense (organization_id, encounter_id);

CREATE OR REPLACE FUNCTION app.dispense_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rx record;
  v_enc text;
BEGIN
  IF NEW.created_at <> now() THEN
    RAISE EXCEPTION 'DISPENSE_LOCKED: a dispensing is recorded when it happens' USING ERRCODE = 'UC001';
  END IF;
  -- Share-locks the prescription: a cancellation waits for this dispensing, or this dispensing
  -- sees the cancellation.
  SELECT status, site_id, patient_id, encounter_id INTO rx FROM prescription WHERE id = NEW.prescription_id FOR SHARE;
  IF rx.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRESCRIPTION_CANCELLED: the prescriber cancelled this prescription' USING ERRCODE = 'UC001';
  END IF;
  IF rx.status IS DISTINCT FROM 'finalized' THEN
    RAISE EXCEPTION 'PRESCRIPTION_NOT_FINAL: only a finalized prescription is dispensed' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.site_id IS DISTINCT FROM rx.site_id OR NEW.patient_id IS DISTINCT FROM rx.patient_id OR NEW.encounter_id IS DISTINCT FROM rx.encounter_id THEN
    RAISE EXCEPTION 'DISPENSE_INVALID: a dispensing belongs to its prescription''s patient, visit and site' USING ERRCODE = 'UC001';
  END IF;
  SELECT status INTO v_enc FROM encounter WHERE id = rx.encounter_id;
  IF v_enc = 'cancelled' THEN
    RAISE EXCEPTION 'ENCOUNTER_CANCELLED: the visit of this prescription was cancelled' USING ERRCODE = 'UC001';
  END IF;
  IF EXISTS (SELECT 1 FROM dispense d WHERE d.prescription_id = NEW.prescription_id AND d.closes_remainder) THEN
    RAISE EXCEPTION 'PRESCRIPTION_CLOSED: the rest of this prescription was closed and is not dispensed' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dispense_guard BEFORE INSERT ON dispense FOR EACH ROW EXECUTE FUNCTION app.dispense_guard();
SELECT app.enable_tenant_rls('dispense');

-- prescription_item had no (organization_id, id) key until now; the composite FK below needs it.
ALTER TABLE prescription_item ADD CONSTRAINT prescription_item_org_id_uq UNIQUE (organization_id, id);

CREATE TABLE dispense_line (
  id                       uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id          uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  dispense_id              uuid NOT NULL,
  prescription_item_id     uuid NOT NULL,
  medication_id            uuid NOT NULL,
  batch_id                 uuid NOT NULL,
  quantity                 numeric(12,3) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  -- UC-04: another item than the prescribed one, with the prescriber's approval recorded.
  substitution             boolean NOT NULL DEFAULT false,
  substitution_reason      text CHECK (substitution_reason IS NULL OR length(substitution_reason) BETWEEN 3 AND 500),
  substitution_approved_by uuid,
  sort                     integer NOT NULL DEFAULT 0,
  created_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dispense_line_substitution CHECK (
    (substitution AND substitution_reason IS NOT NULL AND substitution_approved_by IS NOT NULL)
    OR (NOT substitution AND substitution_reason IS NULL AND substitution_approved_by IS NULL)),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, dispense_id) REFERENCES dispense (organization_id, id),
  FOREIGN KEY (organization_id, prescription_item_id) REFERENCES prescription_item (organization_id, id),
  FOREIGN KEY (organization_id, medication_id) REFERENCES medication (organization_id, id),
  FOREIGN KEY (organization_id, batch_id) REFERENCES stock_batch (organization_id, id),
  FOREIGN KEY (organization_id, substitution_approved_by) REFERENCES app_user (organization_id, id)
);
CREATE INDEX dispense_line_dispense_idx ON dispense_line (organization_id, dispense_id, sort);
CREATE INDEX dispense_line_item_idx ON dispense_line (organization_id, prescription_item_id);

CREATE OR REPLACE FUNCTION app.dispense_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d record;
  it record;
  b record;
  v_done numeric;
BEGIN
  SELECT prescription_id, site_id, created_at INTO d FROM dispense WHERE id = NEW.dispense_id;
  IF d.created_at IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'DISPENSE_LOCKED: lines are recorded with their dispensing, never added later' USING ERRCODE = 'UC001';
  END IF;
  -- Row-locks the prescription line, so two counters dispensing it at once queue up.
  SELECT prescription_id, medication_id, quantity INTO it FROM prescription_item WHERE id = NEW.prescription_item_id FOR UPDATE;
  IF it.prescription_id IS DISTINCT FROM d.prescription_id THEN
    RAISE EXCEPTION 'DISPENSE_INVALID: a line dispenses an item of this prescription' USING ERRCODE = 'UC001';
  END IF;
  SELECT site_id, medication_id INTO b FROM stock_batch WHERE id = NEW.batch_id;
  IF b.site_id IS DISTINCT FROM d.site_id OR b.medication_id IS DISTINCT FROM NEW.medication_id THEN
    RAISE EXCEPTION 'DISPENSE_INVALID: a line takes a batch of the dispensed item at the dispensing site' USING ERRCODE = 'UC001';
  END IF;
  IF it.medication_id IS NOT NULL AND it.medication_id <> NEW.medication_id AND NOT NEW.substitution THEN
    RAISE EXCEPTION 'SUBSTITUTION_APPROVAL_REQUIRED: another item than the prescribed one needs the prescriber''s approval' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.substitution AND it.medication_id IS NOT DISTINCT FROM NEW.medication_id THEN
    RAISE EXCEPTION 'DISPENSE_INVALID: the prescribed item itself is not a substitution' USING ERRCODE = 'UC001';
  END IF;
  SELECT coalesce(sum(quantity), 0) INTO v_done FROM dispense_line WHERE prescription_item_id = NEW.prescription_item_id;
  IF it.quantity IS NULL OR v_done + NEW.quantity > it.quantity THEN
    RAISE EXCEPTION 'DISPENSE_EXCEEDS_PRESCRIBED: more than the prescribed quantity is never dispensed' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dispense_line_guard BEFORE INSERT ON dispense_line FOR EACH ROW EXECUTE FUNCTION app.dispense_line_guard();
SELECT app.enable_tenant_rls('dispense_line');

-- ----------------------------------------------------------------------------
-- Adjustments and stock counts (FR-PHM-009): a reason always; a count states the quantity the
-- counter saw in the system, and is refused if stock moved since.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_adjustment (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id          uuid NOT NULL,
  number           text NOT NULL CHECK (length(number) BETWEEN 1 AND 40),
  kind             text NOT NULL CHECK (kind IN ('adjustment', 'opname')),
  reason           text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  request_id       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL,
  UNIQUE (organization_id, number),
  UNIQUE (organization_id, request_id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, created_by) REFERENCES app_user (organization_id, id)
);
CREATE INDEX stock_adjustment_site_idx ON stock_adjustment (organization_id, site_id, created_at DESC);

CREATE OR REPLACE FUNCTION app.stock_adjustment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_at <> now() THEN
    RAISE EXCEPTION 'ADJUSTMENT_LOCKED: an adjustment is recorded when it is posted' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_guard BEFORE INSERT ON stock_adjustment FOR EACH ROW EXECUTE FUNCTION app.stock_adjustment_guard();
SELECT app.enable_tenant_rls('stock_adjustment');

CREATE TABLE stock_adjustment_line (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  adjustment_id     uuid NOT NULL,
  batch_id          uuid NOT NULL,
  -- What the system showed when the person counted or decided (checked against the batch).
  system_quantity   numeric(12,3) NOT NULL CHECK (system_quantity >= 0),
  -- A stock count: what was physically there. Null for an adjustment.
  counted_quantity  numeric(12,3) CHECK (counted_quantity IS NULL OR (counted_quantity >= 0 AND counted_quantity <= 100000000)),
  -- The change to stock (counted − system for a count; may be 0 when the count matched).
  quantity          numeric(12,3) NOT NULL CHECK (quantity BETWEEN -100000000 AND 100000000),
  sort              integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (adjustment_id, batch_id),
  FOREIGN KEY (organization_id, adjustment_id) REFERENCES stock_adjustment (organization_id, id),
  FOREIGN KEY (organization_id, batch_id) REFERENCES stock_batch (organization_id, id)
);
CREATE INDEX stock_adjustment_line_batch_idx ON stock_adjustment_line (organization_id, batch_id);

CREATE OR REPLACE FUNCTION app.stock_adjustment_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a record;
  b record;
BEGIN
  SELECT site_id, kind, created_at INTO a FROM stock_adjustment WHERE id = NEW.adjustment_id;
  IF a.created_at IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'ADJUSTMENT_LOCKED: lines are posted with their adjustment, never added later' USING ERRCODE = 'UC001';
  END IF;
  SELECT site_id, on_hand INTO b FROM stock_batch WHERE id = NEW.batch_id FOR UPDATE;
  IF b.site_id IS DISTINCT FROM a.site_id THEN
    RAISE EXCEPTION 'ADJUSTMENT_INVALID: a line adjusts a batch of the adjustment''s site' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.system_quantity <> b.on_hand THEN
    RAISE EXCEPTION 'STOCK_CHANGED: stock of this batch moved since it was counted; count it again' USING ERRCODE = 'UC001';
  END IF;
  IF a.kind = 'opname' THEN
    IF NEW.counted_quantity IS NULL OR NEW.quantity <> NEW.counted_quantity - NEW.system_quantity THEN
      RAISE EXCEPTION 'ADJUSTMENT_INVALID: a stock count states the counted quantity; the change is counted − system' USING ERRCODE = 'UC001';
    END IF;
  ELSIF NEW.counted_quantity IS NOT NULL OR NEW.quantity = 0 THEN
    RAISE EXCEPTION 'ADJUSTMENT_INVALID: an adjustment changes stock by a quantity other than zero' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_line_guard BEFORE INSERT ON stock_adjustment_line FOR EACH ROW EXECUTE FUNCTION app.stock_adjustment_line_guard();
SELECT app.enable_tenant_rls('stock_adjustment_line');

-- ----------------------------------------------------------------------------
-- The stock ledger (FR-PHM-006, BR-024): written only by the triggers below, from the document
-- line that caused it; balance_after is the batch's quantity right after the movement.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_movement (
  id                  uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  seq                 bigint GENERATED ALWAYS AS IDENTITY,
  site_id             uuid NOT NULL,
  medication_id       uuid NOT NULL,
  batch_id            uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('receipt', 'dispense', 'adjustment', 'opname')),
  quantity            numeric(12,3) NOT NULL CHECK (quantity <> 0),
  balance_after       numeric(12,3) NOT NULL CHECK (balance_after >= 0),
  receipt_line_id     uuid,
  dispense_line_id    uuid,
  adjustment_line_id  uuid,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by          uuid,
  CONSTRAINT stock_movement_source CHECK (
    (kind = 'receipt' AND quantity > 0 AND receipt_line_id IS NOT NULL AND dispense_line_id IS NULL AND adjustment_line_id IS NULL) OR
    (kind = 'dispense' AND quantity < 0 AND dispense_line_id IS NOT NULL AND receipt_line_id IS NULL AND adjustment_line_id IS NULL) OR
    (kind IN ('adjustment', 'opname') AND adjustment_line_id IS NOT NULL AND receipt_line_id IS NULL AND dispense_line_id IS NULL)),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, medication_id) REFERENCES medication (organization_id, id),
  FOREIGN KEY (organization_id, batch_id) REFERENCES stock_batch (organization_id, id),
  FOREIGN KEY (organization_id, receipt_line_id) REFERENCES goods_receipt_line (organization_id, id),
  FOREIGN KEY (organization_id, dispense_line_id) REFERENCES dispense_line (organization_id, id),
  FOREIGN KEY (organization_id, adjustment_line_id) REFERENCES stock_adjustment_line (organization_id, id)
);
CREATE INDEX stock_movement_item_idx ON stock_movement (organization_id, site_id, medication_id, seq);
CREATE INDEX stock_movement_batch_idx ON stock_movement (organization_id, batch_id, seq);
CREATE UNIQUE INDEX stock_movement_receipt_uq ON stock_movement (receipt_line_id) WHERE receipt_line_id IS NOT NULL;
CREATE UNIQUE INDEX stock_movement_dispense_uq ON stock_movement (dispense_line_id) WHERE dispense_line_id IS NOT NULL;
CREATE UNIQUE INDEX stock_movement_adjustment_uq ON stock_movement (adjustment_line_id) WHERE adjustment_line_id IS NOT NULL;

-- Applies a movement to its batch under the batch's row lock: never below zero, never out of an
-- expired batch to a patient. Site and item are taken from the batch, so the ledger cannot
-- disagree with it.
CREATE OR REPLACE FUNCTION app.stock_movement_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
  v_after numeric;
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'STOCK_LEDGER: the stock ledger is written by the database from receipts, dispensings and adjustments' USING ERRCODE = 'UC001';
  END IF;
  SELECT id, site_id, medication_id, on_hand, expiry_date, batch_no INTO b FROM stock_batch WHERE id = NEW.batch_id FOR UPDATE;
  v_after := b.on_hand + NEW.quantity;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'STOCK_INSUFFICIENT: batch % has % on hand', b.batch_no, trim_scale(b.on_hand) USING ERRCODE = 'UC001';
  END IF;
  IF NEW.kind = 'dispense' AND b.expiry_date < app.site_today(b.site_id) THEN
    RAISE EXCEPTION 'BATCH_EXPIRED: batch % expired on %', b.batch_no, b.expiry_date USING ERRCODE = 'UC001';
  END IF;
  NEW.site_id := b.site_id;
  NEW.medication_id := b.medication_id;
  NEW.balance_after := v_after;
  UPDATE stock_batch SET on_hand = v_after WHERE id = b.id;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_apply BEFORE INSERT ON stock_movement FOR EACH ROW EXECUTE FUNCTION app.stock_movement_apply();
SELECT app.enable_tenant_rls('stock_movement');

-- The documents write their own ledger rows.
CREATE OR REPLACE FUNCTION app.stock_from_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO stock_movement (organization_id, site_id, medication_id, batch_id, kind, quantity, balance_after, receipt_line_id, created_by)
  SELECT NEW.organization_id, r.site_id, NEW.medication_id, NEW.batch_id, 'receipt', NEW.quantity, 0, NEW.id, r.created_by
    FROM goods_receipt r WHERE r.id = NEW.receipt_id;
  RETURN NULL;
END $$;
CREATE TRIGGER stock_from_receipt AFTER INSERT ON goods_receipt_line FOR EACH ROW EXECUTE FUNCTION app.stock_from_receipt();

CREATE OR REPLACE FUNCTION app.stock_from_dispense() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO stock_movement (organization_id, site_id, medication_id, batch_id, kind, quantity, balance_after, dispense_line_id, created_by)
  SELECT NEW.organization_id, d.site_id, NEW.medication_id, NEW.batch_id, 'dispense', -NEW.quantity, 0, NEW.id, d.dispensed_by
    FROM dispense d WHERE d.id = NEW.dispense_id;
  RETURN NULL;
END $$;
CREATE TRIGGER stock_from_dispense AFTER INSERT ON dispense_line FOR EACH ROW EXECUTE FUNCTION app.stock_from_dispense();

CREATE OR REPLACE FUNCTION app.stock_from_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity <> 0 THEN
    INSERT INTO stock_movement (organization_id, site_id, medication_id, batch_id, kind, quantity, balance_after, adjustment_line_id, created_by)
    SELECT NEW.organization_id, a.site_id, b.medication_id, NEW.batch_id, a.kind, NEW.quantity, 0, NEW.id, a.created_by
      FROM stock_adjustment a, stock_batch b WHERE a.id = NEW.adjustment_id AND b.id = NEW.batch_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER stock_from_adjustment AFTER INSERT ON stock_adjustment_line FOR EACH ROW EXECUTE FUNCTION app.stock_from_adjustment();

-- ----------------------------------------------------------------------------
-- Prescriptions: nothing left to cancel once everything is dispensed or the rest was closed.
-- (A partly dispensed prescription can still be cancelled: the rest is then not dispensed.)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.prescription_dispense_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status = 'finalized' THEN
    IF EXISTS (SELECT 1 FROM dispense d WHERE d.prescription_id = OLD.id AND d.closes_remainder)
       OR NOT EXISTS (SELECT 1 FROM prescription_item i
                       WHERE i.prescription_id = OLD.id
                         AND i.quantity > coalesce((SELECT sum(l.quantity) FROM dispense_line l WHERE l.prescription_item_id = i.id), 0)) THEN
      RAISE EXCEPTION 'PRESCRIPTION_DISPENSED: this prescription has been dispensed; nothing is left to cancel' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prescription_dispense_guard BEFORE UPDATE ON prescription FOR EACH ROW EXECUTE FUNCTION app.prescription_dispense_guard();

-- ----------------------------------------------------------------------------
-- Billing (FR-BIL-003, FR-PHM-003): with `billing.prescription_charges = dispensed`, a visit's
-- medications are charged as they are dispensed — one invoice line per dispensing line.
-- ----------------------------------------------------------------------------
ALTER TABLE invoice_line DROP CONSTRAINT invoice_line_source_check;
ALTER TABLE invoice_line ADD CONSTRAINT invoice_line_source_check CHECK (source IN ('encounter_default', 'procedure', 'prescription', 'dispense', 'manual'));

-- A dispensed line is billed once (on one live invoice), to its patient, for its item, and for
-- no more than was dispensed. Lowering the quantity stays possible (a discount, with a reason).
CREATE OR REPLACE FUNCTION app.invoice_line_dispense_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v record;
BEGIN
  IF NEW.source IS DISTINCT FROM 'dispense' THEN
    IF TG_OP = 'UPDATE' AND OLD.source = 'dispense' THEN
      RAISE EXCEPTION 'CHARGE_INVALID: a dispensed charge stays a dispensed charge' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('dispense-charge:' || coalesce(NEW.source_id::text, '')));
  SELECT l.medication_id, l.quantity, d.patient_id INTO v
    FROM dispense_line l JOIN dispense d ON d.id = l.dispense_id WHERE l.id = NEW.source_id;
  IF NOT FOUND OR NEW.item_kind <> 'medication' OR NEW.medication_id IS DISTINCT FROM v.medication_id
     OR NEW.quantity > v.quantity
     OR (SELECT patient_id FROM invoice WHERE id = NEW.invoice_id) IS DISTINCT FROM v.patient_id THEN
    RAISE EXCEPTION 'CHARGE_INVALID: a dispensed charge bills its own patient for at most the dispensed item and quantity' USING ERRCODE = 'UC001';
  END IF;
  IF EXISTS (SELECT 1 FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id
              WHERE il.source = 'dispense' AND il.source_id = NEW.source_id AND il.id <> NEW.id AND i.status <> 'void') THEN
    RAISE EXCEPTION 'CHARGE_DUPLICATE: this dispensed item is already on a live invoice' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_line_dispense_guard BEFORE INSERT OR UPDATE ON invoice_line FOR EACH ROW EXECUTE FUNCTION app.invoice_line_dispense_guard();

-- ----------------------------------------------------------------------------
-- BR-016 / BR-024: documents and the ledger are append-only; nothing is ever deleted.
-- ----------------------------------------------------------------------------
REVOKE UPDATE, DELETE ON goods_receipt, goods_receipt_line, dispense, dispense_line,
                         stock_adjustment, stock_adjustment_line, stock_movement FROM ucms_app;
REVOKE DELETE ON stock_batch FROM ucms_app;
