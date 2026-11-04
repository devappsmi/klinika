-- ============================================================================
-- 0011 — Payers, split billing and receivables (BRD §4.6, UC-05; FR-BIL-002, 013, 014, 015, 017;
-- FR-PAT-013; BR-018, BR-023)
--
-- Insurers, TPAs, corporate clients and other guarantors (payer) with contracts that say from
-- when to when they cover which kinds of charges; patients enrolled with a member id and a
-- validity period. An invoice may name the guarantor of the visit: each line is then billed to
-- the patient OR the payer (BR-023) — covered lines to the payer, priced from the payer's price
-- list. Finalizing such an invoice makes the payer's part a receivable (a claim), written by the
-- database itself. Payments carry the party that pays; each party pays at most its own part.
-- The database refuses:
--   · a line billed to a payer on an invoice without one; a guarantor of another patient;
--   · finalizing with a coverage that is not valid on the service date (UC-05: reallocate first);
--   · a patient paying more than the patient's part, a payer more than it still owes;
--   · a claim written any other way than by finalizing, or edited afterwards; a write-off of
--     anything but exactly what the payer still owes, or dated other than when it happens;
--   · a line priced from a tariff at another price, another item or currency; a payer's line at
--     the self-pay price when the payer's own list has one;
--   · moving an invoice's service date or pricing instant (they decide coverage and prices);
--   · overlapping contracts of one payer; deleting payers, contracts, enrolments or claims.
-- Finalization share-locks the enrolment, payer, contract and services it judges, so a change to
-- any of them waits for it (or it waits for the change) — never both pass.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Payer / guarantor master (FR-BIL-013)
-- ----------------------------------------------------------------------------
CREATE TABLE payer (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  code             text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind             text NOT NULL CHECK (kind IN ('insurer', 'tpa', 'corporate', 'other')),
  -- The price list (tariff.payer_type) its lines are priced from; self-pay prices fill the gaps.
  price_list       text NOT NULL DEFAULT 'self_pay' CHECK (price_list ~ '^[a-z][a-z0-9_]{1,30}$'),
  contact_name     text CHECK (contact_name IS NULL OR length(contact_name) <= 200),
  phone            text CHECK (phone IS NULL OR length(phone) <= 40),
  email            text CHECK (email IS NULL OR length(email) <= 200),
  address          text CHECK (address IS NULL OR length(address) <= 500),
  note             text CHECK (note IS NULL OR length(note) <= 1000),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX payer_code_uq ON payer (organization_id, lower(code));
CREATE TRIGGER payer_touch BEFORE UPDATE ON payer FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('payer');

-- A contract: when the payer covers, and which kinds of charges (service categories, medication).
-- Contracts of one payer never overlap; only their end may be set or moved.
CREATE TABLE payer_contract (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  payer_id         uuid NOT NULL,
  contract_number  text CHECK (contract_number IS NULL OR length(contract_number) BETWEEN 1 AND 60),
  valid_from       date NOT NULL CHECK (valid_from BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  valid_to         date CHECK (valid_to IS NULL OR (valid_to >= valid_from AND valid_to <= DATE '2100-12-31')),
  covered          text[] NOT NULL CHECK (cardinality(covered) >= 1 AND covered <@ ARRAY['consultation', 'procedure', 'laboratory', 'imaging', 'supply', 'administrative', 'other', 'medication']),
  note             text CHECK (note IS NULL OR length(note) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, payer_id) REFERENCES payer (organization_id, id),
  CONSTRAINT payer_contract_no_overlap EXCLUDE USING gist (
    organization_id WITH =, payer_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)
);

CREATE OR REPLACE FUNCTION app.payer_contract_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'valid_to') IS DISTINCT FROM (to_jsonb(OLD) - 'valid_to') THEN
    RAISE EXCEPTION 'CONTRACT_LOCKED: a contract is never edited; end it and add the next one' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payer_contract_guard BEFORE UPDATE ON payer_contract FOR EACH ROW EXECUTE FUNCTION app.payer_contract_guard();
SELECT app.enable_tenant_rls('payer_contract');

-- ----------------------------------------------------------------------------
-- Payer enrolment of a patient (FR-PAT-013): member id and validity.
-- ----------------------------------------------------------------------------
CREATE TABLE patient_payer (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  patient_id       uuid NOT NULL,
  payer_id         uuid NOT NULL,
  member_id        text NOT NULL CHECK (length(member_id) BETWEEN 1 AND 60 AND member_id = btrim(member_id)),
  plan             text CHECK (plan IS NULL OR length(plan) <= 100),
  valid_from       date NOT NULL CHECK (valid_from BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  valid_to         date CHECK (valid_to IS NULL OR (valid_to >= valid_from AND valid_to <= DATE '2100-12-31')),
  active           boolean NOT NULL DEFAULT true,
  note             text CHECK (note IS NULL OR length(note) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  UNIQUE (organization_id, id),
  -- Lets an invoice and a claim point at an enrolment of THEIR patient with THEIR payer.
  UNIQUE (organization_id, id, payer_id, patient_id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, payer_id) REFERENCES payer (organization_id, id)
);
-- One active member id of a payer belongs to one patient.
CREATE UNIQUE INDEX patient_payer_member_uq ON patient_payer (organization_id, payer_id, lower(member_id)) WHERE active;
CREATE INDEX patient_payer_patient_idx ON patient_payer (organization_id, patient_id);
CREATE TRIGGER patient_payer_touch BEFORE UPDATE ON patient_payer FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE OR REPLACE FUNCTION app.patient_payer_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.payer_id IS DISTINCT FROM OLD.payer_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'ENROLMENT_LOCKED: an enrolment stays with its patient and payer' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER patient_payer_guard BEFORE UPDATE ON patient_payer FOR EACH ROW EXECUTE FUNCTION app.patient_payer_guard();
SELECT app.enable_tenant_rls('patient_payer');

-- ----------------------------------------------------------------------------
-- Split billing (FR-BIL-014, BR-023): the invoice's guarantor; each line to patient or payer.
-- ----------------------------------------------------------------------------
ALTER TABLE invoice
  ADD COLUMN payer_id uuid,
  ADD COLUMN patient_payer_id uuid,
  ADD CONSTRAINT invoice_payer_pair CHECK ((payer_id IS NULL) = (patient_payer_id IS NULL)),
  ADD CONSTRAINT invoice_payer_fk FOREIGN KEY (organization_id, payer_id) REFERENCES payer (organization_id, id),
  -- The guarantor is an enrolment of this invoice's patient with this payer.
  ADD CONSTRAINT invoice_patient_payer_fk FOREIGN KEY (organization_id, patient_payer_id, payer_id, patient_id)
    REFERENCES patient_payer (organization_id, id, payer_id, patient_id);

ALTER TABLE invoice_line DROP CONSTRAINT invoice_line_payer_check;
ALTER TABLE invoice_line
  ADD CONSTRAINT invoice_line_payer_check CHECK (payer IN ('patient', 'payer')),
  -- The cashier billed this line to the other party than the contract says: why, and who.
  ADD COLUMN payer_override_reason text CHECK (payer_override_reason IS NULL OR length(payer_override_reason) BETWEEN 3 AND 500),
  ADD COLUMN payer_override_by uuid,
  ADD CONSTRAINT invoice_line_override_by CHECK ((payer_override_reason IS NULL) = (payer_override_by IS NULL)),
  ADD CONSTRAINT invoice_line_override_by_fk FOREIGN KEY (organization_id, payer_override_by) REFERENCES app_user (organization_id, id),
  -- The price list the line was priced from (FR-BIL-002): the payer's for a payer's line, else self-pay.
  ADD COLUMN price_list text NOT NULL DEFAULT 'self_pay' CHECK (price_list ~ '^[a-z][a-z0-9_]{1,30}$');

-- A party's part of an invoice, from its lines; what a party has paid on it (BR-018).
CREATE OR REPLACE FUNCTION app.invoice_portion(p_invoice uuid, p_party text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(total_minor), 0)::bigint FROM invoice_line WHERE invoice_id = p_invoice AND payer = p_party
$$;

ALTER TABLE payment ADD COLUMN party text NOT NULL DEFAULT 'patient' CHECK (party IN ('patient', 'payer'));

CREATE OR REPLACE FUNCTION app.invoice_party_paid(p_invoice uuid, p_party text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(CASE WHEN kind = 'payment' THEN amount_minor ELSE -amount_minor END), 0)::bigint
    FROM payment WHERE invoice_id = p_invoice AND party = p_party
$$;

CREATE OR REPLACE FUNCTION app.invoice_line_payer_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payer = 'payer' AND (SELECT payer_id FROM invoice WHERE id = NEW.invoice_id) IS NULL THEN
    RAISE EXCEPTION 'PAYER_REQUIRED: a line billed to a payer needs the invoice''s guarantor' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_line_payer_guard BEFORE INSERT OR UPDATE ON invoice_line FOR EACH ROW EXECUTE FUNCTION app.invoice_line_payer_guard();

-- What a line is, for a contract's coverage: its service category, 'medication' or 'other'.
CREATE OR REPLACE FUNCTION app.line_category(p_kind text, p_service uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE p_kind WHEN 'medication' THEN 'medication'
                     WHEN 'service' THEN (SELECT category FROM billing_service WHERE id = p_service)
                     ELSE 'other' END
$$;

-- The payer's contract in force on a date (contracts never overlap: at most one).
CREATE OR REPLACE FUNCTION app.payer_contract_on(p_payer uuid, p_on date) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM payer_contract WHERE payer_id = p_payer AND valid_from <= p_on AND (valid_to IS NULL OR p_on <= valid_to)
$$;

-- Is a guarantor valid for an invoice on its service date (UC-05)?
CREATE OR REPLACE FUNCTION app.coverage_valid(p_patient_payer uuid, p_patient uuid, p_payer uuid, p_on date) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM patient_payer pp JOIN payer py ON py.id = pp.payer_id
     WHERE pp.id = p_patient_payer AND pp.patient_id = p_patient AND pp.payer_id = p_payer
       AND pp.active AND py.active AND pp.valid_from <= p_on AND (pp.valid_to IS NULL OR p_on <= pp.valid_to)
       AND app.payer_contract_on(py.id, p_on) IS NOT NULL)
$$;

-- The service date decides coverage and the pricing instant decides prices: neither moves once
-- the invoice exists (0007's guard, with both added to what never changes).
CREATE OR REPLACE FUNCTION app.invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changed text[];
  v_lines record;
BEGIN
  SELECT coalesce(array_agg(o.key), '{}') INTO changed
    FROM jsonb_each(to_jsonb(OLD)) o JOIN jsonb_each(to_jsonb(NEW)) n USING (key)
   WHERE o.value IS DISTINCT FROM n.value AND o.key NOT IN ('updated_at', 'updated_by', 'row_version');

  IF changed && ARRAY['id', 'organization_id', 'site_id', 'patient_id', 'encounter_id', 'currency', 'currency_decimals', 'created_at', 'created_by', 'service_date', 'price_as_of'] THEN
    RAISE EXCEPTION 'INVOICE_LOCKED: patient, visit, currency, service date and pricing instant of an invoice never change' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('finalized', 'void'))
    OR (OLD.status = 'finalized' AND NEW.status = 'void')) THEN
    RAISE EXCEPTION 'INVOICE_STATE: a % invoice cannot become %', OLD.status, NEW.status USING ERRCODE = 'UC001';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status = 'finalized' THEN
      SELECT count(*) AS n, count(*) FILTER (WHERE unit_price_minor IS NULL) AS unpriced,
             coalesce(sum(net_minor), 0) AS net, coalesce(sum(tax_minor), 0) AS tax, coalesce(sum(total_minor), 0) AS total
        INTO v_lines FROM invoice_line WHERE invoice_id = NEW.id;
      IF v_lines.n = 0 OR v_lines.unpriced > 0 THEN
        RAISE EXCEPTION 'INVOICE_INCOMPLETE: every line needs a price' USING ERRCODE = 'UC001';
      END IF;
      IF NEW.subtotal_minor <> v_lines.net OR NEW.tax_minor <> v_lines.tax OR NEW.total_minor <> v_lines.total THEN
        RAISE EXCEPTION 'INVOICE_TOTALS: the invoice totals do not match its lines' USING ERRCODE = 'UC001';
      END IF;
      IF EXISTS (SELECT 1 FROM invoice_line l WHERE l.invoice_id = NEW.id AND (l.net_minor, l.tax_minor) IS DISTINCT FROM app.line_amounts(l.quantity, l.unit_price_minor, l.tax_rate_bp, l.tax_inclusive)) THEN
        RAISE EXCEPTION 'INVOICE_TOTALS: a line amount is not its quantity times its price with its tax' USING ERRCODE = 'UC001';
      END IF;
      IF NEW.number IS NULL OR NEW.finalized_at IS NULL OR NEW.finalized_by IS NULL THEN
        RAISE EXCEPTION 'INVOICE_STATE: finalizing records the number, who and when' USING ERRCODE = 'UC001';
      END IF;
      IF app.invoice_paid_minor(NEW.id) > NEW.total_minor THEN
        RAISE EXCEPTION 'OVERPAYMENT: deposits exceed the invoice total; refund the difference first' USING ERRCODE = 'UC001';
      END IF;
    ELSIF changed && ARRAY['number', 'finalized_at', 'finalized_by'] THEN
      RAISE EXCEPTION 'INVOICE_STATE: the number is given only when finalizing' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.status = 'void' AND (NEW.void_at IS NULL OR NEW.void_reason IS NULL) THEN
      RAISE EXCEPTION 'INVOICE_STATE: voiding records when and why' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.status = 'void' AND app.invoice_paid_minor(NEW.id) <> 0 THEN
      RAISE EXCEPTION 'INVOICE_HAS_PAYMENTS: refund the deposits before voiding' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.status <> 'void' AND changed && ARRAY['void_at', 'void_by', 'void_reason'] THEN
      RAISE EXCEPTION 'INVOICE_STATE: void fields are written only by voiding' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  -- Finalized: the only change is voiding (with a reason) — never an edit (BR-010).
  IF OLD.status = 'finalized' AND NEW.status = 'void' THEN
    IF NOT (changed <@ ARRAY['status', 'void_at', 'void_by', 'void_reason']) OR NEW.void_at IS NULL OR NEW.void_reason IS NULL THEN
      RAISE EXCEPTION 'INVOICE_LOCKED: voiding changes nothing but the status' USING ERRCODE = 'UC001';
    END IF;
    IF app.invoice_paid_minor(NEW.id) <> 0 THEN
      RAISE EXCEPTION 'INVOICE_HAS_PAYMENTS: refund the payments before voiding' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;
  IF cardinality(changed) > 0 THEN
    RAISE EXCEPTION 'INVOICE_LOCKED: a % invoice is never edited', OLD.status USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;

-- A new invoice is dated by its visit (or today, without one) and priced as of its creation. One
-- day of tolerance either way absorbs a difference between the site's and the clinic's zone.
CREATE OR REPLACE FUNCTION app.invoice_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_day date;
BEGIN
  IF NEW.price_as_of NOT BETWEEN now() - interval '5 minutes' AND now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'INVOICE_INVALID: an invoice is priced as of when it is made' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.encounter_id IS NOT NULL THEN
    SELECT (e.started_at AT TIME ZONE app.site_timezone(NEW.site_id))::date INTO v_day FROM encounter e WHERE e.id = NEW.encounter_id;
  ELSE
    v_day := app.site_today(NEW.site_id);
  END IF;
  IF NEW.service_date NOT BETWEEN v_day - 1 AND v_day + 1 THEN
    RAISE EXCEPTION 'INVOICE_INVALID: an invoice is dated on its visit''s day' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_insert_guard BEFORE INSERT ON invoice FOR EACH ROW EXECUTE FUNCTION app.invoice_insert_guard();

-- At finalization the guarantor must cover the service date, and every line is billed as the
-- contract says (covered categories to the payer, the rest to the patient) unless the cashier
-- recorded why not.
CREATE OR REPLACE FUNCTION app.invoice_payer_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_covered text[] := '{}';
BEGIN
  IF NEW.payer_id IS NULL AND EXISTS (SELECT 1 FROM invoice_line WHERE invoice_id = NEW.id AND payer = 'payer') THEN
    RAISE EXCEPTION 'PAYER_REQUIRED: lines are still billed to the guarantor' USING ERRCODE = 'UC001';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'finalized' THEN
    -- What is judged below is share-locked first: a concurrent change to the enrolment, payer,
    -- contract or a line's service waits for this finalization, or this one waits and sees it.
    PERFORM 1 FROM billing_service s WHERE s.id IN (SELECT service_id FROM invoice_line WHERE invoice_id = NEW.id) ORDER BY s.id FOR SHARE;
    IF NEW.payer_id IS NOT NULL THEN
      PERFORM 1 FROM patient_payer WHERE id = NEW.patient_payer_id FOR SHARE;
      PERFORM 1 FROM payer WHERE id = NEW.payer_id FOR SHARE;
      PERFORM 1 FROM payer_contract WHERE payer_id = NEW.payer_id AND valid_from <= NEW.service_date AND (valid_to IS NULL OR NEW.service_date <= valid_to) FOR SHARE;
      IF NOT app.coverage_valid(NEW.patient_payer_id, NEW.patient_id, NEW.payer_id, NEW.service_date) THEN
        RAISE EXCEPTION 'PAYER_COVERAGE_INVALID: the guarantor does not cover the service date; bill the patient or choose another' USING ERRCODE = 'UC001';
      END IF;
      SELECT covered INTO v_covered FROM payer_contract WHERE id = app.payer_contract_on(NEW.payer_id, NEW.service_date);
    END IF;
    IF EXISTS (SELECT 1 FROM invoice_line l WHERE l.invoice_id = NEW.id AND l.payer_override_reason IS NULL
                  AND l.payer <> CASE WHEN app.line_category(l.item_kind, l.service_id) = ANY (v_covered) THEN 'payer' ELSE 'patient' END) THEN
      RAISE EXCEPTION 'PAYER_ALLOCATION: a line is billed against the contract without a reason; allocate again' USING ERRCODE = 'UC001';
    END IF;
    -- A payer's negotiated price is charged to that payer only — never to the patient.
    IF EXISTS (SELECT 1 FROM invoice_line l JOIN tariff t ON t.id = l.tariff_id
                WHERE l.invoice_id = NEW.id AND t.payer_type <> 'self_pay'
                  AND (l.payer <> 'payer' OR t.payer_type IS DISTINCT FROM (SELECT price_list FROM payer WHERE id = NEW.payer_id))) THEN
      RAISE EXCEPTION 'PAYER_ALLOCATION: a payer''s price is charged only to that payer; allocate again' USING ERRCODE = 'UC001';
    END IF;
    -- A line priced from a tariff carries that tariff's price, for its own item, in this currency.
    IF EXISTS (SELECT 1 FROM invoice_line l LEFT JOIN tariff t ON t.id = l.tariff_id
                WHERE l.invoice_id = NEW.id AND l.price_source = 'tariff'
                  AND (t.id IS NULL OR l.unit_price_minor IS DISTINCT FROM t.price_minor OR t.item_kind IS DISTINCT FROM l.item_kind
                       OR coalesce(t.service_id, t.medication_id) IS DISTINCT FROM coalesce(l.service_id, l.medication_id)
                       OR t.currency <> NEW.currency OR t.currency_decimals <> NEW.currency_decimals)) THEN
      RAISE EXCEPTION 'INVOICE_TOTALS: a line priced from a tariff carries that tariff''s price for its item' USING ERRCODE = 'UC001';
    END IF;
    -- A payer's line takes the payer's own price where its list has one (FR-BIL-002).
    IF NEW.payer_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM invoice_line l JOIN tariff t ON t.id = l.tariff_id
          WHERE l.invoice_id = NEW.id AND l.payer = 'payer' AND t.payer_type = 'self_pay'
            AND EXISTS (SELECT 1 FROM tariff p WHERE p.item_kind = l.item_kind AND coalesce(p.service_id, p.medication_id) = coalesce(l.service_id, l.medication_id)
                          AND p.payer_type = (SELECT price_list FROM payer WHERE id = NEW.payer_id) AND p.payer_type <> 'self_pay'
                          AND p.currency = NEW.currency AND p.currency_decimals = NEW.currency_decimals
                          AND p.effective_from <= NEW.price_as_of AND (p.effective_to IS NULL OR p.effective_to > NEW.price_as_of))) THEN
      RAISE EXCEPTION 'PAYER_ALLOCATION: a payer''s line takes the payer''s own price; allocate again' USING ERRCODE = 'UC001';
    END IF;
    IF app.invoice_party_paid(NEW.id, 'patient') > app.invoice_portion(NEW.id, 'patient') THEN
      RAISE EXCEPTION 'OVERPAYMENT: deposits exceed the patient''s part; refund the difference first' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_payer_guard BEFORE UPDATE ON invoice FOR EACH ROW EXECUTE FUNCTION app.invoice_payer_guard();

-- ----------------------------------------------------------------------------
-- Receivables (FR-BIL-017): the payer's part of a finalized invoice is a claim.
-- ----------------------------------------------------------------------------
CREATE TABLE payer_claim (
  id                 uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  invoice_id         uuid NOT NULL,
  payer_id           uuid NOT NULL,
  patient_payer_id   uuid NOT NULL,
  -- As enrolled when the invoice was finalized (the claim keeps it even if the enrolment changes).
  member_id          text NOT NULL,
  plan               text,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  submitted_on       date,
  submission_ref     text CHECK (submission_ref IS NULL OR length(submission_ref) <= 100),
  submitted_by       uuid,
  written_off_minor  bigint NOT NULL DEFAULT 0 CHECK (written_off_minor >= 0),
  write_off_reason   text CHECK (write_off_reason IS NULL OR length(write_off_reason) BETWEEN 3 AND 500),
  written_off_by     uuid,
  written_off_at     timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payer_claim_write_off CHECK ((written_off_minor > 0) = (write_off_reason IS NOT NULL)
    AND (write_off_reason IS NULL) = (written_off_by IS NULL) AND (written_off_by IS NULL) = (written_off_at IS NULL)),
  CONSTRAINT payer_claim_submitted CHECK ((submitted_on IS NULL) = (submitted_by IS NULL) AND (submitted_on IS NOT NULL OR submission_ref IS NULL)),
  UNIQUE (organization_id, id),
  UNIQUE (invoice_id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoice (organization_id, id),
  FOREIGN KEY (organization_id, payer_id) REFERENCES payer (organization_id, id),
  FOREIGN KEY (organization_id, patient_payer_id) REFERENCES patient_payer (organization_id, id),
  FOREIGN KEY (organization_id, submitted_by) REFERENCES app_user (organization_id, id),
  FOREIGN KEY (organization_id, written_off_by) REFERENCES app_user (organization_id, id)
);
CREATE INDEX payer_claim_payer_idx ON payer_claim (organization_id, payer_id, created_at DESC);

CREATE OR REPLACE FUNCTION app.payer_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_inv record;
  v_paid bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'CLAIM_LOCKED: a claim is made by finalizing its invoice' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['submitted_on', 'submission_ref', 'submitted_by', 'written_off_minor', 'write_off_reason', 'written_off_by', 'written_off_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['submitted_on', 'submission_ref', 'submitted_by', 'written_off_minor', 'write_off_reason', 'written_off_by', 'written_off_at']) THEN
    RAISE EXCEPTION 'CLAIM_LOCKED: a claim''s invoice, payer, member and amount never change' USING ERRCODE = 'UC001';
  END IF;
  -- Serialized with the payer's payments on the invoice (callers lock the invoice first, too).
  SELECT status, site_id, finalized_at INTO v_inv FROM invoice WHERE id = NEW.invoice_id FOR UPDATE;
  IF v_inv.status <> 'finalized' AND (to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)) THEN
    RAISE EXCEPTION 'CLAIM_LOCKED: the claim''s invoice is void' USING ERRCODE = 'UC001';
  END IF;
  -- A write-off closes exactly what the payer still owes, now; a later one (after a payer
  -- refund reopened part of the claim) closes the rest again. Nothing else touches it.
  IF NEW.written_off_minor IS DISTINCT FROM OLD.written_off_minor THEN
    v_paid := app.invoice_party_paid(NEW.invoice_id, 'payer');
    IF NEW.written_off_minor <= OLD.written_off_minor OR NEW.written_off_minor <> OLD.amount_minor - v_paid THEN
      RAISE EXCEPTION 'CLAIM_WRITE_OFF: a write-off closes exactly what the payer still owes' USING ERRCODE = 'UC001';
    END IF;
    NEW.written_off_at := now();
  ELSIF (NEW.write_off_reason, NEW.written_off_by, NEW.written_off_at) IS DISTINCT FROM (OLD.write_off_reason, OLD.written_off_by, OLD.written_off_at) THEN
    RAISE EXCEPTION 'CLAIM_LOCKED: a write-off is recorded only by writing off' USING ERRCODE = 'UC001';
  END IF;
  -- A submission happened between finalization and today (site calendar); corrected, never taken back.
  IF (NEW.submitted_on, NEW.submission_ref, NEW.submitted_by) IS DISTINCT FROM (OLD.submitted_on, OLD.submission_ref, OLD.submitted_by) THEN
    IF NEW.submitted_on IS NULL THEN
      RAISE EXCEPTION 'CLAIM_LOCKED: a submission is corrected, never taken back' USING ERRCODE = 'UC001';
    END IF;
    IF NEW.submitted_on > app.site_today(v_inv.site_id) OR NEW.submitted_on < (v_inv.finalized_at AT TIME ZONE app.site_timezone(v_inv.site_id))::date - 1 THEN
      RAISE EXCEPTION 'CLAIM_SUBMISSION_DATE: a claim is submitted between its invoice''s finalization and today' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payer_claim_guard BEFORE INSERT OR UPDATE ON payer_claim FOR EACH ROW EXECUTE FUNCTION app.payer_claim_guard();
SELECT app.enable_tenant_rls('payer_claim');

-- Finalizing an invoice with a payer's part writes its claim (FR-BIL-014: "payer portions
-- create receivables").
CREATE OR REPLACE FUNCTION app.invoice_claim_on_finalize() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_amount bigint;
BEGIN
  IF OLD.status = 'draft' AND NEW.status = 'finalized' THEN
    v_amount := app.invoice_portion(NEW.id, 'payer');
    IF v_amount > 0 THEN
      INSERT INTO payer_claim (organization_id, invoice_id, payer_id, patient_payer_id, member_id, plan, amount_minor)
      SELECT NEW.organization_id, NEW.id, NEW.payer_id, NEW.patient_payer_id, pp.member_id, pp.plan, v_amount
        FROM patient_payer pp WHERE pp.id = NEW.patient_payer_id;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER invoice_claim_on_finalize AFTER UPDATE ON invoice FOR EACH ROW EXECUTE FUNCTION app.invoice_claim_on_finalize();

-- ----------------------------------------------------------------------------
-- Payments by party: the patient pays at most the patient's part, the payer at most what it
-- still owes on its claim; a refund returns money to the party that paid it. (The invoice row is
-- already locked by payment_guard, which runs first.)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.payment_party_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_inv record;
  v_claim record;
  v_orig text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  SELECT status INTO v_inv FROM invoice WHERE id = NEW.invoice_id;
  IF NEW.kind = 'refund' THEN
    SELECT party INTO v_orig FROM payment WHERE id = NEW.refund_of;
    IF v_orig IS DISTINCT FROM NEW.party THEN
      RAISE EXCEPTION 'REFUND_INVALID: a refund goes back to the party that paid' USING ERRCODE = 'UC001';
    END IF;
    -- A payer refund after a write-off reopens that much of the claim (it may be paid again, or
    -- written off again); the write-off itself stands.
    RETURN NEW;
  END IF;
  IF NEW.party = 'payer' THEN
    SELECT amount_minor, written_off_minor INTO v_claim FROM payer_claim WHERE invoice_id = NEW.invoice_id;
    IF v_inv.status <> 'finalized' OR v_claim IS NULL THEN
      RAISE EXCEPTION 'PAYMENT_INVALID: a payer pays a claim of a finalized invoice' USING ERRCODE = 'UC001';
    END IF;
    IF app.invoice_party_paid(NEW.invoice_id, 'payer') + NEW.amount_minor > v_claim.amount_minor - v_claim.written_off_minor THEN
      RAISE EXCEPTION 'OVERPAYMENT: more than the payer still owes on this claim' USING ERRCODE = 'UC001';
    END IF;
  ELSIF v_inv.status = 'finalized' AND app.invoice_party_paid(NEW.invoice_id, 'patient') + NEW.amount_minor > app.invoice_portion(NEW.invoice_id, 'patient') THEN
    RAISE EXCEPTION 'OVERPAYMENT: the payment is more than the patient''s balance' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_party_guard BEFORE INSERT ON payment FOR EACH ROW EXECUTE FUNCTION app.payment_party_guard();

-- BR-016: master data, enrolments and receivables are never deleted.
REVOKE DELETE ON payer, payer_contract, patient_payer, payer_claim FROM ucms_app;
