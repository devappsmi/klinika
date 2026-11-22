# Prompt Replit — membangun ulang UCMS

| | |
|---|---|
| **Untuk** | Firman — membangun UCMS di Replit (Replit Agent) |
| **Dasar** | Kode di `main` per 22 Nov 2026 (migrasi 0001…0018), `docs/Proses-Bisnis-UCMS.md`, `README.md` ("Decisions recorded in code"), `docs/Arah-Design-UI-UCMS.md` |
| **Bahasa prompt** | Inggris (Replit Agent paling konsisten dalam bahasa Inggris; kode dan teks UI UCMS juga Inggris) |

## Cara pakai

**Dua jalur — pilih sesuai tujuan:**

1. **Hanya ingin menjalankan UCMS yang sudah ada di Replit** → jangan dibangun ulang. Di Replit pilih
   *Import from GitHub* → `devappsmi/klinika`, lalu pakai **Prompt I** di bagian akhir. Semua fitur dan
   ±1.640 tes yang sudah ada tetap utuh.
2. **Ingin membangun ulang dari nol di Replit** → pakai Prompt 0 lalu Prompt 1–10 **satu per satu, berurutan**.

**Aturan main untuk jalur 2:**

- **Prompt 0** disimpan sebagai `replit.md` di root proyek (Replit Agent membacanya di setiap percakapan) **dan**
  ditempel sebagai pesan pertama. Prompt 0 berisi aturan yang tidak boleh dilanggar; fase berikutnya merujuk ke sana.
- **Satu fase = satu prompt.** Jangan tempel semua sekaligus: Agent akan memotong fitur. Setelah tiap fase, cek
  daftar *Done when* di prompt itu, uji di preview, lalu baru lanjut. Bila ada yang kurang, pakai **Prompt Q**.
- Basis data: PostgreSQL bawaan Replit. Rahasia (`SESSION_SECRET`, SMTP, dll.) lewat **Secrets** Replit, bukan di kode.
- **Hanya data sintetis.** Replit bukan server untuk data pasien sungguhan.
- **Kode set ICD-10 dan LOINC jangan diunduh dari internet oleh Agent.** Unggah sendiri file yang sudah ada di repo
  (`apps/api/db/codesets/*.tsv.gz` + `manifest.json`) ke folder proyek Replit. Lisensi tetap berlaku (WHO untuk ICD-10,
  pemberitahuan LOINC — lihat `NOTICE.md`).
- Hasil Replit **tidak otomatis setara** dengan kode di repo ini: isolasi tenant, trigger database, dan tes harus
  diminta dan dicek ulang. Jangan menganggapnya siap produksi sebelum review keamanan dan tes isolasi lolos.

---

## Prompt 0 — Konteks utama (simpan juga sebagai `replit.md`)

```text
You are building UCMS (Universal Clinic Management System): a free, cloud, multi-tenant, country-agnostic
management system for OUTPATIENT clinics. One PostgreSQL database serves many clinics. The worst possible
failure is one clinic reading another clinic's records. Build it in phases; I will send one phase per message.
Do not build ahead of the phase I ask for, and do not skip any rule below. When a rule conflicts with
"making it work quickly", the rule wins — tell me instead of cutting it.

## Stack (fixed decisions — do not substitute)
- Monorepo with pnpm workspaces: apps/api and apps/web. TypeScript everywhere, Node 22+.
- apps/api: NestJS 11 on Fastify. PostgreSQL 16+. Drizzle ORM used as a query builder only; schema changes
  are plain, numbered, forward-only SQL migration files (db/migrations/0001_*.sql …) applied by our own
  migrate script that stores a checksum per file and refuses an edited, already-applied file.
  Tests: vitest integration tests against a real test database.
- apps/web: Nuxt 4 + Vuetify 4 as an SPA (ssr: false). The API owns all data access; Nuxt is UI only.
  i18n with @nuxtjs/i18n: English catalog (en.json) plus a generated pseudo-locale for overflow testing.
- One "Run" for the whole thing: API on port 3001, web on port 3000 proxied under /v1.

## Non-negotiable rules
1. TENANT ISOLATION BY ROW LEVEL SECURITY.
   - Every clinic-data table has organization_id (and site_id when the data belongs to a site), an index on it,
     RLS ENABLED and FORCED, and one policy: organization_id = current_setting('app.tenant_id', true)::uuid.
     Provide a SQL helper app.enable_tenant_rls('<table>') that does all three, and call it for every table.
   - The app connects as a NON-superuser role without BYPASSRLS (ucms_app). Migrations run as a separate
     owner role (ucms_migrator). Create both roles in a bootstrap script. Never use the owner role at runtime.
   - All data access goes through ONE class, TenantDb, with withTenant(orgId, fn) / withPlatform(fn) /
     withReferenceData(fn). It opens a transaction and runs SET LOCAL app.tenant_id. Never a session-level SET,
     never a raw pool query outside TenantDb. Add a script check-tenant-rules that fails CI on violations.
   - Without tenant context every query on clinic data returns ZERO rows. Write a test that proves it, and a
     two-clinic test harness: clinic A must never see, change or guess clinic B's rows (404, not 403).
   - Foreign keys between tenant tables are composite (organization_id, id).
2. THE DATABASE ENFORCES BUSINESS RULES TOO. Signed clinical records, invoices, payments, stock ledger,
   appointments history, consents, audit are guarded by triggers/constraints: append-only, allowed state
   transitions only, corrections are new versions/rows. The app role gets NO DELETE on clinical/financial tables.
3. AUDIT. Every change writes an audit_event row (who, when, entity, action, before/after) in the SAME
   transaction. Reads of clinical data are recorded too (category "read"; counts and filters, never search text,
   never result values). Audit is append-only, partitioned by month.
4. PERMISSIONS. Permission codes "<resource>.<action>" in ONE catalog (permissions.ts). Every API route is
   decorated with exactly one of: @RequirePermission(code), @AuthenticatedOnly(), @PlatformScope(), @Public().
   A route registry test fails the build if any route is undeclared. Anti-escalation: nobody may grant an
   administrative permission they do not hold.
5. MONEY is integer minor units (BigInt / bigint), never floats. Currency minor digits come from the clinic's
   localization. Tax in basis points, rounded once per line.
6. TIME. Clinic and site have a time zone. "Today", day boundaries, reports and no-show checks are computed in
   SQL in the site's zone — never the server's zone. Tests must pass with TZ=UTC and a Postgres session in
   another zone (e.g. America/Los_Angeles).
7. NO HARD-CODED UI STRINGS. All texts in i18n/locales/en.json. API errors are { code, message }; the web maps
   code → i18n text.
8. FEATURE SWITCHES are env flags validated with zod (z.enum(['on','off'])) and documented in .env.example:
   TENANCY=multi|single, MFA=on|off, SIGNUP_EMAIL_VERIFICATION=on|off, LEGAL_ALLOW_DRAFT=on|off, DATA_EXPORT=on|off.
9. SECURITY. argon2id passwords, account lockout, cookie sessions (httpOnly, SameSite=Lax) with idle/max limits
   per role, CSRF header on mutating requests, helmet headers, rate limiting on auth and sign-up, input size
   limits before validation, zod validation on every body/query.
10. UI. Vuetify VBtn :loading does NOT disable the button: every submit handler starts with
    `if (busy.value) return`. Must work at 1024 px wide without horizontal overflow, also in the pseudo-locale.
11. Only synthetic data. Seed scripts create fictional clinics, patients and payers.

## Users and roles (each new clinic gets these 7 role templates; the admin may edit copies or add roles)
- Clinic Administrator — holds EVERY permission in the catalog (product decision). MFA required when MFA=on,
  20 min idle / 10 h session.
- Doctor / Practitioner — consultation, diagnosis, procedures, prescriptions, sign-off, corrections/addenda,
  own schedule, own activity report, break-glass.
- Nurse / Medical Assistant — triage, vital signs, authorized record sections, break-glass.
- Registration / Receptionist — patients, appointments, queue.
- Pharmacy — medication catalog, goods receipt, stock, dispensing, stock report.
- Cashier — invoices, payments, refunds (with authorization), cash closing, cashier report.
- Clinic Manager / Owner — dashboard, aggregate reports, audit, break-glass review. No identifiable clinical content.
Roles can be limited to sites. Session limits are per role.

Permission catalog: organization.read|manage, sites.read|manage, entitlements.read, config.read|manage,
users.read|manage, roles.read|manage, sessions.revoke, audit.read, breakglass.use|review, legal.read|accept,
patients.read|write|read_limited, appointments.read|manage|own_schedule, queue.manage, vitals.write,
clinical.read|write|write_authorized_sections|finalize|amend, prescriptions.create|read,
pharmacy.read|dispense|stock|catalog, billing.invoice.create|invoice.read|payment.record|closing|void_refund.authorize,
reports.aggregate|own_activity|pharmacy|cashier|full, data.export.

## UI direction ("Patient Shell", "Bento" style)
- Cool-grey page #F1F3F8, flat white tiles with 28–32 px corners and a hairline edge, deep-navy brand #0F1F3D,
  one sunflower highlight #FFD34E (logo mark, avatar, today's tile), mint / coral / periwinkle tints, pill buttons,
  soft 20 px fields, font Manrope. Dark theme: sunflower becomes the brand colour. Status colours meet WCAG AA.
- Shell: ≥1280 px a sticky white pill bar (brand, everyday sections as pills, "Clinic" menu, "Settings" menu,
  patient search, notifications, light/dark switch, account menu). <1280 px the same grouped list in a drawer.
  Menus are filtered by permission.
- Patient band on every patient screen: navy identity tile (avatar, name, MRN, age/sex as pills, actions) beside an
  ALLERGY TILE that is always visible: red and listing every active allergy with severity, or a distinct tile for
  "no known allergies", "none active", "never asked" — always in words plus an icon, never colour only.
- ALLERGY ACKNOWLEDGEMENT GATE: the consultation screen is locked until the doctor acknowledges the allergies
  (or records the patient's answer when never asked). Who and when are stored on the visit.
- Print views (A4 / A5 / 80 mm) use the clinic letterhead.
```

---

## Prompt 1 — Fondasi: tenant, akun, peran, audit, sign-up, setup wizard

```text
Phase 1 — foundation. Follow replit.md exactly.

Build:
1. Bootstrap + migrations: roles ucms_migrator / ucms_app, databases ucms and ucms_test, migrate script with
   checksums, app.enable_tenant_rls helper. Tables: organization (clinic, with a short sign-in code "Clinic ID"),
   site (name, address, time zone, active flag — deactivated, never deleted), app_user, role, role_permission,
   user_role (optionally limited to a site), session, audit_event (monthly partitions), mail_outbox,
   legal_document (ToS/DPA versions with hash), legal_acceptance, config_setting (see below).
2. TenantDb as described, the check-tenant-rules script, the route registry test, the two-clinic isolation tests.
3. Auth: sign in with Clinic ID + e-mail + password (Clinic ID not asked when TENANCY=single), lockout after
   repeated failures, forgot/reset password by e-mail link, forced password change for temporary passwords,
   TOTP MFA with recovery codes (skipped entirely when MFA=off, but stored secrets are kept), per-role idle and
   max session limits, list of my active sessions and revoke.
4. Users & roles: create user with temporary password, assign roles per site, edit role permissions, revoke a
   user's sessions, deactivate user. Admin "Reset password" for another user: shows a new temporary password ONCE,
   ends all the user's sessions, unlocks, forces a change at next sign-in, e-mails a notice (never the password),
   audited; refused for own account, a disabled account, and a user holding admin permissions the actor lacks.
5. Public sign-up (/signup): e-mail, password, clinic name, country, time zone, accept ToS + DPA.
   Abuse checks: per-IP and per-/24 limits, similar e-mail, same network/device signals, disposable-domain list →
   "held for review". One clinic per e-mail per 24 h. With SIGNUP_EMAIL_VERIFICATION=on a confirmation link is
   e-mailed; unconfirmed sign-ups are purged after expiry.
   Provisioning is ONE atomic transaction: organization, main site, the 7 role templates, default configuration,
   first admin user, welcome notification. Then the admin is signed in automatically.
   TENANCY=single: the first visitor sees "Set up your clinic" (same form, no review), an advisory lock prevents
   a second clinic (409 SETUP_COMPLETE), afterwards sign-up is closed and the platform console answers 404.
6. Setup wizard (/setup), 4 steps: Account (MFA when on, accept ToS/DPA) → Profile (name, address, city,
   phone/e-mail) → Localization (language, currency, time zone) → Regulatory (required fields, correction window,
   practitioner licence enforcement off/warn/block).
7. Legal: versioned ToS/DPA; acceptance stored with hash, time, user. When a new version is published,
   ADMINISTRATIVE work pauses until it is re-accepted; CLINICAL work is never blocked.
8. Effective-dated configuration: config_setting(key, value jsonb, valid_from, valid_to) with an EXCLUDE
   constraint against overlap; read "as of" a time; a future change can be scheduled and cancelled; history kept
   and audited.
9. Audit viewer (Settings → Audit): filters (time range always bounded, user, entity, action, category),
   keyset paging, before/after diff, CSV export (the export itself is audited). Clinical values are redacted for
   readers without clinical.read.
10. Break-glass: doctor/nurse opens emergency access with a written reason (≥10 chars), max 4 hours, ends by
    itself; all clinic admins are notified; every read during it is flagged in audit; manager/admin review list.
11. Web: login, forgot/reset password, change password, MFA setup, sign-up (+ "sent" + verify pages), setup
    wizard, account page (my sessions, language), the app shell from replit.md, Settings → Users, Roles, Audit.
12. Mail: outbox table + dispatcher; transport "log" (dev) or SMTP from Secrets.

Done when: two clinics signed up in tests cannot see each other's users/audit (404); a query without tenant
context returns 0 rows; every route is in the registry; provisioning rolls back completely if any step fails;
sign-in, lockout, reset, MFA on/off, TENANCY=single first-run all have integration tests; the web shell shows
only menus the user's permissions allow.
```

---

## Prompt 2 — Pengaturan & data master klinik

```text
Phase 2 — clinic settings and master data (Settings menu, Clinic Administrator / config.manage).

Build these screens with API, migrations (RLS on every table) and tests:
- Organization: legal name, address, contacts, facility number; extra sites with their own time zone;
  deactivate a site (never delete).
- Localization: language, currency and its minor digits, time zone, date format, units. The currency LOCKS once
  any price or invoice exists.
- Regulatory: required patient fields, patient identifier types (name, format regex, unique yes/no, required
  yes/no), required clinical-record fields, correction window in hours (default 0 = addendum only), practitioner
  licence enforcement off (default) / warn / block, retention period.
- Practitioners: profession, licence number, issuer, valid until.
- Schedules (used in phase 3): weekly or one-off sessions per practitioner, slot length, capacity per slot;
  leave/absence blocks.
- Services & prices: code, name, category (consultation, procedure, lab, radiology, consumable, administration,
  other), tax, "charge every visit" flag, procedure codes that auto-charge. Prices are EFFECTIVE-DATED: a price
  starts at a date, never back-dated, never edited — a change is a new price row (DB constraint).
- Billing settings: payment methods (cash, card, transfer, QR; reference required yes/no), tax rates, invoice and
  receipt number prefixes, medication charging "as dispensed" (default) or "as prescribed".
- Payers: type (insurance, TPA, company, other), unique code, own PRICE LIST, contracts with validity period and
  covered charge categories (contracts of one payer must not overlap — EXCLUDE constraint); deactivate, never delete.
- Medications & consumables: name, generic, form, strength, dispense unit, route, kind (medicine / consumable),
  minimum stock per site, price per unit.
- Code sets: a shared, read-only reference catalog (not tenant data, readable via withReferenceData) loaded from
  the gzip TSV files I uploaded in /codesets with manifest.json: ICD-10 WHO 2019 (on by default for each clinic)
  and ICD-10-CM 2026 (clinic can switch on). Loader is idempotent; a released version is never rewritten. A clinic
  may also import its own codes. DO NOT download code sets from the internet.
- Consent forms: treatment, health-data use, contact permission. A change creates a new version.
- Documents: letterhead (logo upload, name, address), prescription layout, receipt (A5/A4/80 mm), invoice,
  visit summary; live preview.
- Import data: downloadable .xlsx/CSV templates for patients, practitioner licences, services, prices,
  medications, payers. First VALIDATE (per-row errors/warnings report), then import ALL OR NOTHING in one
  transaction. Import creates new rows only (except prices).
- Export all data: full clinic export (zip of CSV), behind DATA_EXPORT (default off → hidden and 404).

Done when: every setting is effective-dated or versioned and audited; price/contract overlap and back-dating
are refused by the database; currency lock works; import of a file with one bad row imports nothing and reports
the row; two-clinic isolation tests cover every new table.
```

---

## Prompt 3 — Pasien, janji temu, antrean

```text
Phase 3 — patients, appointments, queue.

Patients:
- Search by MRN, identifier, phone, name, date of birth (one box; % and _ typed by the user are literal).
- Register: name, sex, date of birth, phone, address, identifiers (per the clinic's identifier types and
  required fields). DUPLICATE CHECK before saving (same identifier / same name + DOB / same phone): show the
  candidates; the user chooses "use existing" or "create anyway".
- Unknown/emergency patient with minimal data, flagged "identity incomplete".
- MRN generated per clinic, unique, IMMUTABLE (DB trigger).
- Patient page tabs: Overview, Visits, Medications, Results, Consents, Payers.
- Allergies: recorded / none known / never asked; each with substance, reaction, severity, status;
  wrong entries marked "entered in error", never deleted.
- Consents: given / refused / withdrawn; written, electronic, verbal; by patient or guardian. Missing consent
  (default: health-data use) is flagged in the patient band but NEVER blocks care. Printable consent form with
  signature lines.
- Payer membership: payer, member number, plan, valid from/to. One active member number per payer; membership is
  never moved to another patient or deleted.

Appointments:
- Slots come from practitioner schedules (capacity 1 = timed, >1 = quota); leave closes slots.
- States: booked → confirmed (once); reschedule with reason; cancel with reason; no_show only after start time +
  tolerance (default 15 min); checked_in on the appointment day. History written by the DB, append-only.
- On save the server re-checks: on the slot grid, practitioner not on leave, not in the past, within horizon
  (default 90 days), seat still free. Two people booking the last seat → one succeeds, the other is offered the
  next free slot. A patient cannot have two overlapping appointments; a practitioner's sessions cannot overlap.
- Check-in creates a queue ticket (an appointment is not a visit).

Queue:
- Ticket from walk-in or check-in. Number per site per day. One ACTIVE ticket per patient.
- States: waiting → called → in_consultation → completed; waiting/called → cancelled or no_show.
- Arrival time, number and patient on a ticket are immutable (DB).
- Screen "Queue": today's tickets of my site, call, start visit.

Done when: concurrency test for the last seat and for queue numbers passes; time-zone test (TZ=UTC, Postgres in
America/Los_Angeles) for "today" and no-show passes; duplicate check works; isolation tests cover new tables.
```

---

## Prompt 4 — Pemeriksaan klinis (rekam medis kunjungan)

```text
Phase 4 — the encounter (consultation) screen, the busiest screen of UCMS.

- Nurse: triage draft — chief complaint, reason for visit, subjective notes, vital signs (stored in canonical units
  with plausibility ranges; wrong entries marked entered-in-error, never deleted).
- Doctor takes over the visit → ALLERGY GATE (see replit.md) → examination, SOAP note, diagnoses (ICD-10 search
  from the enabled code sets or free text; exactly ONE primary diagnosis; per-doctor favourites), procedures, plan.
- AUTOSAVE with a row version: every change increments the version; signing sends the version the doctor saw and
  is refused if it changed (nobody signs content they have not seen).
- Sign-off: the server lists what is still missing (regulatory required fields). Licence enforcement: off = sign;
  warn = sign + warning; block = refuse without a valid licence. Signed = finalized: record locked, queue ticket
  completed.
- After signing: within the correction window → correction = a NEW VERSION (status amended); outside it →
  addendum only (append-only). Closed = no more corrections. Cancel only before signing. The DB enforces the
  allowed transitions; records are never deleted.
- Print visit summary from the signed version.
- Consultations menu: switch "Open" / "Signed, last 7 days" (mine or all practitioners).
- Visits menu (clinical.read only, limited to the user's sites): one search box (patient name, MRN, identifier,
  phone, DOB, practitioner, chief complaint, diagnosis), period presets (today, 7 days, 30 days, this month, all,
  or from/to dates — computed in the VISIT SITE's calendar day), status filter (the six encounter statuses),
  per-patient link from the patient page. Detail: status + timeline (queue check-in/call, start, signed versions,
  corrections, addenda, closed/cancelled with reason), diagnoses, prescriptions with dispensing state, invoice with
  paid/owed only if the user also has billing.invoice.read. The detail NEVER shows SOAP, vitals, allergies, addendum
  text or prescription lines — one button opens the consultation screen. Filters live in the URL.
- Every read of clinical content is audited (category read).

Done when: version-conflict test on sign; DB rejects edits of a finalized record and invalid transitions;
correction window test; Visits period test in two time zones; nurse cannot sign; receptionist/cashier get 403 on
clinical routes; the gate is enforced on screen.
```

---

## Prompt 5 — Resep, farmasi, stok

```text
Phase 5 — prescriptions, dispensing, stock.

Prescriptions:
- Created on an open visit; items from the medication catalog or free text. Stored states: draft, finalized,
  cancelled; "partially dispensed" and "dispensed" are DERIVED from dispensing and shown to the doctor too.
- Signing requires an allergy review, and a REASON when a drug name matches allergy text or allergies were never
  asked (server-enforced). A finalized prescription is never edited: cancel and re-prescribe. A fully dispensed
  one cannot be cancelled. Print A5/A4 with the clinic letterhead.
- Supplementary prescription after sign-off (a forgotten medicine): on a finalized or amended visit only, needs
  prescriptions.create AND clinical.amend, a reason of 10–500 characters. Signing it writes an ADDENDUM on the visit
  (prescription number, reason, medicines) in the same transaction; the DB refuses the signature without that
  addendum. The visit's signed versions do not change.

Dispensing (Pharmacy worklist: finalized prescriptions not yet complete):
- Open → allergy review → FEFO plan (nearest expiry batch first; another valid batch may be chosen) → dispense
  all / partial (rest stays on the worklist) / substitution (approving doctor + reason, allergy re-check) / close
  the rest with a reason.
- Never more than prescribed; two pharmacists cannot dispense the same line at once (row locking); expired
  batches (by the SITE's date) are refused; stock never negative.
- Free-text items are dispensed as a catalog item chosen by the pharmacist.
- Charges: each prescription line is billed ONCE — as dispensed (default) or as prescribed, never both. As
  dispensed: onto the visit's draft invoice, or a follow-up bill if the invoice is final.
- Print medication label.

Stock:
- Goods receipt: supplier, delivery note number, date (not in the future), lines with medication + batch number +
  expiry + quantity + cost; expired batch refused; posted once, never edited (correct by adjustment).
- Stock ledger: every quantity change is a ledger row WRITTEN BY THE DATABASE from its source document; no update
  or delete.
- Adjustment: always with a reason; the quantity the user saw is sent and checked — if stock moved meanwhile,
  ask to recount.
- Stock count (opname): counted minus system, posted; matching counts are recorded too.
- Alerts: below minimum, near expiry (default 90 days), expired.

Done when: concurrency test (two dispensers, same line); negative stock impossible at DB level; ledger is
append-only; FEFO test; supplementary-prescription addendum rule enforced by DB; charge-once test.
```

---

## Prompt 6 — Order & hasil penunjang (lab/radiologi)

```text
Phase 6 — test orders and results.

- Catalog (Settings → Tests & labs, config.manage): diagnostic tests (code unique per clinic, name, category
  laboratory/radiology, optional LOINC code like 2345-7, measures with unit and numeric or text reference range)
  and partner labs. Switched off, never deleted.
- LOINC field: searches the bundled LOINC Universal Lab Orders value set I uploaded (/codesets, kind lab_order,
  shared read-only reference data, ≤50 results: exact code first, then code prefix, then name prefix, then shorter
  names; every word must match). Unknown codes may still be typed (warning, not refusal). Radiology codes are not
  checked. Show the LOINC copyright notice on the page.
- "Load sample tests" button: adds 15 sample lab and radiology tests (with measures, indicative adult ranges,
  LOINC codes) and optionally 2 fictional partner labs — only where missing (compare by code OR name,
  case-insensitive, switched-off included). Dry-run first ("15 tests will be added (0 exist)"), warning that ranges
  are examples, not a clinical reference.
- Ordering from an in-progress or signed visit (clinical.write): up to 20 tests, ONE ORDER PER TEST (ORD-000001
  numbered per clinic), destination internal or one active partner lab. The order SNAPSHOTS code, name, category,
  LOINC. A visit with an open order cannot be cancelled; one with a result can only be signed.
- States: ordered → in_progress → resulted, or cancelled (reason ≥3 chars). Resulted/cancelled are frozen. Who and
  when for every step.
- Structured results: value per measure with unit and range copied at that moment. FLAG COMPUTED BY THE SERVER:
  below low = Low, above high = High, inside (limits inclusive) = Normal; text or no range → Abnormal/Normal only
  as reported, else none. Free findings (e.g. a chest X-ray impression) with own name. DB refuses a number outside
  its range flagged normal. Results are append-only.
- Outside report: PDF upload (≤5 MB, must start with %PDF-, ≤10 per order, same SHA-256 only once), stored in
  the database (bytea, under RLS); download always as attachment with nosniff + sandbox CSP; "this report is the
  result" option; no new report after the result is marked read.
- "Mark as read" once, who and when. Test orders menu: unread results first, with a counter; panel on the visit.
- Audit never stores result values, texts or file content — only file name, size, SHA-256.

Done when: flag computation tests (inclusive limits, one-sided range, text); PDF validation tests; frozen states
enforced by DB; isolation tests for all six tables.
```

---

## Prompt 7 — Kasir, tagihan, penjamin, klaim

```text
Phase 7 — cashier, billing, payers and claims.

Invoices:
- Cashier worklist: visits to bill. Draft invoice is built from the visit: "every visit" services, coded
  procedures, medications (per the charging setting).
- Missing price → exception price with reason, only by an authorized user. Reducing/removing a visit charge
  needs a reason (audited). A deposit can be taken on a draft.
- Finalize: invoice number GAPLESS and sequential per year per clinic; the DB re-checks every line
  (app.line_amounts SQL function computes net/tax/gross in minor units). A final invoice is NEVER edited: void
  (reason, only if nothing paid) or follow-up bill.
- Payments: partial or full, method + reference when required, overpayment refused, idempotency key so a repeated
  request never creates a double payment. Receipt per payment.
- Refund: authorized (billing.void_refund.authorize), at most the payment amount, paid out by a named cashier,
  own receipt.
- Cash closing: expected per method = this cashier's payments minus refunds since the last closing; cashier enters
  counted amounts; differences recorded; result immutable and printable.
- Receivables menu: unpaid patient balances.

Payers & split billing:
- On a new invoice, find the patient's payer memberships valid on the service date: one → used automatically;
  several → cashier chooses; none → self-pay with the reason shown.
- Each line: covered by the contract → payer, priced from the PAYER PRICE LIST (fallback: general price);
  otherwise → patient. A negotiated payer price must never be charged to the patient.
- Cashier may move a line between parties with a reason; moving an uncovered line to the payer needs authorization.
- On finalize the payer share becomes a CLAIM automatically: open → submitted → partly paid → paid, or written off
  (exactly the unpaid rest, reason, authorized) / void. Payments carry their party: patient pays at most their share,
  payer at most the rest of its claim; refunds go back to whoever paid.
- Printable claim package: member data at finalization, visit summary (only if signed), claimed lines, patient lines
  with the reason they moved. Printing is audited.
- Payer receivables aged 0–30 / 31–60 / 61–90 / 90+ days.

Done when: gapless numbering under concurrency; idempotent payment test; overpayment refused by DB; split-billing
tests (covered, uncovered, moved line, no payer); closing arithmetic test; all money in bigint minor units.
```

---

## Prompt 8 — Dasbor & laporan

```text
Phase 8 — Home dashboard and reports.

Home ("Bento" tiles), today at my site, by role, refreshed every minute, counts only (never patient names):
- Greeting row (by the clinic's clock) with "Open queue" and "New patient" shortcuts.
- Big navy tile with the headline figure: today's visits with 14-day bars and a change badge for roles that see
  clinic figures; otherwise the role's first figure (visits for clinicians, waiting, to dispense, to bill).
- Up to three tinted tiles with what waits for the user; a coral "Needs attention" tile listing only what is
  above zero (unsigned charts, expired / near-expiry / low-stock items, no-shows, unpaid balances), each linking to
  its worklist — or saying nothing needs attention.
- Finance roles: clinic activity card (today + 14-day Money/Visits chart), balances owed split patients/payers,
  four month cards.
- Change badge only from whole weeks: last 7 completed days vs the 7 before; today excluded; nothing from a zero
  or negative baseline.

Reports (period ≤366 days, by site; export CSV, Excel, print/PDF; NO report shows patient names): revenue, payments,
receivables (aged), tax, visits, top 50 diagnoses, stock.
Who sees what: manager & admin all; doctor own activity; pharmacy stock; cashier own payments and closings;
site-limited users only their site. Every figure is dated by an event that never moves (visit start, invoice
finalize/void, payment, stock movement) and grouped by the clinic's calendar day.

Done when: report numbers are identical when run twice and in two time zones; a site-limited user never sees
another site's figures; no endpoint of this phase returns a patient name.
```

---

## Prompt 9 — Konsol platform, cetak, seed demo

```text
Phase 9 — platform console (TENANCY=multi only), print views, demo seed.

- Platform staff (/platform/login, /platform/staff): named admins and reviewers, MFA required when MFA=on, lockout;
  the last admin cannot be removed. An API key (header x-platform-key, from Secrets) is only for automation and
  creating the first admin. All platform actions are audited in a separate platform audit.
- Sign-up review (/platform/signups): held sign-ups with their signals (IP, network, similar e-mail, device),
  approve / reject, sign-up metrics, disposable-domain list.
- Legal: publish a new ToS/DPA version (drafts allowed only when LEGAL_ALLOW_DRAFT=on).
- Manual provisioning: create a clinic without sign-up; first admin gets a temporary password.
- With TENANCY=single every /v1/platform/* and /platform/* route answers 404 (check the raw URL too, e.g. %70latform).
- Print pages (/print/...): prescription, label, invoice, receipt, claim package, cash closing, consent form,
  visit summary, report — all using the clinic's document settings and letterhead.
- Seed script (dev only): one fictional clinic with users for every role, practitioners with schedules, services
  and prices, 2 fictional payers with price lists and contracts, medications with stock batches, sample tests,
  and ~30 synthetic patients. Must be re-runnable (--dry-run shows what would be created).

Done when: platform routes 404 in single mode; staff MFA/lockout tests; seed runs twice without duplicates.
```

---

## Prompt 10 — Pengerasan & pemeriksaan akhir

```text
Phase 10 — hardening and quality gates. Do not add features.

1. Run and fix: tenant-rules check, API and web typecheck (0 errors), full API test suite, web tests,
   pseudo-locale regeneration check, the time-zone run (TZ=UTC + Postgres America/Los_Angeles) for clinical,
   appointments, billing, reports, imports, export.
2. Isolation: list every table; confirm RLS enabled + forced + policy on each clinic table (a test must fail if one
   is missing); confirm the runtime role is not superuser and has no BYPASSRLS; confirm no DELETE grant on
   clinical/financial tables.
3. Security review: auth flows, session fixation, CSRF, rate limits, upload handling, SQL built from user input,
   IDOR across clinics and across sites, error messages leaking data. Fix every finding or list it for me.
4. Browser check of every screen: no console errors, pseudo-locale and 1024 px without overflow, dark theme
   contrast, every submit button guarded against double clicks.
5. Write README: how to run, env flags, roles, what is NOT built yet.

Report to me: what passed, what failed, what you fixed, what is still open.
```

---

## Prompt Q — Perbaikan bila hasil fase belum lengkap

```text
Compare what you built in phase <N> with my phase <N> prompt and replit.md, item by item.
For each item answer: done / partly / missing, with the file where it is implemented and the test that proves it.
Then complete everything partly or missing, without changing the stack and without weakening any rule
(RLS, DB-enforced rules, audit, permissions, money in minor units, site time zone). Show me the list again at the end.
```

---

## Prompt I — Menjalankan repo yang sudah ada di Replit (jalur 1)

```text
This Repl is an import of an existing, working monorepo (UCMS). Do NOT rewrite, restructure or "simplify" any code.
Read CLAUDE.md and README.md first. Goal: run it here for testing with synthetic data only.

1. Use Node 22+ and pnpm 10.28 (corepack). Run `pnpm install`.
2. Use the Replit PostgreSQL database. The app needs TWO roles: ucms_migrator (owner, runs migrations) and ucms_app
   (non-superuser, NO BYPASSRLS, used at runtime). Look at `pnpm db:bootstrap` and adapt only the connection
   settings in .env (copied from .env.example) so both roles exist; if the managed database does not allow creating
   roles, stop and tell me instead of connecting the app as the owner — row-level security would not protect anything.
3. Set in .env: TENANCY=single, MFA=off, SIGNUP_EMAIL_VERIFICATION=off, LEGAL_ALLOW_DRAFT=on, DATA_EXPORT=off.
   Secrets (session secret, platform key) go in Replit Secrets.
4. `pnpm db:migrate` (loads the bundled code sets), then start `pnpm dev:api` (port 3001) and `pnpm dev:web`
   (port 3000) together from the Run button; the web calls the API under /v1.
5. Verify: `pnpm check:tenant-rules`, `pnpm --filter @ucms/api typecheck`, `pnpm --filter @ucms/web test`.
   Run the API suite only if the test database exists, and never two test runs at once.
Report what you changed (only config/run files) and anything that did not work.
```
