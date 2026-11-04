-- ============================================================================
-- 0007 — Billing MVP slice (BRD §4.6, FR-BIL-001…010, 012; BR-009, 010, 011, 014, 018, 023)
--
-- Patient self-pay first; payer split (FR-BIL-013/014/017) builds on the same tables
-- (every line already carries its payer, BR-023). Money is integer MINOR units with the
-- currency and its decimals stored on the invoice (BR-014): no floating point anywhere.
--
-- The database refuses what must never happen, whatever the service layer does:
--   · a finalized invoice is never edited or deleted — it is voided, with a reason (BR-010);
--   · an invoice is finalized only when its stored totals equal the sum of its lines and every
--     line has a price (BR-018);
--   · payments and refunds are append-only; a refund never exceeds what it refunds, payments
--     never exceed the invoice total once it is final; a retried request is the same payment
--     (unique idempotency key, UAT-012);
--   · tariffs never overlap in time for the same item and payer type (BR-009, BR-015);
--   · a cashier closing is immutable and claims each payment at most once.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Service catalog (FR-BIL-001, FR-ADM-007)
-- ----------------------------------------------------------------------------
CREATE TABLE billing_service (
  id                      uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id         uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  code                    text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  name                    text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  category                text NOT NULL DEFAULT 'other'
                          CHECK (category IN ('consultation','procedure','laboratory','imaging','supply','administrative','other')),
  unit                    text CHECK (unit IS NULL OR length(unit) <= 30),
  tax_key                 text CHECK (tax_key IS NULL OR tax_key ~ '^[a-z][a-z0-9_]{1,30}$'),
  -- Charge a coded procedure automatically: the code set key (without version) and the code.
  procedure_system        text CHECK (procedure_system IS NULL OR length(procedure_system) <= 60),
  procedure_code          text CHECK (procedure_code IS NULL OR length(procedure_code) <= 40),
  -- Added to every encounter's invoice (e.g. the consultation fee).
  add_to_every_encounter  boolean NOT NULL DEFAULT false,
  active                  boolean NOT NULL DEFAULT true,
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              uuid,
  CONSTRAINT billing_service_procedure_pair CHECK ((procedure_system IS NULL) = (procedure_code IS NULL)),
  UNIQUE (organization_id, id)
);
CREATE UNIQUE INDEX billing_service_code_uq ON billing_service (organization_id, lower(code));
CREATE UNIQUE INDEX billing_service_procedure_uq ON billing_service (organization_id, lower(procedure_system), lower(procedure_code)) WHERE procedure_code IS NOT NULL AND active;
CREATE TRIGGER billing_service_touch BEFORE UPDATE ON billing_service FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_tenant_rls('billing_service');

-- Medications are billed from prescriptions (and from dispensing once pharmacy arrives).
ALTER TABLE medication ADD COLUMN tax_key text CHECK (tax_key IS NULL OR tax_key ~ '^[a-z][a-z0-9_]{1,30}$');

-- ----------------------------------------------------------------------------
-- Price list (FR-BIL-002; BR-009, BR-015): effective-dated, per payer type, never overlapping.
-- A price change closes the current row and opens the next; rows are never deleted.
-- ----------------------------------------------------------------------------
CREATE TABLE tariff (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  item_kind        text NOT NULL CHECK (item_kind IN ('service','medication')),
  service_id       uuid,
  medication_id    uuid,
  payer_type       text NOT NULL DEFAULT 'self_pay' CHECK (payer_type ~ '^[a-z][a-z0-9_]{1,30}$'),
  price_minor      bigint NOT NULL CHECK (price_minor >= 0 AND price_minor <= 1000000000000),
  -- The minor units are only meaningful with their currency AND decimals: a price is never read
  -- in another currency or at another number of decimals (BR-014).
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  currency_decimals smallint NOT NULL CHECK (currency_decimals BETWEEN 0 AND 4),
  effective_from   timestamptz NOT NULL,
  effective_to     timestamptz,
  note             text CHECK (note IS NULL OR length(note) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  CONSTRAINT tariff_range CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT tariff_item CHECK ((item_kind = 'service') = (service_id IS NOT NULL) AND (item_kind = 'medication') = (medication_id IS NOT NULL)),
  FOREIGN KEY (organization_id, service_id) REFERENCES billing_service (organization_id, id),
  FOREIGN KEY (organization_id, medication_id) REFERENCES medication (organization_id, id),
  UNIQUE (organization_id, id),
  CONSTRAINT tariff_no_overlap EXCLUDE USING gist (
    organization_id WITH =,
    item_kind WITH =,
    (coalesce(service_id, medication_id)) WITH =,
    payer_type WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  )
);
CREATE INDEX tariff_lookup_idx ON tariff (organization_id, item_kind, service_id, medication_id, payer_type, effective_from DESC);

-- Never back-dated: a price starts now or later, and only the end of an interval that is still
-- open may be set — to now or later (closing it for the next price). An invoice already priced
-- therefore keeps its price. One second of tolerance absorbs the application's clock reading.
CREATE OR REPLACE FUNCTION app.tariff_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.effective_from < now() - interval '1 second' THEN
      RAISE EXCEPTION 'TARIFF_PAST: a price cannot start in the past' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'effective_to') IS DISTINCT FROM (to_jsonb(OLD) - 'effective_to') THEN
    RAISE EXCEPTION 'TARIFF_LOCKED: a price is never edited; set a new price from a date' USING ERRCODE = 'UC001';
  END IF;
  IF OLD.effective_to IS NOT NULL AND OLD.effective_to <= now() THEN
    RAISE EXCEPTION 'TARIFF_LOCKED: a past price interval is history' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.effective_to IS NULL OR NEW.effective_to < now() - interval '1 second' THEN
    RAISE EXCEPTION 'TARIFF_PAST: a price interval ends now or later, never in the past' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tariff_guard BEFORE INSERT OR UPDATE ON tariff FOR EACH ROW EXECUTE FUNCTION app.tariff_guard();
SELECT app.enable_tenant_rls('tariff');

-- ----------------------------------------------------------------------------
-- Invoice (FR-BIL-004, 005) — draft → finalized → void. The number is given at finalization
-- (gap-free per year), the currency is fixed at creation.
-- ----------------------------------------------------------------------------
CREATE TABLE invoice (
  id                 uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id    uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id            uuid NOT NULL,
  patient_id         uuid NOT NULL,
  encounter_id       uuid,
  number             text CHECK (number IS NULL OR length(number) BETWEEN 1 AND 40),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','finalized','void')),
  currency           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  currency_decimals  smallint NOT NULL CHECK (currency_decimals BETWEEN 0 AND 4),
  service_date       date NOT NULL,
  price_as_of        timestamptz NOT NULL,
  subtotal_minor     bigint NOT NULL DEFAULT 0,
  tax_minor          bigint NOT NULL DEFAULT 0,
  total_minor        bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  note               text CHECK (note IS NULL OR length(note) <= 1000),
  finalized_at       timestamptz,
  finalized_by       uuid,
  void_at            timestamptz,
  void_by            uuid,
  void_reason        text CHECK (void_reason IS NULL OR length(void_reason) BETWEEN 3 AND 500),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  row_version        integer NOT NULL DEFAULT 1,
  CONSTRAINT invoice_total_math CHECK (total_minor = subtotal_minor + tax_minor),
  CONSTRAINT invoice_number_when_final CHECK ((status = 'draft') OR number IS NOT NULL OR (status = 'void' AND finalized_at IS NULL)),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, encounter_id) REFERENCES encounter (organization_id, id)
);
CREATE UNIQUE INDEX invoice_number_uq ON invoice (organization_id, number) WHERE number IS NOT NULL;
-- One live invoice per encounter (a voided one may be replaced).
CREATE UNIQUE INDEX invoice_one_per_encounter ON invoice (organization_id, encounter_id) WHERE encounter_id IS NOT NULL AND status <> 'void';
CREATE INDEX invoice_patient_idx ON invoice (organization_id, patient_id, created_at DESC);
CREATE INDEX invoice_status_idx ON invoice (organization_id, site_id, status, service_date);
CREATE TRIGGER invoice_touch BEFORE UPDATE ON invoice FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE invoice_line (
  id                      uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id         uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  invoice_id              uuid NOT NULL,
  sort                    integer NOT NULL DEFAULT 0,
  source                  text NOT NULL CHECK (source IN ('encounter_default','procedure','prescription','manual')),
  source_id               uuid,
  item_kind               text NOT NULL CHECK (item_kind IN ('service','medication','other')),
  service_id              uuid,
  medication_id           uuid,
  code                    text CHECK (code IS NULL OR length(code) <= 60),
  description             text NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  quantity                numeric(12,3) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  unit_price_minor        bigint CHECK (unit_price_minor IS NULL OR (unit_price_minor >= 0 AND unit_price_minor <= 1000000000000)),
  price_source            text NOT NULL CHECK (price_source IN ('tariff','exception','none')),
  tariff_id               uuid,
  price_exception_reason  text CHECK (price_exception_reason IS NULL OR length(price_exception_reason) BETWEEN 3 AND 500),
  price_exception_by      uuid,
  tax_key                 text,
  tax_rate_bp             integer NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  tax_inclusive           boolean NOT NULL DEFAULT false,
  net_minor               bigint NOT NULL DEFAULT 0,
  tax_minor               bigint NOT NULL DEFAULT 0,
  total_minor             bigint NOT NULL DEFAULT 0,
  -- BR-023: each line is attributed to exactly one payer. Self-pay until payer split arrives.
  payer                   text NOT NULL DEFAULT 'patient' CHECK (payer IN ('patient')),
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  -- A line never exceeds 10^12 minor units, so any invoice total stays an exact integer in JS.
  CONSTRAINT invoice_line_math CHECK (total_minor = net_minor + tax_minor AND net_minor >= 0 AND tax_minor >= 0 AND total_minor <= 2000000000000),
  CONSTRAINT invoice_line_priced CHECK ((price_source = 'none') = (unit_price_minor IS NULL)),
  CONSTRAINT invoice_line_exception CHECK ((price_source = 'exception') = (price_exception_reason IS NOT NULL)),
  CONSTRAINT invoice_line_item CHECK (
    (item_kind = 'service' AND service_id IS NOT NULL AND medication_id IS NULL) OR
    (item_kind = 'medication' AND medication_id IS NOT NULL AND service_id IS NULL) OR
    (item_kind = 'other' AND service_id IS NULL AND medication_id IS NULL)),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoice (organization_id, id),
  FOREIGN KEY (organization_id, service_id) REFERENCES billing_service (organization_id, id),
  FOREIGN KEY (organization_id, medication_id) REFERENCES medication (organization_id, id),
  FOREIGN KEY (organization_id, tariff_id) REFERENCES tariff (organization_id, id)
);
CREATE INDEX invoice_line_invoice_idx ON invoice_line (organization_id, invoice_id, sort);

-- Lines change only while the invoice is a draft (and never move to another invoice). The
-- invoice row is share-locked, so a line cannot slip in while another transaction finalizes it.
CREATE OR REPLACE FUNCTION app.invoice_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_inv    uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'INVOICE_LOCKED: a line belongs to one invoice' USING ERRCODE = 'UC001';
  END IF;
  SELECT status INTO v_status FROM invoice WHERE id = v_inv FOR SHARE;
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'INVOICE_LOCKED: lines change only while the invoice is a draft' USING ERRCODE = 'UC001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER invoice_line_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_line FOR EACH ROW EXECUTE FUNCTION app.invoice_line_guard();
SELECT app.enable_tenant_rls('invoice_line');

-- ----------------------------------------------------------------------------
-- Payments, deposits and refunds (FR-BIL-006…009, 012; BR-011, BR-018)
-- A payment on a draft invoice is a deposit; on a finalized invoice it settles the balance.
-- A refund is a new row pointing at the payment it returns; nothing is ever edited.
-- ----------------------------------------------------------------------------
CREATE TABLE payment (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id           uuid NOT NULL,
  invoice_id        uuid NOT NULL,
  patient_id        uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('payment','refund')),
  amount_minor      bigint NOT NULL CHECK (amount_minor > 0),
  currency          text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  method            text NOT NULL CHECK (method ~ '^[a-z][a-z0-9_]{1,30}$'),
  reference         text CHECK (reference IS NULL OR length(reference) <= 100),
  refund_of         uuid,
  reason            text CHECK (reason IS NULL OR length(reason) BETWEEN 3 AND 500),
  receipt_number    text NOT NULL CHECK (length(receipt_number) BETWEEN 1 AND 40),
  idempotency_key   text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 100),
  received_at       timestamptz NOT NULL DEFAULT now(),
  -- Who handed the money over (a payment: who took it). Payments are reconciled per this cashier.
  received_by       uuid NOT NULL,
  -- A refund is authorized by someone allowed to (FR-BIL-009) and paid out by a cashier, whose
  -- closing it reduces; the two may be the same person.
  authorized_by     uuid,
  closing_id        uuid,
  CONSTRAINT payment_refund_link CHECK ((kind = 'refund') = (refund_of IS NOT NULL)),
  CONSTRAINT payment_refund_reason CHECK (kind = 'payment' OR reason IS NOT NULL),
  CONSTRAINT payment_refund_authorized CHECK ((kind = 'refund') = (authorized_by IS NOT NULL)),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, receipt_number),
  UNIQUE (organization_id, idempotency_key),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoice (organization_id, id),
  FOREIGN KEY (organization_id, patient_id) REFERENCES patient (organization_id, id),
  FOREIGN KEY (organization_id, refund_of) REFERENCES payment (organization_id, id),
  FOREIGN KEY (organization_id, received_by) REFERENCES app_user (organization_id, id),
  FOREIGN KEY (organization_id, authorized_by) REFERENCES app_user (organization_id, id)
);
CREATE INDEX payment_invoice_idx ON payment (organization_id, invoice_id, received_at);
CREATE INDEX payment_open_idx ON payment (organization_id, received_by, received_at) WHERE closing_id IS NULL;

-- Net paid on an invoice = payments − refunds (BR-018: always recomputed from source rows).
CREATE OR REPLACE FUNCTION app.invoice_paid_minor(p_invoice uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(CASE WHEN kind = 'payment' THEN amount_minor ELSE -amount_minor END), 0)::bigint
    FROM payment WHERE invoice_id = p_invoice
$$;

CREATE OR REPLACE FUNCTION app.payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_inv      record;
  v_orig     record;
  v_refunded bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The only change: a cashier closing claims the payment, once.
    IF (to_jsonb(NEW) - 'closing_id') IS DISTINCT FROM (to_jsonb(OLD) - 'closing_id') OR OLD.closing_id IS NOT NULL OR NEW.closing_id IS NULL THEN
      RAISE EXCEPTION 'PAYMENT_LOCKED: payments are never edited; record a refund' USING ERRCODE = 'UC001';
    END IF;
    RETURN NEW;
  END IF;

  -- Serialize money on one invoice: every payment and refund takes the invoice row lock.
  SELECT id, status, total_minor, currency, patient_id INTO v_inv FROM invoice WHERE id = NEW.invoice_id FOR UPDATE;
  IF v_inv.id IS NULL OR v_inv.status = 'void' THEN
    RAISE EXCEPTION 'INVOICE_LOCKED: no payment on a void invoice' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.currency <> v_inv.currency OR NEW.patient_id <> v_inv.patient_id THEN
    RAISE EXCEPTION 'PAYMENT_INVALID: currency and patient follow the invoice' USING ERRCODE = 'UC001';
  END IF;
  IF NEW.closing_id IS NOT NULL THEN
    RAISE EXCEPTION 'PAYMENT_INVALID: a new payment is not yet closed' USING ERRCODE = 'UC001';
  END IF;

  IF NEW.kind = 'payment' THEN
    IF v_inv.status = 'finalized' AND app.invoice_paid_minor(NEW.invoice_id) + NEW.amount_minor > v_inv.total_minor THEN
      RAISE EXCEPTION 'OVERPAYMENT: the payment is more than the balance' USING ERRCODE = 'UC001';
    END IF;
  ELSE
    SELECT id, invoice_id, kind, amount_minor INTO v_orig FROM payment WHERE id = NEW.refund_of;
    IF v_orig.id IS NULL OR v_orig.kind <> 'payment' OR v_orig.invoice_id <> NEW.invoice_id THEN
      RAISE EXCEPTION 'REFUND_INVALID: a refund returns a payment of the same invoice' USING ERRCODE = 'UC001';
    END IF;
    SELECT coalesce(sum(amount_minor), 0) INTO v_refunded FROM payment WHERE refund_of = NEW.refund_of;
    IF v_refunded + NEW.amount_minor > v_orig.amount_minor THEN
      RAISE EXCEPTION 'REFUND_TOO_LARGE: more than the payment it returns' USING ERRCODE = 'UC001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_guard BEFORE INSERT OR UPDATE ON payment FOR EACH ROW EXECUTE FUNCTION app.payment_guard();
SELECT app.enable_tenant_rls('payment');

-- The line arithmetic of money.ts, in exact integer numerics: gross = qty × price, rounded half
-- away from zero once; exclusive tax = gross × rate; inclusive tax = gross × rate / (1 + rate).
CREATE OR REPLACE FUNCTION app.line_amounts(p_qty numeric, p_price bigint, p_bp integer, p_inclusive boolean, OUT net bigint, OUT tax bigint)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  g numeric := div(2 * (p_qty * 1000) * p_price + 1000, 2000);
BEGIN
  IF p_inclusive THEN
    tax := div(2 * g * p_bp + (10000 + p_bp), 2 * (10000 + p_bp));
    net := g - tax;
  ELSE
    net := g;
    tax := div(2 * g * p_bp + 10000, 20000);
  END IF;
END $$;

-- Invoice transitions and the finalization check (BR-010, BR-018).
CREATE OR REPLACE FUNCTION app.invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changed text[];
  v_lines record;
BEGIN
  SELECT coalesce(array_agg(o.key), '{}') INTO changed
    FROM jsonb_each(to_jsonb(OLD)) o JOIN jsonb_each(to_jsonb(NEW)) n USING (key)
   WHERE o.value IS DISTINCT FROM n.value AND o.key NOT IN ('updated_at', 'updated_by', 'row_version');

  IF changed && ARRAY['id', 'organization_id', 'site_id', 'patient_id', 'encounter_id', 'currency', 'currency_decimals', 'created_at', 'created_by'] THEN
    RAISE EXCEPTION 'INVOICE_LOCKED: patient, visit and currency of an invoice never change' USING ERRCODE = 'UC001';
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
CREATE TRIGGER invoice_guard BEFORE UPDATE ON invoice FOR EACH ROW EXECUTE FUNCTION app.invoice_guard();
SELECT app.enable_tenant_rls('invoice');

-- ----------------------------------------------------------------------------
-- Cashier closing (FR-BIL-010): what the system expected per payment method, what the cashier
-- counted, the difference. Immutable; each payment belongs to at most one closing.
-- ----------------------------------------------------------------------------
CREATE TABLE cashier_closing (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  site_id           uuid NOT NULL,
  cashier_user_id   uuid NOT NULL,
  number            text NOT NULL CHECK (length(number) BETWEEN 1 AND 40),
  currency          text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  currency_decimals smallint NOT NULL,
  period_start      timestamptz NOT NULL,
  period_end        timestamptz NOT NULL,
  payment_count     integer NOT NULL,
  payments_minor    bigint NOT NULL,
  refunds_minor     bigint NOT NULL,
  -- {method: minor} — expected from the payments, declared by the cashier, declared − expected
  expected          jsonb NOT NULL,
  declared          jsonb NOT NULL,
  difference        jsonb NOT NULL,
  note              text CHECK (note IS NULL OR length(note) <= 1000),
  closed_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT closing_period CHECK (period_end >= period_start),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, site_id) REFERENCES site (organization_id, id),
  FOREIGN KEY (organization_id, cashier_user_id) REFERENCES app_user (organization_id, id)
);
CREATE INDEX cashier_closing_idx ON cashier_closing (organization_id, cashier_user_id, closed_at DESC);
CREATE TRIGGER cashier_closing_append_only BEFORE UPDATE OR DELETE ON cashier_closing FOR EACH ROW EXECUTE FUNCTION app.append_only();
SELECT app.enable_tenant_rls('cashier_closing');
ALTER TABLE payment ADD CONSTRAINT payment_closing_fk FOREIGN KEY (organization_id, closing_id) REFERENCES cashier_closing (organization_id, id);

-- A closing claims only the cashier's own payments of its period, and only in the transaction
-- that creates it — a closed shift never gains a payment later.
CREATE OR REPLACE FUNCTION app.payment_closing_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.closing_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM cashier_closing c
        WHERE c.id = NEW.closing_id AND c.cashier_user_id = NEW.received_by
          AND c.closed_at = now() AND NEW.received_at BETWEEN c.period_start AND c.period_end) THEN
    RAISE EXCEPTION 'PAYMENT_LOCKED: a closing covers only the cashier''s own payments of its period, when it is made' USING ERRCODE = 'UC001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_closing_check BEFORE UPDATE ON payment FOR EACH ROW EXECUTE FUNCTION app.payment_closing_check();

-- At commit, the closing's figures are exactly the payments it claimed (count, payments,
-- refunds and the expected amount per method).
CREATE OR REPLACE FUNCTION app.cashier_closing_totals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v record;
BEGIN
  SELECT count(*) AS n,
         coalesce(sum(amount_minor) FILTER (WHERE kind = 'payment'), 0) AS paid,
         coalesce(sum(amount_minor) FILTER (WHERE kind = 'refund'), 0) AS refunded,
         coalesce((SELECT jsonb_object_agg(method, s) FROM (
                     SELECT method, sum(CASE WHEN kind = 'payment' THEN amount_minor ELSE -amount_minor END) AS s
                       FROM payment WHERE closing_id = NEW.id GROUP BY method) m), '{}'::jsonb) AS expected
    INTO v FROM payment WHERE closing_id = NEW.id;
  IF v.n <> NEW.payment_count OR v.paid <> NEW.payments_minor OR v.refunded <> NEW.refunds_minor OR v.expected <> NEW.expected THEN
    RAISE EXCEPTION 'CLOSING_TOTALS: a closing''s figures are the payments it covers' USING ERRCODE = 'UC001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cashier_closing_totals AFTER INSERT ON cashier_closing DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.cashier_closing_totals();

-- Financial records are never removed (BR-016); history is append-only.
REVOKE DELETE ON tariff, invoice, payment, cashier_closing, billing_service FROM ucms_app;
REVOKE UPDATE ON cashier_closing FROM ucms_app;
