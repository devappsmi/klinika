-- ============================================================================
-- 0005 — Platform staff accounts (WS-5 follow-up · ticket hpm AC-5 "System Admin")
--
-- Until now every platform operation authenticated with one shared PLATFORM_API_KEY, so a
-- review decision could only be attributed to "whoever typed a name". Human platform work
-- (reviewing held sign-ups, editing the disposable-domain list, publishing legal texts,
-- managing staff) now requires a named staff account with mandatory TOTP MFA. The key
-- remains for automation (provisioning API, metrics) and for bootstrapping the FIRST admin.
--
-- All three tables are PLATFORM scope (migration 0004): invisible to any tenant transaction.
-- Expand-only (BR-033).
-- ============================================================================

CREATE TABLE platform_user (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                      text NOT NULL UNIQUE CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  display_name               text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  role                       text NOT NULL CHECK (role IN ('admin','reviewer')),
  status                     text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  password_hash              text NOT NULL,
  must_change_password       boolean NOT NULL DEFAULT true,
  password_changed_at        timestamptz NOT NULL DEFAULT now(),
  failed_login_count         int NOT NULL DEFAULT 0,
  failed_login_window_start  timestamptz,
  locked_until               timestamptz,
  mfa_enabled                boolean NOT NULL DEFAULT false,
  mfa_secret_enc             text,
  mfa_pending_secret_enc     text,
  mfa_enrolled_at            timestamptz,
  last_login_at              timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  created_by                 text,
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER platform_user_touch BEFORE UPDATE ON platform_user FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
SELECT app.enable_platform_rls('platform_user');

CREATE TABLE platform_session (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES platform_user(id) ON DELETE CASCADE,
  token_hash           text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  mfa_verified         boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  revoke_reason        text,
  ip                   inet,
  user_agent           text
);
CREATE INDEX platform_session_user_idx ON platform_session (user_id) WHERE revoked_at IS NULL;
SELECT app.enable_platform_rls('platform_session');

CREATE TABLE platform_auth_token (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES platform_user(id) ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('mfa_challenge')),
  token_hash  text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_auth_token_user_idx ON platform_auth_token (user_id, purpose);
SELECT app.enable_platform_rls('platform_auth_token');

-- Decisions are attributed to a person, not to a typed label.
ALTER TABLE platform_audit_event ADD COLUMN IF NOT EXISTS actor_platform_user_id uuid;
CREATE INDEX IF NOT EXISTS platform_audit_event_actor_idx ON platform_audit_event (actor_platform_user_id, occurred_at DESC) WHERE actor_platform_user_id IS NOT NULL;
