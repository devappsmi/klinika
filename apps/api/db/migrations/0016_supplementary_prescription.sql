-- 0016 · Supplementary prescription after sign-off (PO request, 16 Nov 2026).
--
-- Until now a prescription could only be written while the visit was open; once the practitioner signed,
-- a medicine that had been forgotten meant a whole new visit. A SUPPLEMENTARY prescription is written on a
-- signed (finalized or amended) visit with a stated reason, and it is signed together with an addendum on
-- that visit, so the signed record says that and why it was supplemented. Nothing signed is edited:
--   * the visit's signed versions stay as they were (the supplement is a prescription of its own, listed
--     live under the visit, and named by the addendum);
--   * a prescription that is not supplementary behaves exactly as before.
--
-- The database holds the rule, not only the API:
--   * `supplementary` and its reason are fixed at birth (a reason of 10…500 characters is mandatory);
--   * a supplementary prescription is born and signed only while the visit is finalized or amended —
--     never on an open, closed or cancelled visit — and the others only while it is open, as before;
--   * a supplementary prescription is signed only when the addendum that names it already exists
--     (`encounter_addendum.prescription_id`), one addendum per supplementary prescription;
--   * an addendum may name only a draft supplementary prescription of the same visit.
-- Everything else (a signed prescription is never edited, cancelling needs a reason, items change only on
-- a draft) is unchanged. Expand-only: two columns with defaults, one index, two replaced trigger functions;
-- the previous application image keeps working against this schema (it never sets the new columns).

ALTER TABLE prescription
  ADD COLUMN supplementary        boolean NOT NULL DEFAULT false,
  ADD COLUMN supplementary_reason text,
  ADD CONSTRAINT prescription_supplementary_ck CHECK (
    (supplementary AND supplementary_reason IS NOT NULL AND length(btrim(supplementary_reason)) >= 10 AND length(supplementary_reason) <= 500)
    OR (NOT supplementary AND supplementary_reason IS NULL)
  );

ALTER TABLE encounter_addendum
  ADD COLUMN prescription_id uuid,
  ADD CONSTRAINT encounter_addendum_prescription_fk FOREIGN KEY (organization_id, prescription_id) REFERENCES prescription (organization_id, id);
CREATE UNIQUE INDEX encounter_addendum_rx_uq ON encounter_addendum (organization_id, prescription_id) WHERE prescription_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.encounter_addendum_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_rx record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM encounter WHERE id = NEW.encounter_id AND status IN ('finalized', 'amended', 'closed')) THEN
    RAISE EXCEPTION 'ENCOUNTER_STATE: addenda are added to signed encounters' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.prescription_id IS NOT NULL THEN
    SELECT encounter_id, supplementary, status INTO v_rx FROM prescription WHERE id = NEW.prescription_id;
    IF NOT FOUND OR v_rx.encounter_id IS DISTINCT FROM NEW.encounter_id OR NOT v_rx.supplementary OR v_rx.status <> 'draft' THEN
      RAISE EXCEPTION 'ENCOUNTER_STATE: an addendum can name only a draft supplementary prescription of the same visit' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- As 0006 defined it, plus the supplementary rules above. The statements that differ are marked "0016".
CREATE OR REPLACE FUNCTION app.prescription_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_enc text;
  v_open boolean;
  v_signed boolean;
BEGIN
  SELECT status INTO v_enc FROM encounter WHERE id = NEW.encounter_id;
  v_open := v_enc IN ('draft', 'in_progress');
  v_signed := v_enc IN ('finalized', 'amended'); -- 0016
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.finalized_at IS NOT NULL OR NEW.allergy_review IS NOT NULL OR NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a prescription starts as a draft' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.supplementary THEN -- 0016
      IF NOT coalesce(v_signed, false) THEN
        RAISE EXCEPTION 'ENCOUNTER_STATE: a supplementary prescription is written on a signed visit' USING ERRCODE = 'UC001';
      END IF;
    ELSIF NOT coalesce(v_open, false) THEN
      RAISE EXCEPTION 'ENCOUNTER_LOCKED: prescriptions are written during an open encounter' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.number IS DISTINCT FROM OLD.number OR NEW.site_id IS DISTINCT FROM OLD.site_id
     OR NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.encounter_id IS DISTINCT FROM OLD.encounter_id
     OR NEW.prescriber_user_id IS DISTINCT FROM OLD.prescriber_user_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.supplementary IS DISTINCT FROM OLD.supplementary OR NEW.supplementary_reason IS DISTINCT FROM OLD.supplementary_reason THEN -- 0016
    RAISE EXCEPTION 'PRESCRIPTION_LOCKED: number, patient, encounter, prescriber and supplementary reason never change' USING ERRCODE = 'UC001';
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a cancelled prescription stays as it was' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.status = 'cancelled' AND (NEW.cancelled_at IS NULL OR NEW.cancel_reason IS NULL) THEN
    RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a cancellation records when and why' USING ERRCODE = 'UC001';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status <> 'cancelled' AND NOT coalesce(CASE WHEN NEW.supplementary THEN v_signed ELSE v_open END, false) THEN -- 0016
      RAISE EXCEPTION 'ENCOUNTER_LOCKED: this encounter is no longer open' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.status = 'finalized' THEN
      IF NEW.allergy_review IS NULL OR NEW.finalized_at IS NULL OR NEW.finalized_by IS DISTINCT FROM NEW.prescriber_user_id THEN
        RAISE EXCEPTION 'PRESCRIPTION_LOCKED: signing records the prescriber''s allergy review, who and when' USING ERRCODE = 'UC001';
      END IF;
      IF NEW.supplementary AND NOT EXISTS (SELECT 1 FROM encounter_addendum WHERE prescription_id = NEW.id AND encounter_id = NEW.encounter_id) THEN -- 0016
        RAISE EXCEPTION 'PRESCRIPTION_LOCKED: a supplementary prescription is signed together with its addendum on the visit' USING ERRCODE = 'UC001';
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
