-- ============================================================================
-- UCMS — one-time bootstrap. Run ONCE per PostgreSQL server as a superuser.
--   pnpm db:bootstrap        (reads BOOTSTRAP_DATABASE_URL and the role passwords)
--
-- Creates two roles and the databases. This is the only place SUPERUSER is ever
-- involved, and it is never used by the application.
--
-- BR-031: the application role has NOSUPERUSER and NOBYPASSRLS. Both are what
-- would silently disable every RLS policy. The test harness asserts this against
-- pg_roles on every run.
-- ============================================================================

-- Passwords are substituted by apps/api/src/db/bootstrap.ts from the URLs in .env.
-- Placeholders: :'migrator_password'  :'app_password'

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ucms_migrator') THEN
    CREATE ROLE ucms_migrator LOGIN PASSWORD :'migrator_password'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ucms_app') THEN
    CREATE ROLE ucms_app LOGIN PASSWORD :'app_password'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

-- Keep passwords in sync with .env on re-run (idempotent bootstrap).
ALTER ROLE ucms_migrator PASSWORD :'migrator_password';
ALTER ROLE ucms_app      PASSWORD :'app_password';

-- Defensive: even if someone granted these later, strip them here.
ALTER ROLE ucms_app NOSUPERUSER NOBYPASSRLS;
ALTER ROLE ucms_migrator NOSUPERUSER NOBYPASSRLS;
