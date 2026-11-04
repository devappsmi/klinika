-- ============================================================================
-- 0012 — Dashboard and core reports (BRD §5.7: FR-ADM-008, 009, 015)
--
-- Reports are read from the operational tables — no copy of the data, nothing a report could
-- drift from. Every figure is dated by an event that never moves (a visit's start, an invoice's
-- finalization or void, a payment's receipt, a stock movement), so a past period reports the
-- same numbers whenever it is run. These indexes keep those period scans cheap.
-- ============================================================================

CREATE INDEX encounter_started_idx ON encounter (organization_id, site_id, started_at);
CREATE INDEX invoice_finalized_idx ON invoice (organization_id, finalized_at) WHERE finalized_at IS NOT NULL;
CREATE INDEX invoice_voided_idx ON invoice (organization_id, void_at) WHERE void_at IS NOT NULL;
CREATE INDEX payment_received_idx ON payment (organization_id, received_at);
CREATE INDEX patient_created_idx ON patient (organization_id, created_at);
CREATE INDEX stock_movement_time_idx ON stock_movement (organization_id, site_id, created_at);

-- ----------------------------------------------------------------------------
-- A line keeps the category it was billed under. Revenue by category reads it from the line,
-- not from the service catalog — moving a service to another category later never moves
-- last quarter's revenue with it. Written by the database whenever a draft line is written;
-- a final invoice's lines never change (invoice_line_guard), so neither does their category.
-- ----------------------------------------------------------------------------
ALTER TABLE invoice_line ADD COLUMN category text;

CREATE OR REPLACE FUNCTION app.invoice_line_category() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.category := coalesce(app.line_category(NEW.item_kind, NEW.service_id), 'other');
  RETURN NEW;
END $$;
-- Named to run before the other BEFORE triggers on invoice_line (they fire in name order).
CREATE TRIGGER invoice_line_a_category BEFORE INSERT OR UPDATE ON invoice_line FOR EACH ROW EXECUTE FUNCTION app.invoice_line_category();

-- Lines written before this migration: their category as the catalog says now (the best there
-- is). One transaction; the guards and row security are back on before it commits.
ALTER TABLE invoice_line DISABLE TRIGGER USER;
ALTER TABLE invoice_line NO FORCE ROW LEVEL SECURITY;
UPDATE invoice_line SET category = coalesce(app.line_category(item_kind, service_id), 'other');
ALTER TABLE invoice_line FORCE ROW LEVEL SECURITY;
ALTER TABLE invoice_line ENABLE TRIGGER USER;
ALTER TABLE invoice_line ALTER COLUMN category SET DEFAULT 'other';
ALTER TABLE invoice_line ALTER COLUMN category SET NOT NULL;
ALTER TABLE invoice_line ADD CONSTRAINT invoice_line_category_known
  CHECK (category IN ('consultation', 'procedure', 'laboratory', 'imaging', 'supply', 'administrative', 'other', 'medication'));
