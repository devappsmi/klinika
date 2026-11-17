# UCMS — Universal Clinic Management System

Cloud multi-tenant clinic system for outpatient clinics, country-agnostic, Free Core.
Source of truth for *why*: **BRD v1.3** · *what*: **Function List & Rencana Development** ·
*how*: **ADR-001** (backend/data) · **ADR-002** (frontend) · **Rencana Phase 1 (Revisi)**.
Copies of the BRD, the function list, the build/status log and the VPS runbook are in `docs/`;
`CLAUDE.md` is the hand-over for coding assistants (rules, commands, definition of done, status).

```
apps/api    NestJS (Fastify) · PostgreSQL RLS multi-tenant · Drizzle (SQL-first)
apps/web    Nuxt 4 + Vuetify 4 SPA · i18n en + pseudo-locale · PWA shell
packages/   shared packages (none yet)
scripts/    check-tenant-rules.mjs — BR-030/031 static guard
```

## Phase 1 status

| WS | Scope | Status |
|---|---|---|
| **WS-1** Fondasi multi-tenant | schema `organization_id`/`site_id`, RLS **enabled + forced**, `SET LOCAL` tenant context, non-superuser role, two-tenant harness in CI | ✅ |
| **WS-2** Identity & access | argon2id + rehash-on-login, lockout, reset, cookie sessions with per-role limits, TOTP MFA + recovery codes (mandatory for Clinic Admin), RBAC with `@RequirePermission` (undeclared = red build), anti-escalation, break-glass, auth rate limiting | ✅ |
| **WS-3** Org, config & localization | clinic/site profile, site deactivation, site-scoped roles; effective-dated `config_setting` with EXCLUDE constraint, as-of reads, scheduling/cancel, history; localization bundle (Intl, per-currency minor digits, site timezone override); conservative regulatory defaults; identifier types; server message catalog; generated pseudo.json; RTL wiring | ✅ |
| WS-4 Audit | append-only `audit_event`, monthly partitions; viewer with combined filters, keyset paging, always-bounded range (partition pruning), before/after diff, audited CSV export ✅ · read-access log for clinical records (category `read`, same transaction as the read) ✅ · clinical values redacted for readers without `clinical.read` ✅ | ✅ |
| **WS-5** Signup & provisioning | public sign-up + e-mail verification (token **and** password), resume without duplicates, auto-purge; versioned ToS/DPA with hashed acceptance + CSV export + re-acceptance gate (admin work pauses, clinical never); atomic provisioning (fault-injected at every step), starter content, timing; abuse controls (IP + /24 limits, similar-e-mail / network / device signals → hold, disposable-domain list, review UI, metrics); setup wizard steps 1–4; mail outbox dispatcher (log/SMTP); named platform staff accounts (admin/reviewer, mandatory TOTP, lockout, last-admin rule) for every human platform decision — the API key is automation + first-admin bootstrap only | ✅ |
| WS-6 Platform & delivery | CI (API + web typecheck/tests/build); production images (Node 26, non-root, read-only code, healthcheck); SBOM + provenance; keyless cosign signing on main + `scripts/verify-image.sh` deploy gate (digest-only, signer = this repo's CI); `docker compose --profile app` stack ✅ · staging deploy (needs OD-14), zero-downtime deploy, backup/PITR ⏳ | 🟡 |
| WS-7 Observability & cost | structured logs (here), metering per tenant | ⏳ |
| WS-8 Hardening | auth + sign-up rate limiting, CSRF header, helmet ✅ · fastify 5.12.7 / drizzle 0.45.4 / vitest 4.1.12 security bumps ✅ · structural input limits before validation (GHSA-mrhx-c7xc-m3w5) ✅ · blocking dependency gate with reasoned, expiring exceptions (`security/audit-allowlist.json`) ✅ · OWASP review, global rate limiting, zod 4 migration ⏳ | 🟡 |
| WS-9 PWA offline read cache | conditional on OD-15 | ⏳ (shell only) |

## Phase 2 MVP slice — core clinical flow

Patient → walk-in queue → consultation → prescription → sign-off, on the **02 Patient Shell**
design with the **allergy acknowledgement gate** (Arah-Design-UI). Migration `0006_clinical_core.sql`.

| Area | What is enforced, and where |
|---|---|
| Patients (FR-PAT-001…007, 011, 012) | MRN per clinic, immutable (DB trigger); identifier types/format/uniqueness from configuration; duplicate warning before a second record (BR-004); minimal-data registration for unidentified patients; one search box (MRN, identifier, phone, name, birth date); allergies with three states — recorded / none known / never asked |
| Queue (FR-APT-005…007, 012) | walk-in ticket = check-in, numbered per site per day; one active ticket per patient; arrival, number and patient immutable (DB) |
| Encounter (FR-CLN-001…018) | nurse triage draft (chief complaint, reason for visit, subjective, vitals) → practitioner takes over; vitals stored in canonical UCUM units with plausibility ranges; coded (bundled ICD-10 / ICD-10-CM, or the clinic's own sets) or free-text diagnoses, one primary; autosave with row-version checks — **every** change to the encounter moves its version, so nobody signs content they have not seen; sign-off names what is missing; licence enforcement off/warn/block (BR-022) |
| Signed record (BR-007) | deny-by-default DB guard: only the workflow's transitions, no side-column edits, no forged versions; correction = new version inside the clinic's window (default 0 h = addendum only); addenda append-only; no DELETE grant on clinical tables |
| Prescriptions (FR-RX-001…009) | catalog or free text; signing requires the allergy review, and a **reason** when an allergy text-matches or allergies were never asked; signed = never edited (DB), cancel and prescribe again; encounter → prescription lock order, so a prescription can never be signed into a visit being cancelled or signed; printable prescription and visit summary from the signed version |

Not in this slice: payers, pharmacy dispensing, drug-class allergy knowledge (FR-RX-007 needs a licensed source — matching is
text-only and the review dialog always lists every active allergy). Code sets: bundled since the OD-05 slice below.

## Phase 2 MVP slice — cashier & billing (patient self-pay)

Signed visit → cashier worklist → invoice → payment / deposit → receipt → refund → cashier
closing. Migration `0007_billing.sql`. Money is integer **minor units** with the currency and
its decimals stored on every price and invoice (BR-014); tax in basis points, rounded half away
from zero once per line.

| Area | What is enforced, and where |
|---|---|
| Catalog & price list (FR-BIL-001/002) | services (category, tax, "every visit", procedure code that charges it automatically); prices are effective-dated, never overlap (EXCLUDE), are **never back-dated** and never edited — by the API *and* the DB; medications priced per unit |
| Charges & invoice (FR-BIL-003…005) | charges generated from the visit (every-visit services, coded procedures, signed prescriptions — switchable); a missing price blocks finalization until someone authorized sets an exception price with a reason; lowering or removing a visit charge needs a reason (audited); a line taxed at a rate that is no longer configured is flagged and re-taxed by "re-read charges"; finalized = numbered gap-free per year, never edited, voided only with a reason and nothing paid. The DB re-checks every line's quantity × price × tax at finalization |
| Payments (FR-BIL-006…008, 012) | clinic-defined manual methods, reference where required; deposits on drafts; partial payments; overpayment refused (API + DB, invoice row lock); a retried request with the same key is the same payment, the same answer (UAT-012); receipt per payment with its own number |
| Refunds & void (FR-BIL-009) | authorized only, never more than the payment, their own receipt; **paid out by a named cashier** — the refund belongs to that cashier's closing; the authorizer is recorded |
| Cashier closing (FR-BIL-010) | expected per method = my payments − refunds since my last closing; counted/confirmed per method, difference recorded; immutable; the DB lets a closing claim only its cashier's payments of its period, in its own transaction, and checks its figures at commit |
| Currency | once prices or invoices exist, the currency and its decimals can no longer change (`CONFIG_LOCKED_BY_BILLING`) — set them (e.g. IDR with 0 decimals) before entering prices |

Not in this slice: credit notes, discounts beyond the price exception (FR-BIL-016), revenue
reports, payment gateways. Payers and split billing: next section.

## Phase 2 MVP slice — payers, guarantors & split billing

Payer master + contracts → the patient's guarantor (member ID, validity) → the visit invoice
split per contract (covered kinds of charges to the payer at the payer's price list, the rest to
the patient) → finalize = the payer's part becomes a **claim** → patient pays their part, the
claim is submitted, paid by the payer, or the rest written off → receivables with aging, claim
document pack. Migration `0011_payers.sql` (including the fixes from the independent review).

| Area | What is enforced, and where |
|---|---|
| Payers (FR-BIL-013) | insurer / TPA / corporate / other, unique code, a **price list** key, contact; contracts with a validity range and the kinds of charges they cover (service categories + medication). Contracts of one payer never overlap (EXCLUDE); only a contract's end changes; a new contract ends the open one the day before. Payers are made inactive, never deleted |
| Price list by payer (FR-BIL-002) | tariffs per price list (`self_pay` or a payer's list), same never-back-dated, never-overlapping rules; a payer's line is priced from its list, and where the list has no price, from self-pay |
| Guarantors (FR-PAT-013) | enrolment of a patient with a payer: member ID (one active member ID per payer), plan, validity, active; never moved to another patient or payer; never deleted. Registration and the cashier record them on the patient page |
| Split billing (FR-BIL-014, UC-05, BR-023) | a new invoice takes the patient's **only** guarantor valid on the service date (several → the cashier chooses; none → self-pay, with the reason shown). Each line goes to the payer or the patient as the contract says; the cashier may bill a line to the other party **with a reason** (audited), and back. Sending the payer a charge its contract does not cover needs an authorizer (`billing.void_refund.authorize`); the cashier may decline a covered charge to the patient. Who decided is stored on the line; "re-read charges" keeps these choices; a line that changes party leaves an exception price behind. The DB refuses: a payer line without a guarantor, a guarantor that is not this patient's enrolment with this payer, finalizing when the guarantor does not cover the service date, a line billed against the contract without a reason (or without who), a payer's negotiated price charged to the patient, a tariff line at another price than its tariff, a payer's line at self-pay price when the payer's list has one, and moving an invoice's service date or pricing instant. Finalizing share-locks the enrolment, payer, contract and services it judges |
| Claims & payments (FR-BIL-014/017) | finalizing writes the claim (the payer's part) — **in the database**, never by hand. Payments carry their party: the patient pays at most the patient's part (deposits included), the payer at most what it still owes, a refund goes back to who paid. Claim states open → submitted → partly paid → paid / written off / void (derived). A write-off closes **exactly** what is still owed, with a reason, by someone allowed to authorize (`billing.void_refund.authorize`), stamped by the DB with the time it happens; a payer refund later reopens that much (paid again, written off again, or all refunded and the invoice voided). A submission is dated between finalization and today. Deposits above the patient's part are a problem shown on the draft |
| Receivables (FR-BIL-017) | per payer: outstanding, submitted part, aging 0–30 / 31–60 / 61–90 / 90+ days since finalization (as of today or a later date); per patient: their open part of final invoices (totals over all, list of the oldest 500); claims list by payer and state, filtered in SQL. The cashier's "open" list means the patient still owes something |
| Claim pack (FR-BIL-015) | one printable sheet per claim: payer, member ID and plan as at finalization, patient, visit summary (practitioner + licence, complaint, coded diagnoses, procedures — **only for a signed visit**), the payer's itemized lines and amount claimed, the patient's lines apart (with the reasons lines were moved). Printed only by those who prepare claims (`billing.invoice.create`), not by every invoice reader; every print is audited |

Not in this slice: per-plan limits (plafon) and co-payments that split one line between parties,
pre-authorization / guarantee letters, electronic claim submission (BPJS / insurer portals),
payer remittance matching, credit notes.

## Phase 2 MVP slice — dashboard & core reports

The home screen shows today at the site in the sections the user's role works in; seven core
reports read straight from the operational tables, for a period and a site, and export to CSV,
Excel or print/PDF. Migration `0012_reporting.sql`: indexes, and the billed category kept on each invoice line — no copy of the data.

| Area | What is enforced, and where |
|---|---|
| Dashboard (FR-ADM-008) | `GET /v1/dashboard`: front desk (appointments, queue, registrations), my clinical day (my queue, visits, unsigned charts), pharmacy (prescriptions to dispense, low stock, near-expiry and expired batches), cashier (visits to bill, drafts, unpaid balances, collected today), and for the manager/administrator the clinic's figures — today, month to date, owed to the clinic, a 14-day trend. Sections follow permissions (a cashier sees what they took, the site's takings are the manager's); **counts and sums only**, each tile opens the worklist where the names are (under that screen's own permission and read log). Refreshes every minute while open |
| Reports (FR-ADM-015) | revenue (by category, service/item, payer, payment method, day), payments (by method, day, cashier, closings), outstanding (patients and payers, aged 0–30 / 31–60 / 61–90 / 90+), tax (by rate: taxable base, tax), visits (by day and practitioner, appointments, no-shows, registrations), top 50 diagnoses (signed visits, differentials not counted; one code across code-set versions; uncoded text seen for one patient only is counted, not listed, in the clinic-wide view), stock (opening, received, dispensed, adjusted, closing per item). **No report names a patient** |
| Who sees what (BRD §3.1) | manager (`reports.aggregate`) and administrator (`reports.full`): every report, whole clinic; doctor (`reports.own_activity`): own visits and diagnoses; pharmacy (`reports.pharmacy`): stock; cashier (`reports.cashier`): own payments and closings. A user limited to some sites sees only those |
| Same numbers every time (FR-LAP-16) | every figure is dated by an event that never moves: a visit's start, an invoice's finalization (+) and void (−, **in the period of the void**), a payment's receipt (refunds −), a stock movement. A visit's state (signed, not signed, cancelled) is judged **as at the end of the period** from when those happened; diagnoses come from the **signed version** of the record (append-only), so a later correction counts in later periods; revenue by category uses the category **stored on the invoice line** (migration 0012). Days are the clinic's calendar days in its time zone (a site's own zone when one site is chosen, or the user works at one site); a period is at most 366 days; default = this month so far. Outstanding balances are as of today |
| Export (FR-ADM-009) | `GET /v1/reports/:key/export?format=csv|xlsx[&table=…]`: the same tables as the screen, labelled from the server catalog. CSV with a heading, summary and every table (or one table alone), money in major units, numbers written as numbers; XLSX with a Summary sheet and one sheet per table (number formats, totals in bold; no dependency — a minimal OOXML writer). PDF = the print view. Whoever may see a report may export it; every view and export is audited (`report.viewed`, `report.exported`) |
| Charts | one value axis (never two), thin columns from a zero baseline, 2px lines, hover and keyboard tooltips; colours from a palette checked for colour-blind separation in light and dark; every charted value is also in a table |

Not in this slice: configurable indicators (FR-LAP-17), scheduled/e-mailed reports, multi-site
consolidation beyond the site filter (FR-ADM-002), comparison with a previous period, the
SATUSEHAT/BPJS and Dinas Kesehatan reports.

## Phase 2 MVP slice — P0 completion: consent, document templates, import, full export

The four P0 functions left: patients' consent, the clinic's own printed documents, bringing
master data in from spreadsheets, and taking all data out. Migration `0013_p0_completion.sql`:
`consent_form`, `patient_consent`, `data_import` (all append-only, RLS); templates are
configuration (`config_setting`), so their history is the configuration history.

| Area | What is enforced, and where |
|---|---|
| Consent (FR-PAT-008) | Three kinds: treatment, use of health data (`data_processing`, which also covers Syntechmi as processor), being contacted (with channels: SMS, e-mail, phone, WhatsApp, post). The clinic writes its own form text (**Settings → Consent forms**, a suggested draft to start from); a form is never edited — a change is a new version numbered by the database. A decision (granted / refused / withdrawn; signed on paper, electronic or verbal; by the patient or a named representative and relationship; a note) is a new row recorded against the form version shown — a decision against an outdated form is refused (`CONSENT_FORM_OUTDATED`), a withdrawal needs a grant (`CONSENT_NOT_GRANTED`, also a DB guard). `patients.required_consents` (default: data processing) flags a patient who lacks one, or agreed to an older version, on the record header — **care is never blocked**. Printable form with signature lines. Reads and prints logged |
| Document templates (FR-ADM-011) | **Settings → Documents**, per clinic or per site, effective-dated: letterhead (logo — PNG/JPEG/WebP scaled in the browser, ≤ ~150 KB, SVG refused; legal or trading name; address, phone, e-mail, facility identifier on/off; up to 4 extra lines) and per document: prescription (age, address, allergies, diagnoses, licence; A5/A4), receipt (cashier, reference; A5/A4/**80 mm roll**), invoice (patient's address, tax by rate, payment instructions), visit summary (vitals, diagnoses, procedures, plan, prescriptions, follow-up); title, footer and paper for each. The print APIs read an optional field **only when the template prints it** (address, diagnoses, licence). The letterhead also heads the consent form, claim pack and cashier closing. Live preview while editing |
| Master data import (FR-ADM-016) | **Settings → Import data**: templates (.xlsx with a "Columns" sheet documenting every column, or CSV) for patients (a column per identifier type the clinic uses), practitioner licences, services (+ self-pay price), prices per price list, drugs & supplies (+ price), payers; code sets keep their own import (Settings → Code sets). The file (CSV UTF-8 with `,` `;` or tab, or .xlsx; ≤ 10 MB, ≤ 5,000 rows) is sent as the request body and **checked first** (`POST /v1/imports/:kind/check`): every problem by row and column — formats, the clinic's required fields and identifier rules, duplicates in the file and in the clinic, unknown sites/taxes/services/users — and warnings (possible duplicate patients by identifier, name + birth date or phone; an unused price list; a file already imported). The commit (`POST /v1/imports/:kind?sha256=…`) imports **the file that was checked** (same SHA-256), only with no errors and warnings accepted, **all or nothing** in one transaction; each record is audited as if entered by hand (with the import id and row) and the import is kept in history. Money in the currency's major unit, never a guessed thousands separator (`150.000` refused); a long number Excel shortened (`3.2E+15`) is refused — the templates format every column as Text. A licence column the file does not have is left as it is. Files are read in one forward pass with limits (rows counted while reading, no backtracking XML regex, inflated parts ≤ 32 MB), so a crafted file costs a scan, not the server. Permissions per kind: patients = `patients.write` + `config.manage`; licences = `users.manage`; services, prices, payers = `config.manage`; drugs = `pharmacy.catalog` (a price or tax in the file also needs `config.manage`) |
| Full data export (FR-PLT-015, BR-026) | **Switched off since 26 Oct** (`DATA_EXPORT=off`, the default: no menu entry, the API answers 404 `FEATURE_OFF`, the `data.export` permission is not shown in the role editor); the tests run it with `DATA_EXPORT=on`. When on: **Settings → Export all data** (`data.export`): a ZIP streamed from one REPEATABLE READ snapshot — one CSV (RFC 4180; empty cell = NULL, `""` = empty text; timestamps ISO 8601 UTC) or JSON Lines file per table, `schema.json` (columns, types, nullability, primary and foreign keys), `README.md`, `manifest.json` and `SHA256SUMS`. Every table with forced row-level security and a tenant column, read through RLS **and** an explicit tenant filter; credentials left out (password hashes, MFA secrets, recovery codes, sessions, tokens, the e-mail queue). Audited before the first byte (`data.exported`). One export at a time per clinic (a database lock, across API instances), at most two streaming per API instance (`EXPORT_BUSY`); a download that stops reading for 60 s is abandoned and PostgreSQL ends a transaction left idle, so a stalled client never keeps a connection. The browser writes the archive straight to a file the user picks (File System Access; Firefox/Safari download it whole). ZIP64 when the archive passes 4 GiB. The archive holds every clinical record (the Clinic Admin holds `clinical.read` too since 15 Nov 2026, so the export no longer stands apart from what the administrator may read in the app) |

Not in this slice: creating user accounts from the practitioner file (accounts carry roles — they
are created in Settings → Users first), updating existing records by import (an import creates;
prices are the exception), consent captured on a tablet with a drawn signature, scheduled
exports to the clinic's own storage.

## Phase 2 MVP slice — bundled code sets (OD-05), licences, OD-21

Diagnosis code sets ship with UCMS: a clinic no longer imports ICD-10 itself (FR-CLN-011).
Migration `0014_bundled_code_sets.sql`; the content is in `apps/api/db/codesets/`.

| Area | What is enforced, and where |
|---|---|
| Content | **ICD-10 (WHO) 2019** — 12,246 codes (categories and subcategories; chapters and blocks left out) and **ICD-10-CM April 2026** (CDC/NCHS) — 98,147 codes. Each code: its text and whether it is the most specific level (`leaf`: a WHO subcategory, or a category without any; a billable ICD-10-CM code). One gzip TSV per set + `manifest.json` (publisher, licence note, current version) |
| Shared, read-only | `system_code_system` / `system_code`: no `organization_id`, no RLS — the same rows for every clinic, loaded once (≈ 110k rows, not a copy per clinic). `ucms_app` can only read them (INSERT/UPDATE/DELETE/TRUNCATE revoked) |
| Loading | `pnpm db:migrate` — and the deploy's `db-migrate` job and the test setup — loads the sets after the migrations, as the migrator: each set in one transaction; skipped when already loaded with the same SHA-256 (only its name, publisher and licence note follow the manifest — e.g. once a licence is obtained); a released set whose content changed **aborts** (diagnoses point at its codes): a new edition is a new version entry, `current` moves to it, older versions stay. Each set gets its **own partial indexes** (trigram GIN for words, trigram GiST for closest texts, the code without case or dot), so a clinic using ICD-10 (WHO) never reads the 98k ICD-10-CM rows. About 6 s the first time, then nothing; `ANALYZE` afterwards |
| Per clinic | `clinical.bundled_code_sets` (configuration, organization scope, effective-dated, audited): the bundled sets the clinic codes with — default **ICD-10 (WHO)** only. **Settings → Code sets**: *Bundled with UCMS*, a switch per set (publisher, number of codes, licence note), and the clinic's own imported sets below (still possible: procedures, a national edition). A set switched off disappears from search, favourites and new codings; recorded diagnoses keep their code, `set@version` and text |
| Search | `GET /v1/codes` over the clinic's active sets **and** its bundled sets: the exact code first (case, dots and spaces ignored: `j069` = J06.9), codes starting with it, texts containing every word in any order (from 3 characters), shorter texts first; on a tie the clinic's own code, then the bundled sets in the clinic's order. When that leaves room and the query is words (not a code, not punctuation), the closest texts follow (typos: `diabtes`, `hipertensi`), nearest first through each set's GiST index. Wildcards typed (`%`, `_`) are plain text; a 3 s statement timeout bounds any search. Measured with both sets on: 15–80 ms for codes, words and typical typos; up to ~0.5 s for a misspelling of a word found in tens of thousands of ICD-10-CM texts (`subsequnt`). A category (not the most specific level) is marked in the list |
| Diagnoses | `encounter_diagnosis.system_code_id` → `system_code`; CHECK: never both a clinic code and a bundled code, and a code text exactly when one of them is set. A bundled code is accepted from any edition of a set the clinic has switched on (search offers the current one; `404` otherwise); a **correction keeps the codes already on the record** even if their set (bundled or the clinic's own) was switched off since. No procedure set is bundled: procedure codes stay the clinic's own. The clinic's own sets cannot use the bundled keys (`icd10_who`, `icd10_cm`) |
| Favourites | per practitioner: `system_code_favourite` (RLS) beside `code_favourite`, one list on screen. A favourite **follows a new edition** (shown as the same code of the current edition; starring an older edition's code maps to it; removing works with either id); from a set switched off it is hidden and can still be removed |
| Export | `system_code_favourite` is exported; `system_code_id` is marked `external` in `schema.json` (the shared catalog is not clinic data) and explained in the archive's README |

**Licences (decision 26 Oct):** UCMS runs **without any licence** — no licence key, no gate on
entitlements (they are only listed). ICD-10 (WHO) is bundled now for development and pilots;
**a licence from WHO is required before UCMS is offered commercially with it**
(licensing@who.int — release gate "bundled code set licences clean"). ICD-10-CM is public
domain. A practitioner licence is optional while `regulatory.practitioner_license_enforcement`
is `off` (the default): the practitioner list then shows a missing licence as information, not
as an alert.

**OD-21 (decided 26 Oct):** direction **02 Patient Shell** with the **allergy acknowledgement
gate** from direction 03 — as built in the clinical slice (`PatientHeader.vue`, `AllergyGate.vue`).

Not in this slice: a bundled procedure classification, a national ICD-10 edition (import it as
the clinic's own set), translated code texts, ICD-11.

## Phase 2 MVP slice — doctor schedules & appointments

Schedule → free slots → booking → confirm / reschedule / cancel / no-show → check-in into the
existing queue → consultation. Migration `0008_appointments.sql`. An appointment is not an
encounter (BR-006): check-in creates the queue ticket and the walk-in flow takes over.

| Area | What is enforced, and where |
|---|---|
| Schedules (FR-APT-001) | weekly sessions (validity range) and one-off sessions per practitioner, cut into slots of a fixed length with a capacity (1 = timed, more = quota); leave and other absence as blocks; times of day are the site's local time, converted in SQL (DST-safe). A practitioner is never in two overlapping sessions (EXCLUDE constraints); the days and hours of a session never change once created — end it and add a new one. Configuration managers manage everyone's schedule, practitioners (`appointments.own_schedule`) their own, the front desk records leave |
| Booking (FR-APT-002/003, BR-005, UAT-004, EX-002) | revalidated inside the transaction: on the practitioner's slot grid, not on leave, not past, within the booking horizon, a free seat. Concurrent bookings of one seat: the database's unique seat per slot decides; the loser gets `SLOT_TAKEN` with the next free slots. A patient is never in two overlapping appointments (EXCLUDE) |
| Changes (FR-APT-004, 010) | reschedule is a recorded change with its reason, not a state; cancel needs a reason; no-show only after the start + the clinic's grace minutes (DB: never before the start); confirm once. Deny-by-default DB guard on every transition; the history (`appointment_event`) is written by the database itself and is append-only; nothing is deleted |
| Check-in (FR-APT-006) | on the appointment's own day, once (DB), into today's queue with its number; the patient cannot be queued twice. "In consultation" / "completed" are read from the queue ticket and the encounter — one truth |
| Rules (FR-APT-013, partly) | booking horizon (default 90 days) and no-show grace (default 15 minutes), site-scoped configuration |

Not in this slice: per-service schedules, waiting list (FR-APT-009), reminders (FR-APT-008),
public queue display (FR-APT-011), online self-booking.

## Phase 2 MVP slice — pharmacy & stock

Goods receipt into batches → worklist of finalized prescriptions → review with allergies →
first-expiry-first plan → dispensing (all, part, a substitution, or closing the rest) → charges
on the visit's invoice → label. Plus stock card, alerts, adjustments and stock counts. Migrations
`0009_pharmacy.sql` and `0010_pharmacy_hardening.sql` (fixes from the independent review). Quantities are `numeric(12,3)` and are never computed in floating point on
the server; every quantity change of a batch is a row of the stock ledger that **the database
writes itself** from the document that caused it.

| Area | What is enforced, and where |
|---|---|
| Item master (FR-PHM-001) | the medication catalog is the drug & consumables master: type (drug / consumable), dispense unit, external code, minimum stock per site; prices are the billing price list |
| Goods receipt (FR-PHM-002, 005) | supplier, delivery-note number, date (never in the future), per line item + batch + expiry + quantity + cost; a batch number is one batch per item and site (case-insensitive) with one expiry; an expired batch is not received; posted once, never edited — corrected by an adjustment. A retried request with the same id posts once |
| Stock ledger (FR-PHM-006, BR-024) | `stock_movement` is append-only and written only by triggers on receipt / dispensing / adjustment lines (a direct insert is refused) and must equal the line it names (batch, quantity, kind); a batch's quantity moves only through it and, **at commit**, equals the balance of its last ledger row; **never below zero** (batch row lock + CHECK); no UPDATE/DELETE grants on documents or ledger; the application role may not create temporary objects (closes a trigger-depth bypass) |
| Dispensing (FR-PHM-003…005, 007, UC-04) | only a finalized, not-closed prescription of a visit that was not cancelled; never more than prescribed per line (row lock on the line — two counters cannot both dispense it); never from an **expired batch, judged by the site's calendar** (`app.site_today`); FEFO plan suggested, any usable batch may be chosen; partial dispensing keeps the rest on the worklist; a free-text line is dispensed as a catalog item the pharmacist picks; a **substitution** records the approving prescriber and the reason and re-checks the allergies (a match needs a reason); "close the rest" with a reason; a prescription with nothing left cannot be cancelled. Prescription states Partially Dispensed / Dispensed (BRD §7.1) are derived and shown to clinicians too |
| Charges (FR-BIL-003, UAT-009) | billing setting `billing.prescription_charges = dispensed` (**the default**): the lines dispensed go onto the visit's draft invoice in the same transaction; a visit invoiced later picks them up; if the visit's invoice is already final they go onto the patient's open follow-up bill (a voided follow-up bill's lines are collected again by the next one, or by a new bill for the patient). The DB refuses billing a dispensed line twice, to another patient, or for more than was dispensed — and a prescription line is charged **one way**, as prescribed or as dispensed, never both, whatever the setting was when each invoice line was made. `prescribed` (for a clinic that hands medication out without the pharmacy screens) charges the prescription as signed, except that a prescription cancelled after part was handed out, or whose rest the pharmacy closed, is charged as far as it was dispensed |
| Adjustments & counts (FR-PHM-009) | a reason always (audited); the quantity the person saw is sent and checked — if stock moved since, `STOCK_CHANGED`, count again; a count posts counted − system and records matching counts too |
| Alerts (FR-PHM-008) | usable stock at or below the item's minimum; batches with stock expiring within `pharmacy.near_expiry_days` (default 90, per site); expired stock |

Concurrency: dispensing takes the visit and the prescription (shared) in the prescriber's order, then
prescription lines and batches in id order — as receipts and counts do — so a cancellation,
concurrent dispensings and counts queue up instead of deadlocking; should one still occur, it is
answered `409 CONCURRENT_UPDATE`, never 500. Labels, receipts and adjustments are shown only to
staff of their site.

Not in this slice: over-the-counter sale (FR-PHM-010), purchase orders and supplier master
(FR-PHM-011), transfers between sites, returns from patients, quarantine and destruction
records, cold chain, KFA code mapping (SATUSEHAT), narcotics reports. A substitution is
quantity-for-quantity (same dispense unit).

Gates **G-1** (tenant isolation on every endpoint) and **G-2** (missing context = zero rows)
are enforced by `apps/api/test/tenant-isolation/*` on every CI run, now **together with
cross-role authorization** (every endpoint × anonymous / low-privilege / admin of the other
tenant). They are not negotiable (BRD §13.1).

First sign-in after provisioning: `POST /v1/platform/organizations` returns the first Clinic
Administrator's one-time temporary password → sign in at `/auth/login` with the clinic slug →
forced password change → mandatory MFA enrolment → ready.

## Quick start

Requirements: Node ≥ 22 (ADR-001 pins **26 LTS** for production), pnpm 10, PostgreSQL ≥ 16
locally (**18** in production; `docker-compose.yml` provides one if you have none).

```bash
pnpm install
cp .env.example .env            # set DB passwords/port; BOOTSTRAP_DATABASE_URL = a superuser
pnpm db:bootstrap               # once: creates roles ucms_migrator / ucms_app + databases
pnpm db:migrate                 # applies apps/api/db/migrations, then loads the bundled code sets
pnpm dev:api                    # :3001
pnpm dev:web                    # :3000
```

Or, with only Docker installed, run the whole stack from the production images
(bootstrap → migrate → API → web, same ports as above):

```bash
docker compose --profile app up -d --build
```

First clinic: open `http://localhost:3000/signup`, register, then copy the confirmation link
from the API log (`MAIL_TRANSPORT=log` prints every e-mail). Held sign-ups are reviewed at
`http://localhost:3000/platform/signups` by a **platform staff account**. Create the first
platform admin once with the key, then sign in at `/platform/login` (temporary password →
new password → authenticator):

```bash
curl -s -X POST localhost:3001/v1/platform/staff -H "x-platform-key: $PLATFORM_API_KEY" \
  -H 'content-type: application/json' -d '{"email":"you@example.com","displayName":"You","role":"admin"}'
```

Further staff are added by that admin under **Platform → Staff**; the key can no longer
create anyone once an admin exists.

Run the gates locally:

```bash
pnpm check:tenant-rules         # static (BR-030/031)
pnpm --filter @ucms/api test    # G-1 / G-2 against your PostgreSQL (uses ucms_test)
pnpm --filter @ucms/web test    # G-7 pseudo-locale / no hard-coded strings
```

### Synthetic master data (development and demo only)

`scripts/seed-master-data.mjs` fills one clinic with invented master data so the screens can be
tried without typing everything in: 15 staff accounts (4 doctors incl. a dentist, 3 nurses, a
midwife, pharmacist + assistant, 2 front desk, 2 cashiers, a manager), their practitioner
licences (invented), the doctors' weekly schedules and ICD-10 favourites, 42 services with
self-pay prices, 6 payers with contracts and 2 payer price lists, 69 drugs and consumables with
prices, 15 laboratory and radiology tests with LOINC codes and reference ranges plus 2 partner labs
(the catalog test orders are made from; indicative adult ranges; the laboratory LOINC codes are from the LOINC
list bundled with UCMS, the radiology ones are to be checked by hand; loaded through the same route as the *Load sample tests* button), 200 patients (about 30 % enrolled with a payer), and with `--with-stock` an
opening stock of every drug. Prices are rupiah: the clinic must be in IDR.

It works through the API, signed in as the Clinic Administrator (the pharmacist for the
stock) — the same path as the screens and the master data import — so tenant isolation,
validation, the database guards and the audit trail apply; it never writes SQL. A re-run adds
only what is missing. Names, licences, payers and addresses are invented; phone numbers start
with `+62 000` (not dialable); e-mail addresses must use a reserved domain (`.example` by
default), so invitation e-mails reach nobody. It refuses a server whose Terms of Service are
final (`LEGAL_ALLOW_DRAFT=off`): only development servers accept drafts.

```bash
# a new clinic (server with SIGNUP_EMAIL_VERIFICATION=off and LEGAL_ALLOW_DRAFT=on)
UCMS_SEED_PASSWORD='…' node scripts/seed-master-data.mjs --url http://localhost:3001 --new-clinic "Klinik Demo Sehat" --email admin@klinik-demo.example --with-stock
# an existing clinic, by its sign-in code; --dry-run shows what would be created
UCMS_SEED_PASSWORD='…' node scripts/seed-master-data.mjs --url http://localhost:3001 --clinic <slug> --email <admin e-mail> --dry-run
```

The staff accounts get one password (`UCMS_SEED_STAFF_PASSWORD`, or a random one printed before
the first account is created); keep it: a later `--with-stock` run signs in as the pharmacist
with it. With `MFA=on` pass the administrator's code with `--totp`. `--help` lists
every option (`--patients <n>`, `--seed <n>`, `--email-domain`). Never run it against a server
with real patient data.

## Development server (one VPS)

OD-14, interim: the application runs on a development VPS with PostgreSQL on the same server.
`deploy/vps/` holds the whole stack — Caddy (one address: `/v1/*` → API, the rest → web), API,
web, PostgreSQL 18 on an internal network, nightly backups — and the scripts to run it:
`init.sh` (secrets), `deploy.sh`, `rollback.sh`, `backup-now.sh`, `restore-drill.sh`,
`restore.sh`. Three setups in `.env`: **(1) now, by IP address** over plain HTTP on port 8080
(testing only); **(2) the domain through Traefik** on another server (Traefik terminates
HTTPS; `deploy/vps/traefik/ucms.yml` is its configuration; port 8080 accepts Traefik only; the
Traefik → server hop is plain HTTP, so a private network or WireGuard before real patient data);
(3) a domain straight to the server with Caddy's own HTTPS. See
[deploy/vps/README.md](deploy/vps/README.md).

## Container images & deploy gate (WS-6)

| Image | Dockerfile | Runs | Port |
|---|---|---|---|
| `ghcr.io/<owner>/ucms-api` | `apps/api/Dockerfile` | `node dist/main.js` · migrations: `node dist/db/migrate.js` (same image) | 3001 |
| `ghcr.io/<owner>/ucms-web` | `apps/web/Dockerfile` | Nuxt `.output` server; `NUXT_PUBLIC_API_BASE` read at start | 3000 |

Both: `node:26-bookworm-slim`, user `node`, code owned by root (not writable by the process),
production dependencies only, no `.env`, `HEALTHCHECK` built in. With `NODE_ENV=production`
the API refuses to start without a real `APP_ENCRYPTION_KEY` and `PLATFORM_API_KEY`.

CI on `main` pushes each image with an SBOM and max provenance, signs **the digest** with
Sigstore keyless (identity = `.github/workflows/ci.yml@refs/heads/main` of this repository),
then verifies it with the gate every deploy must run first:

```bash
UCMS_SIGNER_REPO=<owner>/<repo> scripts/verify-image.sh ghcr.io/<owner>/ucms-api@sha256:<digest>
#  VERIFIED … → deploy that digest      REFUSED … (exit ≠ 0) → stop
```

Refused: a tag instead of a digest, an unsigned image, a signature from anyone but this
repository's CI on `main`. Behind a TLS-intercepting proxy, build with
`--secret id=extra_ca,src=<ca.pem>` (never baked into a layer).

## Decisions recorded in code

| OD | Decision | Where |
|---|---|---|
| OD-13 | ADR-001 stack (NestJS/Fastify, PostgreSQL, Drizzle SQL-first) | `apps/api` |
| OD-19 | **NestJS owns the API; Nuxt is UI-only (`ssr: false`)** — one place for `SET LOCAL` | `apps/web/nuxt.config.ts`, `apps/api/src/db/tenant-db.ts` |
| OD-20 | Start on Nuxt 4 + Vuetify 4; Sneat layered in later | `apps/web/README.md` |
| OD-15 | PWA shell present; offline read cache (WS-9) waits for the decision | `apps/web/nuxt.config.ts` `pwa` |
| OD-05 | **Diagnosis code sets bundled**: ICD-10 (WHO) 2019 + ICD-10-CM April 2026 as one shared, read-only catalog; each clinic chooses; its own imports still possible | `apps/api/db/codesets/`, `0014_bundled_code_sets.sql`, `src/db/codesets.ts` |
| OD-14 (interim) | Development VPS on a local cloud, PostgreSQL on the same server; reached by IP now, later the clinic domain through Traefik (26 Oct) | `deploy/vps/` (`.env` setups 1–2, `traefik/ucms.yml`) |
| Data export off | The full data export (FR-PLT-015) is withheld for now (PO, 26 Oct): `DATA_EXPORT=off` by default | `config/env.ts`, `export/data-export.ts` |
| Sign-up without e-mail (dev) | `SIGNUP_EMAIL_VERIFICATION=off` provisions a sign-up at once and signs the owner in. Abuse checks still run; a waiting request resumes only with its own password (wrong ones counted and audited, 5 lock it); one clinic per address per 24 h; a rejected address is held again; per-address rate limit; the API warns at start. Default `on`; the VPS kit sets `off` for the development server (PO, 26 Oct) | `signup/signup.service.ts`, `deploy/vps/.env.example` |
| MFA off (dev) | `MFA=off` (PO, 4 Nov): nobody is asked for an authenticator code or made to enrol — clinic users and platform staff; the UI hides MFA and the setup wizard no longer requires it. Stored secrets and role settings stay, so `MFA=on` restores everything. Default in the app is `on`; the VPS kit sets `off`. A warning is logged at start while it is off | `config/env.ts`, `auth/auth.service.ts`, `platform/platform-auth.service.ts`, `tenant/tenant-scope.guard.ts` |
| Single-clinic server (`TENANCY`) | PO decision 14 Nov, the conservative reading of "the application is multi-tenant, make setup for one clinic": a switch, not a rewrite. `TENANCY=multi` (app default) is what it was. `TENANCY=single` (the VPS kit sets it): the first person to open the app sets the ONE clinic up through the sign-up form ("Set up your clinic"; **no key**, PO's choice, so restrict the address until it is done), nothing is held for review (no reviewer exists), the provisioning transaction takes an advisory lock and refuses a second clinic (409 `SETUP_COMPLETE`, tested with two simultaneous set-ups), sign-up/resend answer the same afterwards, sign-in needs no Clinic ID (`organizationSlug` optional: the only clinic is used; if several exist the Clinic ID still decides, and the web keeps asking for it: `clinicIdRequired` in the config), the per-account rate limit counts the e-mail alone, and the platform console answers 404 `FEATURE_OFF` through an `onRequest` hook that checks both the raw URL and the matched route (the router decodes `%70latform`). The web leads signed-out visitors to the set-up form while no clinic exists and closes `/signup` and `/platform` afterwards (`utils/tenancy.ts`). The database, `organization_id` and row-level security are unchanged in both modes (G-1/G-2 still apply). `GET /v1/signup/config` reports `tenancy` and `needsSetup`. Tests: `apps/api/test/single-tenant/` (the first-run spec migrates its own empty database `ucms_single_test` through `BOOTSTRAP_DATABASE_URL`). |
| UI style ("Bento") | PO decision 14 Nov (option E of the second set of redesign mockups; replaces the light-blue "Sky" look of 8 Nov): cool-grey page `#F1F3F8`, flat white tiles with 28–32 px corners and a hairline edge, deep-navy brand `#0F1F3D` (the dark theme uses the sunflower `#FFD34E` as its brand colour, navy would vanish there), one sunflower highlight (`highlight` token: the current day's tile, the avatar, the logo mark), mint / coral / periwinkle tints for tiles, pill buttons, 20 px soft fields, Manrope bundled (`@fontsource-variable/manrope`; it covers Latin, Cyrillic, Greek and Vietnamese, so Inter and DM Sans are gone). Shell: a sticky white pill bar on screens of 1280 px and wider holds the brand, the everyday sections as pills (the current one navy), a "Clinic" menu and a "Settings" menu (everything else, permission-filtered exactly as the old sidebar), patient search (popover, Enter opens the register), notifications, the light/dark switch and the account menu (account, language, sign out); it wraps to a second row instead of clipping when a longer language needs the room. Below 1280 px the same grouped list sits in a drawer. The patient band is a navy identity tile (avatar, name, facts as pills, the screen's actions) beside an allergy tile (red and listing every active allergy with its severity; the other three states — none known, none active, never asked — are separate tiles, always in words and an icon), pill tabs underneath. The 12 clinical tokens have separate dark values; `test/theme-contrast.spec.ts` asserts WCAG AA for the brand and status colours, the highlight ink, white on the patient band, the clinical tokens and the tinted tiles. Recreated from scratch: no code or assets of a third-party template. |
| Home dashboard ("Bento") | PO request 7 Nov (analytics-style Home), restyled 14 Nov as tiles of different sizes: a greeting row (the greeting follows the clinic's clock; "Open queue" and "New patient" shortcuts, the latter opens the register's registration dialog through `/patients?new=1`), a big navy tile with the headline figure — today's visits with the 14-day bars and the change badge for the roles that see the clinic's figures, else the first figure of the role (visits for a clinician, waiting, to dispense, to bill) — beside up to three tinted tiles with what waits for the caller (yellow, mint, white; the headline figure is never repeated; collected today appears as money), and a coral "Needs attention" tile that lists only what is above zero (unsigned charts, expired / near-expiry / low-stock items, no-shows, unpaid balances) each with a link to its worklist, or says that nothing needs attention. Finance roles also get the clinic-activity card (today's figures + a 14-day Money / Visits chart), the owed balances split between patients and payers and four month cards; every role's sections (front desk, clinical, pharmacy, cashier) are figure cards that still open their worklists. Only real data from `/v1/dashboard`: counts, never names; no radar, no 3M/6M/1Y range, no target line (the API has 14 days and no targets). A change badge shows only where the trend supports it: the last 7 completed days against the 7 before (two whole weeks, so a clinic closed on Sundays is not shown as "down" every Saturday), today left out because it is still running, nothing from a zero or negative baseline. For that the API trend is 15 days (`TREND_DAYS`); the web draws the last 14. Tints: blue / cyan / green / violet for ordinary figures, amber and red only for warnings | `pages/index.vue`, `components/home/`, `utils/home-metrics.ts`, `theme/ucms-theme.ts` (`tone-*`) |
| Admin password reset | PO request 15 Nov: an administrator can reset another user's password (until then only the user could, through "Forgot your password?"). `POST /v1/users/:id/password/reset` (`users.manage`) returns a new temporary password **once, in the response and nowhere else**; the user must choose their own at the next sign-in (the existing `mustChangePassword` flow), every session of the user ends, a lock is lifted, an open reset link is invalidated, the user is e-mailed that it happened (template `password_reset_by_admin`, never the password) and `auth.password.reset_by_admin` is audited (never the password). Refused: your own account (`SELF_MODIFICATION`), a disabled account (`USER_DISABLED`), another clinic's user (invisible through RLS: 404) and — anti-escalation, like granting a role — a user who holds administrative permissions (`PRIVILEGED_PERMISSIONS`) the actor does not hold **for at least the same scope** (whole clinic or one site; `ESCALATION_BLOCKED`, audited), so a delegated user manager cannot take over an administrator, nor a branch manager a head-office one. Also ended with the reset: the user's emergency-access window, the per-account sign-in counter (an unlock clears it too) and any pending two-factor challenge; the user row is locked so a reset, a sign-in and the user's own password change never interleave. Known and left to the PO: whoever knows the temporary password can sign in as that user — administrators hold no clinical permissions by design (see status log §0v) Web: Settings → Users → ⋮ → Reset password (confirmation, then the temporary-password dialog; its copy button falls back to a hidden text area on a plain-HTTP server, where `navigator.clipboard` does not exist) | `apps/api/src/authz/users.service.ts` (`resetPassword`), `apps/api/test/auth/admin-password-reset.spec.ts`, `apps/web/pages/settings/users.vue` |
| Clinic Administrator = every permission | PO decision 15 Nov 2026 ("administrator can do everything, every function of every role"). Until then the administrator configured the clinic and deliberately held no clinical, pharmacy or cashier permissions (BRD §3.1: no clinical content). Now the role template `clinic_admin` is `[...PERMISSIONS]`, the whole catalog (`apps/api/src/authz/permissions.ts`), so a permission added to the catalog later reaches new clinics by itself; **clinics that exist** get the missing permissions from migration `0015_clinic_admin_all_permissions.sql` (additive, idempotent, cross-tenant backfill with the same FORCE-RLS dance as 0004; a permission added to the catalog later needs a migration of its own). Kept as before: MFA mandatory, 20 min idle / 10 h session, the role may still be edited (it must keep `users.manage` and `roles.manage`). The administrator's reads of clinical content are audited like anyone's (category `read`); the audit viewer no longer redacts clinical values for it (it holds `clinical.read`), and a page of the viewer (or an export) that hands them out is itself recorded as `audit.clinical_viewed` (row count and filter, never the content). Signing needs no registry entry by default (licence enforcement `off`); with `warn` the record is signed and a warning comes back; only with `block` must the administrator be registered under Practitioners with a valid licence. Without MFA (`MFA=off`, the development server) a password alone now reaches every clinical and financial function of the clinic. The anti-escalation rule for granting roles still compares only the administrative permissions (`PRIVILEGED_PERMISSIONS`); it now bites only for roles a clinic builds itself | `apps/api/src/authz/permissions.ts`, `apps/api/db/migrations/0015_clinic_admin_all_permissions.sql`, `apps/api/test/authz/admin-all-permissions.spec.ts` |
| Prescription after sign-off | PO request 16 Nov 2026 (a medicine forgotten at a signed visit used to mean a whole new visit). `POST /v1/encounters/:id/supplementary-prescriptions` writes a draft prescription on a **finalized or amended** visit (not open, closed or cancelled) with a **reason of 10–500 characters** (`prescription.supplementary`, `supplementary_reason`, fixed at birth); lines, allergy review, licence check, cancel and the prescriber-only rule are the ordinary prescription routes. **Signing writes an addendum on the visit** that names it (`encounter_addendum.prescription_id`, one per prescription) in the same transaction, and **the database refuses the signature without it** (and an addendum naming anything but a draft supplementary prescription of the same visit). The visit's signed versions, row version and summary never change; the encounter view lists the prescription live and the addendum appears in the signed record. Needs `prescriptions.create` (route) **and** `clinical.amend` (service); a closed visit takes none. No time limit after signing (the reason, the addendum and the audit trail are the control). Pharmacy worklist and `pendingDispense` pick it up like any signed prescription; with medications charged *as dispensed* (default) the line goes on the visit's draft invoice, or on a follow-up bill when that invoice is final; with *as prescribed* an already final invoice is **not** re-opened (void and re-issue it). The Consultations menu has an **Open / Signed (last 7 days)** switch (`GET /v1/encounters?status=signed`) so a doctor finds a signed visit again. | `db/migrations/0016_supplementary_prescription.sql`, `clinical/prescriptions/prescriptions.ts`, `clinical/encounters/encounters.service.ts`, `PrescriptionPanel.vue`, `pages/encounters/` |
| Visit register (menu *Visits*) | PO request 16 Nov 2026: a menu to see the visits of all patients, search them, by patient or by period, and see a visit's detail including its status. `GET /v1/visits` (paged, newest first): one search box (patient name, MRN, identifier, phone, date of birth — the same match as the patient search — plus practitioner, chief complaint, diagnosis; `%` and `_` in the clinical parts are literal), `period` = `today`/`7d`/`30d`/`month`/`all` or `from`/`to` dates (**the visit's own site's calendar day** — `app.site_timezone` — never the server's; presets count "today" by the default site's clock; dates written out win), `status` (comma list of the six encounter statuses), `patientId` (also names the patient in the answer), `siteId`, `page`/`pageSize` (≤ 100); an impossible or pre-1900 date and a NUL in the text are refused with 400; the answer carries `total` and the number of distinct patients. `GET /v1/visits/:id` is where the visit stands: status, timeline (queue check-in and call, start, signed versions, corrections, addenda — the ones that announce a supplementary prescription are marked —, closing, cancelling with its reason), diagnoses, prescriptions with their dispensing state, and the invoice with what is paid and owed (**only for users who also hold `billing.invoice.read`**). **Not in either answer** (the consultation screen has them, one button away): the note (SOAP), vital signs, allergies, the text of addenda, prescription lines. The chief complaint and the diagnoses are. Both routes need `clinical.read` (doctor, nurse, administrator; **not** registration, cashier, pharmacy, manager) and are limited to the sites the user works at. Reads are logged (`visit.list_viewed` with counts and which filters were used, never the search text — one patient's list is logged against that patient; `visit.viewed`). Filters live in the page address (back button, shared link); the patient page links to `/visits?patientId=…`. No migration: the query uses the existing `encounter(organization_id, site_id, started_at)` index (an explicit list of the user's sites, plus a coarse `started_at` range beside the exact per-site day test). `%` and `_` typed in the box are literal in the patient part too (the patient search shares it; a date-shaped text that is not a real day is text, not a failing cast). | `clinical/visits/visits.ts`, `clinical/patients/patients.service.ts` (`patientMatch`), `pages/visits/index.vue`, `components/clinical/VisitDetail.vue` |
| Test orders & results (menu *Test orders*, *Tests & labs*) | PO request 16 Nov 2026, functions `FR-ORD-001…008`: order laboratory and radiology tests from a visit, a catalog of tests with LOINC codes, an in-house or partner-lab destination, order status, structured results with unit and reference range, an abnormal flag, an outside PDF report linked to the order, and the doctor marking a result as read. **Ordering:** `POST /v1/encounters/:id/orders` takes up to 20 tests and makes **one order per test** (`ORD-000001`, numbered per clinic), all to the clinic itself (`destination: internal`) or to one active partner lab; only for a visit that is in progress or signed (the database holds it too) and only by a user who may write the record (`clinical.write`). The order keeps a **snapshot** of the test's code, name, category and LOINC code, so a later catalog change does not rewrite it. A visit with an open order cannot be cancelled (`ENCOUNTER_HAS_ORDERS`), and one with a result is signed, never cancelled (`ENCOUNTER_HAS_RESULTS`). **Steps:** `ordered → in_progress → resulted`, or `cancelled` from either open state with a reason of at least 3 characters; a resulted or cancelled order is frozen. Who and when are kept for every step. **Results:** `POST /v1/orders/:id/results` writes the lines and marks the order resulted in one transaction; a line is a measure of the test (unit and reference range are copied from the catalog at that moment) or a named free finding (a radiology impression). **The flag is computed by the server, never taken from the client:** a number against its range is `low`/`high`/`normal` (the limits themselves are normal; a one-sided range works); text, or a number with no range, is `abnormal`/`normal` only as the reporter says, else no flag. The database refuses a number outside its range flagged normal. Result lines and reports are append-only (no UPDATE or DELETE grant, `app.append_only` trigger): a wrong result has **no correction flow yet** (see below). **Outside report:** the PDF is the request body (`application/octet-stream`, as for the master-data import) with `fileName` and `markResulted` in the query; at most 5 MB (database CHECK too), must start with `%PDF-`, at most 10 per order, the same file (SHA-256) once per order, and none after the result was marked as read (the doctor read it as it was); stored in the database (`bytea`), so it is covered by RLS and the backups; the file name is stripped of paths and quotes. A download is always an attachment (`content-disposition: attachment`, `x-content-type-options: nosniff`, a `sandbox` CSP, `no-store`). **Marked as read:** `POST /v1/orders/:id/acknowledge`, once, with who and when; only a resulted order. The worklist `GET /v1/orders` (search by patient, test or order number, status, category, patient, visit, `unread`) lists results waiting to be read first and carries the count of unread results. **Catalog:** `diagnostic-tests` (code unique per clinic, name, category laboratory/radiology, optional LOINC code in the form `2345-7`, up to seven digits before the hyphen, measures with unit and numeric or text reference range) and `partner-labs`; created and changed with `config.manage`, read with `clinical.read`; entries are switched off, never deleted. **LOINC codes can be typed by the clinic, and are searched in the LOINC Universal Lab Orders list bundled with UCMS (next row); the whole LOINC table and the radiology codes are not bundled.** **No new permission:** ordering, entering results, attaching, cancelling and marking as read all use `clinical.write`; reading uses `clinical.read`. Reasoning: a new permission needs a migration for every existing clinic (rule 12); the split is the open decision about who may order and who may read results. Only the sites the user works at are visible (another site's order: 404). **Audit:** every change is recorded; opening an order, a visit's orders, the worklist (filters and counts, never the search text) and downloading a report are logged as reads; audit rows never hold result values, texts or file content, only the file name, size and SHA-256, and a reader without `clinical.read` (the manager) sees `order.*` rows redacted like the other clinical ones. The full export includes the six tables (the PDF as hex text, read one row at a time). Migration `0017`; no environment flag. | `0017_orders_and_results.sql`, `clinical/orders/orders.ts`, `clinical/orders/diagnostic-catalog.ts`, `db/schema-diagnostics.ts`, `pages/orders/index.vue`, `pages/settings/diagnostics.vue`, `components/clinical/OrdersPanel.vue`, `components/clinical/OrderDetail.vue` |
| LOINC lab orders (bundled code set) | PO request 17 Nov 2026: the PO downloaded the official file from loinc.org under its licence and supplied it. The **LOINC Universal Lab Orders Value Set** (1,519 commonly ordered laboratory tests and panels with LOINC's long common names; it has no units and no radiology) is bundled as a third kind of shared, read-only code set (`loinc_lab_orders@2026-11`, kind `lab_order`, migration `0018`, `apps/api/db/codesets/loinc-lab-orders-2026-11.tsv.gz`, built from LOINC's CSV by `scripts/build-loinc-lab-orders.mjs`: names untouched, sorted, deterministic). Same loader as ICD-10: idempotent, a released file is never rewritten, a new download is a new version entry. **It is not a coding set:** `clinical.bundled_code_sets` accepts only the ICD-10 keys and the code-sets page lists only diagnosis and procedure sets. `GET /v1/loinc/lab-orders?q=` (≤ 50 rows; `config.manage` or `clinical.read`; without `q` only the set and its licence notice): the exact code first, then codes starting with the text, then names starting with it, then shorter names; every word must match; `%`, `_` and `\` are literal; a NUL or one character is a 400; not logged (shared reference data, no clinic row). *Tests & labs* uses it in a LOINC field beside each test and measure: suggestions while typing, any code can still be typed, the field shows the official name of a typed code or says it is not in the bundled list, and picking a suggestion names the test or measure when its name is empty; **radiology codes are not checked** (LOINC's radiology codes are another file, not bundled). **The LOINC copyright and licence notice** is the manifest's `licence` text: shown on the *Tests & labs* page, returned with every search, and kept in `NOTICE.md`; its wording is from memory of the license page and has to be checked against http://loinc.org/license before a public release. The version label `2026-11` is the month of the download (the file does not carry LOINC's release number). The seed catalog's laboratory LOINC codes are all codes of this set (`test/clinical/loinc.spec.ts` checks it). | `0018_lab_order_code_set.sql`, `db/codesets/`, `scripts/build-loinc-lab-orders.mjs`, `clinical/orders/loinc.ts`, `components/clinical/LoincField.vue`, `NOTICE.md` |
| Sample test catalog (button *Load sample tests*) | PO request 17 Nov 2026, after a clinic opened *Order tests* with an empty catalog. `POST /v1/diagnostic-tests/samples` (`config.manage`) adds the sample catalog of `clinical/orders/sample-catalog.ts` — 15 laboratory and radiology tests with measures, units, single indicative adult ranges and LOINC codes, and, when asked (`{ "labs": true }`), 2 partner labs with invented names — **where it is missing**: tests are compared by code **or by name**, case ignored, switched-off ones included, so a test the clinic edited or switched off is left exactly as it is and is not brought back, and one the clinic wrote itself under another code is not doubled. One transaction; two clicks at the same moment add each test once (`ON CONFLICT DO NOTHING` on the unique index). `?dryRun=true` only counts (nothing is written, not even audit). The answer is `{ dryRun, tests: { created, existing }, labs: { created, existing } }`. Every added row is audited like a hand-made one (`diagnostic_test.created` / `partner_lab.created`, `metadata.sample = true`) plus one `diagnostic_catalog.samples_loaded` when a click added something, so what it added can be found (no bulk switch-off). *Tests & labs* shows the button (also in the empty state); the dialog asks the server for the dry-run plan first ("15 tests will be added (0 are there already)"), has the partner-labs checkbox (**off**: the lab names are invented, so they are opt-in) and a warning that these are examples, not a clinical reference: single adult ranges in conventional units, to be checked for the patients and the laboratory's units before anyone orders them, and that a result keeps the flag it was recorded with. The dialog cannot be dismissed while it is loading. The *Order tests* dialog of an empty catalog links an administrator to the page. **The demo seed script no longer keeps its own copy of the data:** its step *Tests and partner labs* calls the same route (a dry run under `--dry-run`; a server without the route is skipped), so there is one list (the order picker shows each test's code, so two tests of one name can be told apart); `test/clinical/loinc.spec.ts` checks that every laboratory LOINC code of the list is a code of the bundled LOINC set. No migration. | `clinical/orders/sample-catalog.ts`, `clinical/orders/diagnostic-catalog.ts` (`loadSamples`), `pages/settings/diagnostics.vue`, `scripts/seed-master-data.mjs` |
| OD-21 | **02 Patient Shell + allergy acknowledgement gate** (from direction 03) | `apps/web/components/clinical/PatientHeader.vue`, `AllergyGate.vue` |
| Licences | UCMS runs without a licence key or entitlement gate; practitioner licence optional (enforcement `off` by default); WHO licence for ICD-10 before commercial release | `config-catalog.ts`, `db/codesets/manifest.json` |

Still open and needed before 20 Nov: OD-14 final (cloud provider/region; the development VPS
is interim), OD-15, OD-16 (cost ceiling per tenant), OD-17, OD-18.
