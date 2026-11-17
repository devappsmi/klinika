-- ============================================================================
-- 0018 — A third kind of code set bundled with UCMS: `lab_order`.
--
-- The LOINC Universal Lab Orders Value Set (the commonly ordered laboratory tests and panels, with LOINC's
-- long common names) is loaded by the bundled code set loader (src/db/codesets.ts) into the same shared,
-- read-only catalog as the ICD-10 sets (0014). It is searched when a clinic builds its test catalog
-- (GET /v1/loinc/lab-orders); it is not a set a clinic codes diagnoses with, so it has its own kind.
-- Forward-only: the kind CHECK only gains a value.
-- ============================================================================
ALTER TABLE system_code_system DROP CONSTRAINT system_code_system_kind_check;
ALTER TABLE system_code_system ADD CONSTRAINT system_code_system_kind_check CHECK (kind IN ('diagnosis', 'procedure', 'lab_order'));
