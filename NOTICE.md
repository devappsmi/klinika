# Third-party content

## LOINC®

This material contains content from LOINC (http://loinc.org). LOINC is copyright © 1995-2026, Regenstrief Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is available at no cost under the license at http://loinc.org/license.

LOINC® is a registered United States trademark of Regenstrief Institute, Inc.

UCMS bundles one LOINC file: the **LOINC Universal Lab Orders Value Set** (about 1,500 commonly ordered laboratory tests and panels, with LOINC's long common names), as `apps/api/db/codesets/loinc-lab-orders-2026-11.tsv.gz`, built by `scripts/build-loinc-lab-orders.mjs` from the CSV that LOINC publishes. Names and codes are as LOINC publishes them. The same notice is kept in `apps/api/db/codesets/manifest.json` (field `licence`), shown on the *Tests & labs* page and returned with every search of the set.

The version label `2026-11` is the month the file was downloaded; the file itself does not carry LOINC's release number.

> The wording above is the notice LOINC asks to be shown, written from memory of the license page; it was not possible to check it against http://loinc.org/license from the development environment. Check it there before a public release (OD-22).

## Other bundled content

ICD-10 (WHO 2019) and ICD-10-CM: see the `licence` field of each entry in `apps/api/db/codesets/manifest.json` (a WHO licence is required before UCMS is offered commercially with the WHO content).
