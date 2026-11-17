# CLAUDE.md — UCMS (Universal Clinic Management System)

Read this first. It hands the project over from the earlier Claude sessions (claude.ai, 24–26 Oct 2026),
which built everything in this repository. History and decisions in detail: `docs/`.

## 1. Working with Firman

- **Firman** (PT Syntech Mitra Integrasi / Syntechmi) is the product owner. **Talk to him in Bahasa Indonesia**:
  questions, progress, final reports. Code, comments, commit messages, README, API messages and UI texts
  stay **English** (UI texts go through i18n, see §5).
- He makes scope decisions ("Keputusan PO"). When you must decide something yourself, pick the conservative
  option, keep going, and list it in the report under **"Keputusan yang saya ambil dan bisa diubah"**.
- Ask before anything expensive to undo or ambiguous. For clear requests, just start.
- Reports are short: what changed and why, decisions taken, how to run/deploy it, what is still open.
  No step-by-step recap of the work.
- **Current state (26 Oct 2026):** feature development is **paused** by the PO ("stop dulu development nya")
  while he deploys to the development VPS. Help with the deployment; do not start new MVP features
  unless he asks.

## 2. What this is

Cloud multi-tenant, country-agnostic, free outpatient-clinic system operated by Syntechmi. One PostgreSQL
database, tenant isolation by **Row Level Security** (the worst possible failure is one clinic reading
another clinic's records). Self sign-up provisions a tenant; Clinic Admin → setup wizard → patients,
queue, encounters, prescriptions, pharmacy, billing/payers, reports.

| Doc (in `docs/`) | Holds |
|---|---|
| `BRD-UCMS-v1.3.md` | **why** — business rules (BR-xxx), NFRs, gates G-1…G-9, open decisions (OD-xx) |
| `Function-List-dan-Rencana-Development-UCMS.md` | **what** — the 152 functions (FR-xxx; 12 dropped, 8 added 16 Nov as proposals), priority, phase |
| `Fase-1-Kickoff-Kode-WS1.md` | **status log** — every slice built, decisions, review findings, newest first (§0j …) |
| `Arah-Design-UI-UCMS.md` | UI direction (OD-21: 02 Patient Shell + allergy gate) |
| `Runbook-Deploy-VPS.md` | step-by-step deployment to the development VPS (Indonesian) |
| `Proses-Bisnis-UCMS.md` | the business processes as built today, with flow diagrams (Indonesian); update it when a slice changes a process |

Other planning docs (ADR-001 stack, ADR-002 frontend, Phase-1 plan, roadmap, ClickUp P1 backlog) live in
Firman's claude.ai Project "CLINIC"; ask him if you need them. ClickUp holds the P1 tickets (`hp5`, `hnw`, …).

## 3. Repository

```
apps/api        NestJS 11 on Fastify · Drizzle (query builder only; SQL-first migrations) · vitest
  src/db/       tenant-db.ts (THE data-access layer), migrate.ts, bootstrap.ts, codesets.ts, schema.ts
  db/migrations 0001…0018 plain SQL, forward-only (read db/migrations/README.md)
  db/codesets/  bundled ICD-10 WHO 2019 + ICD-10-CM 2026 (gzip TSV + manifest.json)
  test/         integration tests per area; test/support (harness), test/tenant-isolation (G-1/G-2)
apps/web        Nuxt 4 + Vuetify 4 SPA (ssr:false) · i18n en + generated pseudo-locale · vitest
deploy/vps      Docker Compose kit for the development VPS (Caddy, API, web, PostgreSQL 18, backups)
scripts/        check-tenant-rules.mjs (BR-030/031 guard), audit-gate.mjs, verify-image.sh
.github/        CI (runs on pull requests and on main)
```

- Root: `D:\SOURCE CODE\UCMS` (path has a space — quote it). Git: `github.com/devappsmi/klinika`, trunk
  `main` — read §9 before you branch or open a PR. `_incoming\` holds packages/checksums from earlier
  sessions and can be deleted when he agrees.
- `.env` (from `.env.example`) is never committed or packaged.

## 4. Commands

Requirements: Node ≥ 22 (production image: 26), pnpm 10.28, PostgreSQL ≥ 16 locally (18 on the VPS).

```bash
pnpm install
pnpm db:bootstrap                   # once: roles ucms_migrator / ucms_app + databases ucms, ucms_test
pnpm db:migrate                     # migrations, then loads the bundled code sets (~7 s the first time)
pnpm dev:api                        # http://localhost:3001  (tsx watch; .env changes need a restart)
pnpm dev:web                        # http://localhost:3000
pnpm check:tenant-rules
pnpm --filter @ucms/api typecheck
pnpm --filter @ucms/api test        # full suite, ~1620 tests, several minutes; resets ucms_test
pnpm --filter @ucms/api exec vitest run test/signup     # one area
pnpm --filter @ucms/web typecheck
pnpm --filter @ucms/web test
node apps/web/scripts/gen-pseudo.mjs            # after every en.json change (CI runs it with --check)
```

- Never run two API test processes at once: both reset the shared `ucms_test` database.
- Time-sensitive areas (clinical, reports, billing, export, imports, appointments) must also pass with the
  process in UTC and the PostgreSQL session in another zone, e.g.
  `TZ=UTC PGOPTIONS="-c TimeZone=America/Los_Angeles" pnpm --filter @ucms/api exec vitest run test/reports`
  (Git Bash syntax).
- First platform admin (dev): `POST /v1/platform/staff` with header `x-platform-key: $PLATFORM_API_KEY`
  (see README "Quick start"); then `/platform/login`.

## 5. Rules that must never break

1. **Tenant isolation (G-1, G-2).** Every query on clinic data goes through `TenantDb`
   (`withTenant`, `withTenantId`, `withTenantSnapshot`, `withPlatform`, `withReferenceData`) — it opens
   the transaction and sets `app.tenant_id` with `SET LOCAL`. Never a raw pool, never a session-level
   `SET`. `pnpm check:tenant-rules` enforces it. Without tenant context a query must return **zero rows**.
2. **New clinic-data table:** `organization_id` (+ `site_id` when site data), index, and
   `SELECT app.enable_tenant_rls('<table>')` (ENABLE + FORCE + policy); composite FKs
   `(organization_id, id)` to other tenant tables; grants to `ucms_app` only as needed — **no DELETE** on
   clinical/financial tables. `test/tenant-isolation/rls.spec.ts` fails if RLS is missing.
3. **Migrations:** a new numbered file `apps/api/db/migrations/00NN_<name>.sql`; never edit an applied one
   (checksum check fails the run); forward-only, expand/contract (BR-033).
4. **Every route** is registered in `apps/api/test/tenant-isolation/registry.ts` with scope, permission and a
   request builder; tenant handlers carry `@RequirePermission(...)` or `@AuthenticatedOnly()`; platform
   handlers `@PlatformScope()` (+ `@PlatformAccess`); public ones `@Public()`. `routes-registered.spec.ts`
   fails the build otherwise. Permissions: `apps/api/src/authz/permissions.ts`.
5. **The database enforces the business rules too.** Signed clinical records, invoices, payments, stock
   ledger, appointments, consents are guarded by triggers/constraints (deny-by-default, append-only,
   corrections = new versions/rows). Follow the pattern of the existing migrations; the API checks are not
   enough on their own.
6. **Audit:** changes are recorded through `AuditService` in the same transaction; reads of clinical data
   are recorded (category `read`). Platform actions → `PlatformAuditService`.
7. **Money** is integer minor units: `apps/api/src/billing/money.ts` (BigInt) and `app.line_amounts` in
   SQL. **Time:** clinic/site time zone, computed in SQL; never the server's zone.
8. **No hard-coded UI strings:** keys in `apps/web/i18n/locales/en.json`, then regenerate `pseudo.json`.
   API errors are `{ code, message }`; the web maps `code` to an i18n text.
9. **Feature switches** are env flags in `apps/api/src/config/env.ts` (`z.enum(['on','off'])`), documented
   in `.env.example`, `deploy/vps/.env.example` and `deploy/vps/compose.yml`.
10. Vuetify `VBtn :loading` does **not** disable the button: guard submit handlers (`if (busy.value) return`).
11. **Typography:** Vuetify 4 has no `text-h5`, `text-body-2`, `text-caption`, ... Use its names (`text-headline-*`,
    `text-title-*`, `text-body-small|medium|large`, `text-label-*`). The old ones still used by older screens are
    defined in `assets/styles/main.scss`; `test/typography-classes.spec.ts` fails on any other old name.
12. **A new permission in the catalog** (`permissions.ts`): the Clinic Administrator template is the whole catalog and picks it up for
    new clinics by itself, but a clinic that exists needs a migration granting it to its `clinic_admin` role (as `0015` did). The administrator
    holds every permission by decision of the PO (15 Nov 2026); `test/authz/admin-all-permissions.spec.ts` fails if that stops being true.

## 6. Definition of done (the standing workflow for every change)

1. Implement with tests (API integration tests in `apps/api/test/<area>/`; each test uses its own e-mail
   domain and IP range so rate limits and abuse signals don't bleed between tests).
2. **Independent review**: start a fresh subagent, give it the changed files and what to look for
   (correctness, races, tenant isolation, security, regressions) — not your conclusions. Fix every finding,
   or record it as a limitation and tell Firman.
3. Gates: tenant rules, API + web typecheck, **full** API suite, web tests, pseudo `--check`, time-zone run
   for time-sensitive areas, and a browser check of changed screens (no console errors, pseudo-locale and
   1024 px without overflow). Playwright is not a repo dependency — install it ad hoc or use a browser tool.
4. Update `README.md` (slice section / "Decisions recorded in code" table), `deploy/vps/README.md` when
   deployment is affected, and `docs/Fase-1-Kickoff-Kode-WS1.md` (new `§0x` section on top, in Indonesian,
   same structure: Keputusan PO · keputusan saya · Yang dibangun · Review independen · Belum termasuk;
   update the header's test counts).
5. Report to Firman in Indonesian.

## 7. Development VPS (OD-14, interim)

- Kit: `deploy/vps/` (README in English) · runbook: `docs/Runbook-Deploy-VPS.md` (Indonesian, current
  package `ucms-deploy-20261026c.tar.gz`).
- Setup (1) now: plain HTTP by IP on port 8080, `UCMS_NODE_ENV=development`, testing only, **no real
  patient data**. Later setup (2): own domain through Traefik on another server
  (`deploy/vps/traefik/ucms.yml`). Images are **built on the VPS** by `deploy.sh`; `rollback.sh` restores
  the previous image (migrations are forward-only).
- **Preferred way to ship: the server follows `main`** — `bash deploy/vps/update.sh` (switches to main, `git pull --ff-only`,
  `deploy.sh`; see §9). The package route below is the older way, kept for a server without git access.
- To ship a new version by package, pack the repo without `node_modules`, `.env`, `dist`, `.nuxt`, `.output`,
  `.git`, `_incoming`, `_to_delete`, `deploy/vps/backups`, e.g. from the repo root:
  `tar --exclude=node_modules --exclude=.env --exclude=dist --exclude=.nuxt --exclude=.output --exclude=.git --exclude=_incoming --exclude=_to_delete --exclude=backups -czf ..\ucms-deploy-<date>.tar.gz .`
  then on the VPS: `backup-now.sh`, extract to `/opt/ucms`, `deploy.sh`. **The VPS `.env` is not touched by
  a package**: a new setting must be added by hand (document it in runbook step 8).
- **One clinic per server** (`TENANCY=single`, PO, 14 Nov 2026; the app default stays `multi`): the first visitor
  sets the clinic up (no key), then sign-up closes, sign-in needs no Clinic ID and the platform console is off.
  Details: README "Decisions recorded in code".
- Development-only settings on the VPS — all four must change before real clinics (`MFA=off` too: PO, 4 Nov 2026, two-factor sign-in switched off; must be `on` before real clinics):
  `DATA_EXPORT=off` (full export hidden, PO 26 Oct; must be back `on` before public release, BR-026),
  `LEGAL_ALLOW_DRAFT=on` (draft ToS/DPA), `SIGNUP_EMAIL_VERIFICATION=off` (sign-up without the
  confirmation e-mail; `on` + SMTP before real clinics).

## 8. Status (26 Oct 2026)

Built and tested (API 1406/1406, web 104/104, typecheck 0, tenant rules clean): Phase 1 WS-1…WS-5
(isolation, identity & access with TOTP, configuration & localization, audit viewer, sign-up &
provisioning & abuse controls, platform staff), WS-6 images/CI, and the Phase 2/3 MVP slices — clinical
flow, cashier & billing, appointments, pharmacy & stock, payers & split billing, dashboard & reports,
consent / document templates / import / full export, bundled code sets — plus the VPS kit.
Details per slice: `docs/Fase-1-Kickoff-Kode-WS1.md` and `README.md`.
Since then (16 Nov 2026): supplementary prescription after sign-off, the Visits register, and **test orders & results** (`FR-ORD-001…008`: catalog with LOINC, orders, structured results with server-computed flags, outside PDF reports, "marked as read"; migration 0017; status log §0za — no correction flow for a wrong result yet, OD-22 still open). API 1637/1637, web 212/212. 17 Nov: the **LOINC Universal Lab Orders Value Set** (official file supplied by the PO) is bundled as a third kind of shared code set (migration 0018, `NOTICE.md`; status log §0zc) and searched in *Tests & labs*; the whole LOINC table and radiology codes are not bundled, and the licence notice's wording still has to be checked against loinc.org (OD-22). The *Load sample tests* button of Tests & labs (status log §0zd) loads a sample catalog of 15 tests through `POST /v1/diagnostic-tests/samples`, the same route the demo seed script uses.

**P0 functions still open** (87 of 100 done):
- Partial: `ADM-005` audit (read-access log: store endpoint, one logging layer, summarise repeated reads —
  ticket `hp5`) · `ADM-010` practitioner registry (licence-expiry warnings deferred) · `ADM-012` data
  retention · `LOC-001` language framework (English only; server catalog `en` only) · `CLD-006` ToS/DPA
  (code done; final texts from Legal, `hpx`) · `CLD-009` migrations (no CI run of the previous image
  against the new schema) · `PLT-013` status page · `PLT-015` full export (built, switched off).
- Not built: `CLD-008` zero-downtime deploy + automatic rollback (G-4, needs OD-14) · `CLD-010` metering
  per tenant (G-9) · `PLT-012` observability/metering · `PLT-014` internal support tool · `PLT-020` in-app help.
- Deferred by the PO: OTC sale (`PHM-010`); payer ceilings/co-pay and guarantee letters not built.
- P1 tickets in ClickUp: `hp5`, `hnw` (client route guards, dark-mode switch), `hnv` (staging + first
  GitHub CI run), `hpj` (blocked by Legal `hpx`), `hpn`/`hpv` (G-3 session with an outsider, staging).

**Open decisions** (BRD §15.2): OD-14 final cloud/region, OD-15 offline strategy, OD-16 cost ceiling per
tenant, OD-17, OD-18 (due 20 Nov 2026); OD-01 licence model (interim: no licence keys at all).

**Before any public release:** the Clinic Administrator holds every permission (PO, 15 Nov 2026), so an administrator who resets a password (status log §0v) can act as that user — only a delegated user manager is stopped by the reset's anti-escalation check (tighten it to all permissions, not only the administrative ones, if wanted) — and with `MFA=off` a password alone reaches everything, so `MFA=on` matters more than before; G-1…G-9 green, `DATA_EXPORT=on`, final ToS/DPA (`LEGAL_ALLOW_DRAFT=off`),
`SIGNUP_EMAIL_VERIFICATION=on` with SMTP, WHO licence for ICD-10 (licensing@who.int), penetration test,
RPO/RTO measured from restore drills.

## 9. Git workflow (decided by the PO, 7 Nov 2026)

- **`main` is the trunk**: GitHub's default branch and the only long-lived branch. The development VPS follows
  `main` only (`deploy/vps/update.sh`). A feature branch is deployed to the server only for a test Firman asks for.
- **Always start from the latest `main`**: `git fetch origin main`, then branch from `origin/main` (or reset the
  session's branch to it). Fetch again before opening a PR and check whether the base moved or an earlier PR was
  merged meanwhile.
- **Every PR targets `main`.** Do not stack a PR on another feature branch unless Firman asks; if you must, first
  check that the base branch is still open and unmerged. (7 Nov: a PR stacked on an already-merged branch was merged
  *there*, never reached `main`, and the server kept the old UI.)
- A merged PR's branch is finished: do not push new work on it; restart from `main`.
- After a merge, confirm the work is on `main` (`git branch -r --contains <commit>`) before telling Firman it can be
  deployed.
- Merging into `main` is Firman's decision: open the PR and say so; merge only when he asks.
