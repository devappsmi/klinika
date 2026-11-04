-- ============================================================================
-- 0010 — Pharmacy hardening (independent review of 0009)
--
--  1. The ledger cannot be bypassed. 0009 let only trigger-fired statements move stock
--     (pg_trigger_depth). A role that may create temporary tables could fire its own trigger and
--     pass that test. Now:
--       · no role but the owner may create temporary objects in this database;
--       · a ledger row must match the document line it names (item batch, quantity, kind);
--       · at commit, every batch whose quantity changed equals the balance of its last ledger row.
--  2. A substitution's approver is an active prescriber — checked by the database too.
--  3. A prescription line is charged ONE way: as prescribed, or as dispensed — never both,
--     whatever the billing setting was when each invoice line was made (BR-018).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1a. No temporary objects for the application role (nor anyone but the owner).
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM ucms_app', current_database());
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA app FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 1b. A ledger row is exactly its document line: same batch, same quantity (sign by kind),
--     an adjustment's kind is its header's kind.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.stock_movement_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
  s record;
  v_after numeric;
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'STOCK_LEDGER: the stock ledger is written by the database from receipts, dispensings and adjustments' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.kind = 'receipt' THEN
    SELECT batch_id, quantity AS q INTO s FROM goods_receipt_line WHERE id = NEW.receipt_line_id;
  ELSIF NEW.kind = 'dispense' THEN
    SELECT batch_id, -quantity AS q INTO s FROM dispense_line WHERE id = NEW.dispense_line_id;
  ELSE
    SELECT l.batch_id, l.quantity AS q, a.kind INTO s
      FROM stock_adjustment_line l JOIN stock_adjustment a ON a.id = l.adjustment_id
     WHERE l.id = NEW.adjustment_line_id;
    IF FOUND AND s.kind IS DISTINCT FROM NEW.kind THEN
      RAISE EXCEPTION 'STOCK_LEDGER: a ledger row is exactly its document line' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  IF s.batch_id IS NULL OR s.batch_id <> NEW.batch_id OR s.q <> NEW.quantity THEN
    RAISE EXCEPTION 'STOCK_LEDGER: a ledger row is exactly its document line' USING ERRCODE = 'UC001';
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

-- ----------------------------------------------------------------------------
-- 1c. At commit: a batch holds exactly what its ledger says.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.stock_batch_matches_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_now numeric;
  v_ledger numeric;
BEGIN
  SELECT on_hand INTO v_now FROM stock_batch WHERE id = NEW.id;
  SELECT balance_after INTO v_ledger FROM stock_movement WHERE batch_id = NEW.id ORDER BY seq DESC LIMIT 1;
  IF v_now IS DISTINCT FROM coalesce(v_ledger, 0) THEN
    RAISE EXCEPTION 'STOCK_LEDGER: a batch holds exactly what its ledger says' USING ERRCODE = 'UC001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_batch_matches_ledger AFTER UPDATE ON stock_batch
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.stock_batch_matches_ledger();

-- ----------------------------------------------------------------------------
-- 2. The approver of a substitution is an active user whose role lets them prescribe.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.dispense_line_approver() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.substitution AND NOT EXISTS (
       SELECT 1 FROM app_user u
         JOIN user_role ur ON ur.user_id = u.id
         JOIN role_permission rp ON rp.role_id = ur.role_id
        WHERE u.id = NEW.substitution_approved_by AND u.status = 'active' AND rp.permission = 'prescriptions.create') THEN
    RAISE EXCEPTION 'APPROVER_INVALID: a substitution is approved by an active prescriber' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dispense_line_approver BEFORE INSERT ON dispense_line FOR EACH ROW EXECUTE FUNCTION app.dispense_line_approver();

-- ----------------------------------------------------------------------------
-- 3. One prescription line, one way of charging it. The line's lock serializes both kinds.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.invoice_line_dispense_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v record;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.source = 'dispense' AND NEW.source IS DISTINCT FROM 'dispense' THEN
    RAISE EXCEPTION 'CHARGE_INVALID: a dispensed charge stays a dispensed charge' USING ERRCODE = 'UC001';
  END IF;

  IF NEW.source = 'prescription' AND NEW.source_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('rx-item-charge:' || NEW.source_id::text));
    IF EXISTS (SELECT 1 FROM invoice_line il
                 JOIN invoice i ON i.id = il.invoice_id
                 JOIN dispense_line dl ON dl.id = il.source_id
                WHERE il.source = 'dispense' AND dl.prescription_item_id = NEW.source_id AND i.status <> 'void') THEN
      RAISE EXCEPTION 'CHARGE_DUPLICATE: this prescription line is already charged as dispensed' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.source IS DISTINCT FROM 'dispense' THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('dispense-charge:' || coalesce(NEW.source_id::text, '')));
  SELECT l.medication_id, l.quantity, l.prescription_item_id, d.patient_id INTO v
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
  PERFORM pg_advisory_xact_lock(hashtext('rx-item-charge:' || v.prescription_item_id::text));
  IF EXISTS (SELECT 1 FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id
              WHERE il.source = 'prescription' AND il.source_id = v.prescription_item_id AND i.status <> 'void') THEN
    RAISE EXCEPTION 'CHARGE_DUPLICATE: this prescription line is already charged as prescribed' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
