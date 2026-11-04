# @ucms/api

NestJS (Fastify adapter) modular monolith. PostgreSQL multi-tenant with Row Level Security.
Scope today: **WS-1 Fondasi multi-tenant** (FR-CLD-001/002/003, gates G-1/G-2),
**WS-2 Identity & Access** (FR-ADM-003, BR-003, BR-019, NFR-006) with the audit store of WS-4,
and **WS-3 Configuration & Localization** (FR-ADM-001/006/017, FR-LOC-002/003/005, BR-015).

## Run locally

```bash
cp ../../.env.example ../../.env     # edit DB passwords/ports to match your PostgreSQL
pnpm install                          # at repo root
pnpm db:bootstrap                     # once per server; needs BOOTSTRAP_DATABASE_URL (superuser)
pnpm db:migrate                       # as ucms_migrator
pnpm dev:api                          # http://localhost:3001/health
```

Try it:

```bash
# provision a clinic (platform scope) → returns the first admin's one-time temporary password
curl -s -X POST localhost:3001/v1/platform/organizations -H 'content-type: application/json' \
  -H "x-platform-key: $PLATFORM_API_KEY" \
  -d '{"slug":"klinik-sehat","name":"Klinik Sehat","countryCode":"ID","timezone":"Asia/Jakarta","admin":{"email":"admin@klinik.test","displayName":"Dr. A"}}'

# sign in (tenant comes from the slug; the session cookie carries it from here on)
curl -s -c jar -X POST localhost:3001/v1/auth/login -H 'content-type: application/json' \
  -d '{"organizationSlug":"klinik-sehat","email":"admin@klinik.test","password":"<temporaryPassword>"}'

# mutations need the CSRF header; a new account must change its password first
curl -s -b jar -X POST localhost:3001/v1/auth/password/change -H 'content-type: application/json' \
  -H 'x-requested-with: UCMS' -d '{"currentPassword":"<temporaryPassword>","newPassword":"a-long-passphrase-12"}'

# Clinic Admin must then enrol MFA: POST /v1/auth/mfa/enroll → scan otpauthUri → POST /v1/auth/mfa/enroll/confirm {code}
curl -s -b jar localhost:3001/v1/sites            # 200, own sites only
curl -s localhost:3001/v1/sites                   # 401 UNAUTHENTICATED — never a default tenant
```

## WS-2 at a glance

| Concern | Where | Decision |
|---|---|---|
| Password hashing | `auth/password.service.ts` | argon2id m=64 MiB, t=3, p=1; params live in the PHC string; rehash on next login when raised |
| Lockout | `auth/auth.service.ts` + `organization_security_policy` | threshold/window/duration per tenant; counters commit even though login fails |
| Login response | `auth/auth.service.ts` | one generic error for unknown clinic/user/password/locked; dummy argon2 verify keeps timing flat |
| Sessions | `auth/session.service.ts` | opaque 256-bit cookie, SHA-256 stored; idle + absolute limits = **min over the user's roles** |
| MFA | `auth/totp.ts`, `auth/crypto.ts` | RFC 6238 TOTP; seed AES-256-GCM at rest; 8 recovery codes hashed, single-use; mandatory for `clinic_admin` |
| RBAC | `authz/*` | `@RequirePermission()` on every tenant handler; missing = 500 + red build; roles copied from templates per tenant |
| Anti-escalation | `authz/users.service.ts`, `roles.service.ts` | no self role/status change; administrative permissions (`PRIVILEGED_PERMISSIONS`) only grantable by holders; last admin protected |
| Break-glass | `breakglass/*` | ≤ 4 h, reason ≥ 10 chars, in-app notification to admins, own audit category, id stamped on every audit row |
| Rate limiting | `auth/rate-limiter.ts`, `auth-rate-limit.guard.ts` | per-IP **and** per-account sliding windows on login/MFA/forgot/reset; env-tunable; emits `auth.rate_limited` |
| CSRF | `tenant/tenant-scope.guard.ts` | cookie sessions require `x-requested-with: UCMS` on mutations |
| Audit | `audit/audit.service.ts` | append-only, monthly partitions; denials written **detached** so rollbacks don't erase them |

## WS-3 at a glance

| Concern | Where | Decision |
|---|---|---|
| Catalog & defaults | `configuration/config-catalog.ts` | zod schema + conservative default per key; `loosensWhen` marks permissive changes |
| Effective dating | `config_setting` + `ConfigService` | half-open `[effective_from, effective_to)`; **EXCLUDE constraint** (btree_gist) forbids overlap at the DB; reads are `asOf`; writes close the previous interval; scheduled rows can be cancelled; never back-dated |
| Resolution | `ConfigService.effective/get` | site row → organization row → catalog default |
| Localization bundle | `GET /v1/config/localization` | locale, currency + minor digits (CLDR via Intl, overridable), site timezone, styles, units |
| Profile & sites | `organization.*` columns, `PATCH /v1/sites/:id` | address/contact/facility identifier; site **deactivation, never deletion**; default site protected (trigger) |
| Site-scoped access | `user_role.site_id`, `principal.siteIds` | `assignments: [{roleId, siteId}]` on user create/update; `null` = whole organization |
| Server messages | `i18n/messages.ts`, `i18n/en.ts` | e-mail subjects/bodies rendered at queue time; `Intl.PluralRules`; English fallback |

## WS-5 at a glance

| Concern | Where | Decision |
|---|---|---|
| Platform scope | migration 0004, `TenantDb.withPlatform()` | sign-up rows, platform outbox, platform audit, disposable domains: RLS keyed on `app.platform_scope`, set only by `withPlatform` (`SET LOCAL`) — tenant transactions see **zero rows** |
| Sign-up | `signup/signup.service.ts`, `/v1/signup*` | nothing tenant-shaped before verification; re-submit **resumes** (never overwrites a pending password); verify needs the e-mailed token **and** the chosen password; 5 wrong passwords kill the link; unverified purged after 72 h |
| Abuse | `signup-signals.ts`, `signup-rate-limit.guard.ts` | per-IP + per-/24 + per-subject limits (env, per request); similar-e-mail / network-burst / device signals → **held**, never silently blocked; disposable-domain table editable via platform API; `SIGNUP_ENABLED`, `SIGNUP_REVIEW_ALL` switches |
| ToS / DPA | `legal/*`, `legal_document*`, `legal_acceptance` | immutable versions, SHA-256 of the exact text (trigger); acceptance = who/when/version/locale/hash/IP/UA, append-only; new version → `legalPending` → **administrative-only** routes 403 `LEGAL_ACCEPTANCE_REQUIRED` (clinical + break-glass continue); CSV export with formula guard; drafts refused in production |
| Provisioning | `modules/provisioning/provisioning.service.ts` | one transaction (tenant + platform scope): org, site, Free Core, config, policy, 7 roles, admin, acceptance, starter content v1, status `setup`; `testFaultAt` proves rollback at every step; duration → platform audit + `/v1/platform/signups/metrics` |
| Wizard | `modules/onboarding/*`, `/v1/onboarding` | steps account → profile → localization → regulatory, ordered, persisted; step 4 → `configured`; no stubs for later steps |
| Mail | `mail/*` | platform + tenant outbox, `FOR UPDATE SKIP LOCKED`, backoff, link scrubbed after delivery; transport `log` (dev) or `smtp` (nodemailer) |

## Tests — the two-tenant harness

```bash
pnpm --filter @ucms/api test
```

`test/support/global-setup.ts` resets `ucms_test` and applies migrations; each spec file
creates tenant A through **platform provisioning** (temporary password → change → MFA →
ToS/DPA) and tenant B through **public self sign-up** (form → e-mail → verify → MFA), then:

| Spec | Proves |
|---|---|
| `routes-registered.spec.ts` | every Fastify route is listed in `registry.ts` with a scope and permission — **unregistered endpoint or tenant handler without `@RequirePermission` = red build** (FR-CLD-003, BR-003) |
| `cross-tenant.spec.ts` | every tenant endpoint: as admin of A naming B's ids → nothing of B; anonymous → 401; low-privilege staff → 403 unless the role holds the permission; denials audited |
| `test/auth/auth.spec.ts` | WS-2 acceptance criteria end to end: lockout, generic errors, reset link single-use, MFA + recovery codes, admin MFA reset, session revocation, per-role limits, anti-escalation, last admin, break-glass, 429s |
| `test/configuration/config.spec.ts` | WS-3: conservative defaults, as-of reads, history + audit flag, schedule/cancel, back-dating refused, EXCLUDE violation at the DB, site override & fallback, non-Latin locale + zero-decimal currency, profile audit, site deactivation, site-scoped roles |
| `test/signup/signup.spec.ts` | WS-5 end to end (sign-up → verify → MFA → acceptance on record → wizard 1–4 → configured), token+password, resume/no duplicate, expiry + resend, purge, platform audit, disposable list live update, held/release/reject, network + device signals, sign-up rate limits, kill switch, metrics |
| `test/legal/legal.spec.ts` | versions public + hashed; future version inert; new version pauses admin routes only (doctor break-glass still works); acceptance per org, history + CSV; first-login acceptance for platform-provisioned clinics |
| `test/provisioning/provisioning.spec.ts` | fault injected at **every** provisioning step on the platform path and mid-verification on the sign-up path → nothing left, retry succeeds once; complete tenant contents |
| `test/onboarding/onboarding.spec.ts` | wizard order, permissions, idempotence, `configured` once, per-tenant |
| `test/auth/rate-limits.spec.ts` | login / reset / forgot / MFA limits each reach their threshold |
| `test/i18n/messages.spec.ts` | server catalog complete for every e-mail template; CLDR plural selection; English fallback |
| `rls.spec.ts` | as `ucms_app` directly: no context → 0 rows on every tenant table (G-2); A sees exactly A; WITH CHECK blocks cross-tenant writes; roles have no SUPERUSER/BYPASSRLS; every `organization_id` table is RLS ENABLED **and FORCED** (BR-031); platform-scope tables invisible without scope and under any tenant; platform audit / legal texts / acceptances append-only |

`pnpm check:tenant-rules` (root) is the static half: no session-level `SET`, no raw
queries outside `TenantDb`, no BYPASSRLS grants.

## Conventions

- **Tenant context is set in exactly one place:** `src/db/tenant-db.ts`. Services call
  `tenantDb.withTenant(tx => …)`; the transaction opens, `set_config('app.tenant_id', id, true)`
  runs, your queries run, commit. There is no way to query tenant data without it.
- **New clinic-data table** → `organization_id NOT NULL` + `SELECT app.enable_tenant_rls('t')`
  in the migration (see `db/migrations/README.md`). `rls.spec.ts` catches omissions.
- **New endpoint** → `@RequirePermission('x.y')` (or `@AuthenticatedOnly()`) on the handler AND an
  entry in `test/tenant-isolation/registry.ts` with the same permission. Default scope is
  `tenant`; `@Public()` / `@PlatformScope()` opt out consciously.
- **Denial audits inside a transaction that will throw** → `audit.recordDetached()`.
- **Explicit `@Inject(Token)` on every constructor parameter.** `tsx` and `vitest` use esbuild,
  which does not emit decorator metadata, so implicit injection by type would fail at runtime.
- **Migrations are plain SQL, forward-only, expand/contract.** No down migrations; rollback
  means redeploying the previous image (FR-CLD-008/009).
- **Logs never contain clinical data or patient identity** (NFR-013). Log ids and codes.
- **Platform data (no tenant yet, or across tenants)** → a table with `app.enable_platform_rls()`
  and access through `tenantDb.withPlatform()`. Never a tenant-column table without RLS.
- **Cross-tenant data backfills happen only inside a migration**, by lifting `FORCE ROW LEVEL
  SECURITY` for that transaction and restoring it (see 0004); never through the app role.
- **One transaction = one connection**: run queries in a transaction sequentially, never with
  `Promise.all` (pg@9 forbids overlapping queries on one client).

## Layout

```
db/
  bootstrap.sql            roles (NOSUPERUSER NOBYPASSRLS) — run once by a superuser
  migrations/0001_*.sql    schema + RLS; README with the expand/contract rules
src/
  config/env.ts            zod-validated env; refuses header resolver in production
  db/                      pool, drizzle schema mirror, migrate runner, TenantDb
  tenant/                  TenantContext (ALS), onRequest hook, scope guard, error filter
  modules/health           /health, /health/ready
  modules/organization     organization · site · entitlement · platform provisioning
  create-app.ts            builds the app (shared by main.ts and tests), records routes
test/
  support/                 env, global DB reset+migrate, harness with two tenants
  tenant-isolation/        registry + G-1/G-2 specs
```
