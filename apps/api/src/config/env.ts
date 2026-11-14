import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

/**
 * Loads .env from the repo root (preferred) or apps/api, then validates.
 * Validation is strict on purpose: a misconfigured tenant resolver in production
 * is a data-leak vector, so we refuse to boot rather than guess (EX-025).
 */
function loadDotenvFiles(): void {
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(process.cwd(), 'apps/api/.env'),
  ];
  for (const file of candidates) {
    if (existsSync(file)) {
      loadDotenv({ path: file, override: false });
      break;
    }
  }
}

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(3001),
    API_HOST: z.string().default('0.0.0.0'),
    WEB_ORIGIN: z.string().url().default('http://localhost:3000'),

    DATABASE_URL: z.string().url(),
    MIGRATOR_DATABASE_URL: z.string().url(),
    BOOTSTRAP_DATABASE_URL: z.string().url().optional(),
    TEST_DATABASE_URL: z.string().url().optional(),
    TEST_MIGRATOR_DATABASE_URL: z.string().url().optional(),

    /** Session cookie name. */
    SESSION_COOKIE_NAME: z.string().min(1).default('ucms_session'),

    /**
     * 32-byte base64 key for secrets at rest (TOTP seeds). Generate with
     * `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
     * Required in production; a fixed DEV key is used otherwise so tests are reproducible.
     */
    APP_ENCRYPTION_KEY: z.string().default('ZGV2LW9ubHkta2V5LXVjbXMtMDEyMzQ1Njc4OWFiY2Q='),

    /** Breached-password check against HIBP range API ('on' | 'off'). Default off outside production. */
    HIBP_CHECK: z.enum(['on', 'off']).default('off'),

    /**
     * Shared secret for platform AUTOMATION (provisioning API, metrics) and for bootstrapping
     * the first platform admin. Human decisions require a named staff session instead.
     */
    PLATFORM_API_KEY: z.string().min(16).optional(),
    /** Cookie for platform staff sessions — distinct from the clinic session cookie. */
    PLATFORM_SESSION_COOKIE_NAME: z.string().min(1).default('ucms_platform'),

    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    /** 'json' (one object per line, for log shipping) or 'pretty'. Default: pretty in development. */
    LOG_FORMAT: z.enum(['json', 'pretty']).optional(),

    // ---- WS-5 sign-up ---------------------------------------------------------
    /** Kill switch for public sign-up (abuse response without a deploy). */
    SIGNUP_ENABLED: z.enum(['on', 'off']).default('on'),
    /**
     * 'off' = a sign-up is provisioned at once, without the confirmation e-mail — for a
     * development server without e-mail delivery (PO, 26 Oct 2026). The abuse checks still
     * run (a suspicious sign-up is held for review). Never 'off' on a server open to the public.
     */
    SIGNUP_EMAIL_VERIFICATION: z.enum(['on', 'off']).default('on'),
    /**
     * Whether ToS/DPA versions flagged as draft may be accepted. Defaults to 'off' in
     * production, so sign-up refuses (503 LEGAL_NOT_READY) until Legal publishes real text.
     */
    LEGAL_ALLOW_DRAFT: z.enum(['on', 'off']).optional(),

    // ---- features switched off by decision ------------------------------------------
    /**
     * Full data export (FR-PLT-015). 'off' by default since 26 Oct 2026 (PO decision: the
     * feature is withheld for now); the code and its tests stay, so it returns with 'on'.
     */
    DATA_EXPORT: z.enum(['on', 'off']).default('off'),
    /**
     * Two-factor sign-in (TOTP) for clinic users and platform staff. 'off' (PO decision,
     * 4 Nov 2026, development server): nobody is asked for a code or made to enrol, and the UI
     * hides MFA. Stored secrets and role settings stay untouched, so 'on' restores everything.
     */
    MFA: z.enum(['on', 'off']).default('on'),
    /**
     * 'multi' (app default): many clinics on one server — public sign-up, a Clinic ID at sign-in,
     * the platform console. 'single' (PO decision, 14 Nov 2026; the development VPS kit sets it):
     * the server is ONE clinic. The first person to open it sets that clinic up (the sign-up form,
     * called "set up your clinic"); after that sign-up is closed (409 SETUP_COMPLETE), sign-in
     * needs no Clinic ID, and the platform console (/v1/platform/*) answers 404 FEATURE_OFF.
     * The database is the same in both modes: organization_id and row-level security stay.
     */
    TENANCY: z.enum(['multi', 'single']).default('multi'),

    // ---- WS-5 e-mail delivery -------------------------------------------------
    /** 'log' writes e-mails to the log (development); 'smtp' delivers via SMTP_URL. */
    MAIL_TRANSPORT: z.enum(['log', 'smtp']).default('log'),
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('UCMS <no-reply@ucms.local>'),
    /** Outbox polling interval; 0 disables the in-process dispatcher (tests, or a separate worker). */
    MAIL_POLL_SECONDS: z.coerce.number().int().min(0).default(10),
    /** Sign-up cleanup / maintenance interval; 0 disables. */
    MAINTENANCE_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(300),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.APP_ENCRYPTION_KEY === 'ZGV2LW9ubHkta2V5LXVjbXMtMDEyMzQ1Njc4OWFiY2Q=') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['APP_ENCRYPTION_KEY'], message: 'APP_ENCRYPTION_KEY must be set to a unique 32-byte key in production.' });
    }
    if (Buffer.from(env.APP_ENCRYPTION_KEY, 'base64').length !== 32) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['APP_ENCRYPTION_KEY'], message: 'APP_ENCRYPTION_KEY must decode to exactly 32 bytes.' });
    }
    if (env.MAIL_TRANSPORT === 'smtp' && !env.SMTP_URL) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['SMTP_URL'], message: 'SMTP_URL is required when MAIL_TRANSPORT=smtp.' });
    }
    if (env.NODE_ENV === 'production' && !env.PLATFORM_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['PLATFORM_API_KEY'],
        message: 'PLATFORM_API_KEY is required in production.',
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | undefined;

export function getEnv(): Env {
  if (cached) return cached;
  loadDotenvFiles();
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment:\n${lines.join('\n')}`);
  }
  cached = parsed.data;
  return cached;
}

/** Test helper — forces re-validation after mutating process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}

/** Whether the full data export is offered (DATA_EXPORT). */
export function dataExportEnabled(env: Env = getEnv()): boolean {
  return env.DATA_EXPORT === 'on';
}

/** Whether this server is a single clinic (TENANCY=single). */
export function singleTenant(env: Env = getEnv()): boolean {
  return env.TENANCY === 'single';
}

/** Whether two-factor sign-in is in force (MFA). */
export function mfaEnabled(env: Env = getEnv()): boolean {
  return env.MFA === 'on';
}

/** Draft legal texts are acceptable everywhere except production unless explicitly enabled. */
export function legalDraftsAllowed(env: Env = getEnv()): boolean {
  if (env.LEGAL_ALLOW_DRAFT) return env.LEGAL_ALLOW_DRAFT === 'on';
  return env.NODE_ENV !== 'production';
}

/**
 * Numeric tunables read at call time (not cached) so operators can change them by
 * restarting with new env, and tests can tighten them per case. Invalid → fallback.
 */
export function tunable(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
