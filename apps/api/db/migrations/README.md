# Migrations — rules of the road (FR-CLD-009 · BR-033)

Plain SQL, numbered, forward-only. Each file runs **once**, inside **one transaction**,
as `ucms_migrator`. Applied files are recorded in `schema_migrations`; a file whose
checksum changes after it was applied **fails the run** — edit by adding a new file.

## Why no "down" migrations

In the cloud a migration hits every tenant in a single event. A rollback that drops a
column destroys data for all of them. Instead every change is **expand/contract**, and
the application version N must keep working against the schema from N+1:

| Release | Step | Example |
|---|---|---|
| N+1 | **Expand** — add the new thing, nullable or defaulted | `ALTER TABLE x ADD COLUMN new_col text` |
| N+1 | **Dual-write** in application code | write old + new |
| N+2 | **Backfill** in batches (a worker job, not a migration) | `UPDATE … WHERE new_col IS NULL LIMIT 1000` |
| N+2 | **Read new** | app reads `new_col` only |
| N+3 | **Contract** — drop the old thing | `ALTER TABLE x DROP COLUMN old_col` |

Deploy rollback (FR-CLD-008) therefore means **redeploying the previous container
image**, never undoing SQL. CI runs the previous image against the new schema to prove
the compatibility (ticket `86ez01hpe`).

## Checklist for every new clinic-data table

```sql
CREATE TABLE thing (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id),
  site_id          uuid REFERENCES site(id),          -- when the data belongs to a site
  ...
);
CREATE INDEX thing_org_idx ON thing (organization_id);
SELECT app.enable_tenant_rls('thing');                -- ENABLE + FORCE + policy
```

Forget the last line and `test/tenant-isolation/rls.spec.ts` fails the build.

## Forbidden

- `SET app.tenant_id` (session-level). Only `set_config('app.tenant_id', $1, true)`.
- Granting `SUPERUSER` or `BYPASSRLS` to any role the application uses.
- Locks that block writes for longer than a few seconds on a hot table — use
  `CREATE INDEX CONCURRENTLY` (in its own file, see `-- no-transaction` marker below).

## Markers

A file whose first line is `-- no-transaction` runs outside a transaction (needed for
`CREATE INDEX CONCURRENTLY`). Keep such files to the single statement that needs it.

## Shared reference data (not clinic data)

`system_code_system` / `system_code` (0014) hold the code sets bundled with UCMS: no
`organization_id`, no RLS, **read-only** for `ucms_app` (the migration revokes the default
write grants). Their rows are not written by migrations but by `src/db/codesets.ts`, which
`pnpm db:migrate` runs after the migrations from `db/codesets/manifest.json`. A released
set@version is never rewritten: ship a new version entry instead.
