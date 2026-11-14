/**
 * Runs in every test worker before imports. Points the API at the TEST database and
 * forces the header resolver so the harness can impersonate tenants.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';

for (const f of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
  if (existsSync(f)) {
    loadDotenv({ path: f, override: false });
    break;
  }
}

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'warn';
// The whole harness comes from 127.0.0.1: lift per-IP windows so per-ACCOUNT limits are what the
// rate-limit tests exercise. Production defaults live in src/auth/rate-limiter.ts.
process.env.AUTH_RL_LOGIN_IP = process.env.AUTH_RL_LOGIN_IP ?? '100000/1m';
process.env.AUTH_RL_MFA_IP = process.env.AUTH_RL_MFA_IP ?? '100000/1m';
process.env.AUTH_RL_FORGOT_IP = process.env.AUTH_RL_FORGOT_IP ?? '100000/1h';
process.env.AUTH_RL_RESET_IP = process.env.AUTH_RL_RESET_IP ?? '100000/1h';
process.env.PLATFORM_API_KEY = process.env.PLATFORM_API_KEY ?? 'test-platform-key-0123456789';
// The full data export is off by default (PO, 26 Oct); its tests keep it working. The
// switched-off behaviour is tested in test/export/data-export.spec.ts.
process.env.DATA_EXPORT = 'on';
// The suite runs the multi-clinic server (the app default); a developer's .env may say TENANCY=single (the VPS
// kit does). The single-clinic cases switch it per test (test/single-tenant).
process.env.TENANCY = 'multi';
// WS-5: the harness signs a tenant up from 127.0.0.1 in every spec file. Lift the sign-up
// limits and abuse thresholds globally; signup.spec.ts tightens them per test case.
process.env.SIGNUP_RL_IP = process.env.SIGNUP_RL_IP ?? '100000/1h';
process.env.SIGNUP_RL_NET = process.env.SIGNUP_RL_NET ?? '100000/1h';
process.env.SIGNUP_RL_VERIFY_IP = process.env.SIGNUP_RL_VERIFY_IP ?? '100000/1h';
process.env.SIGNUP_RL_RESEND_IP = process.env.SIGNUP_RL_RESEND_IP ?? '100000/1h';
process.env.SIGNUP_RL_RESEND_NET = process.env.SIGNUP_RL_RESEND_NET ?? '100000/1h';
process.env.SIGNUP_NETWORK_BURST_THRESHOLD = process.env.SIGNUP_NETWORK_BURST_THRESHOLD ?? '1000000';
process.env.SIGNUP_SIMILAR_EMAIL_THRESHOLD = process.env.SIGNUP_SIMILAR_EMAIL_THRESHOLD ?? '1000000';
process.env.SIGNUP_FINGERPRINT_THRESHOLD = process.env.SIGNUP_FINGERPRINT_THRESHOLD ?? '1000000';
process.env.SIGNUP_RESEND_COOLDOWN_SECONDS = process.env.SIGNUP_RESEND_COOLDOWN_SECONDS ?? '0';
// Background loops off: tests drive the dispatcher and maintenance explicitly.
process.env.MAIL_TRANSPORT = 'log';
process.env.MAIL_POLL_SECONDS = '0';
process.env.MAINTENANCE_INTERVAL_SECONDS = '0';

const testUrl = process.env.TEST_DATABASE_URL;
const testMigratorUrl = process.env.TEST_MIGRATOR_DATABASE_URL;
if (!testUrl || !testMigratorUrl) {
  throw new Error('TEST_DATABASE_URL and TEST_MIGRATOR_DATABASE_URL must be set (see .env.example)');
}
process.env.DATABASE_URL = testUrl;
process.env.MIGRATOR_DATABASE_URL = testMigratorUrl;
