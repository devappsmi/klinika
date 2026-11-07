import { Injectable, Logger } from '@nestjs/common';

export interface RateLimitRule {
  /** Max events per window. */
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Sliding-window rate limiter, in-process (ticket 86ez01hp2).
 *
 * Keys are chosen by the caller: `ip:<addr>` catches spraying, `acct:<org>:<email>` catches
 * targeting — both are applied to every auth endpoint. Thresholds come from env so they can
 * change without a deploy (`AUTH_RL_*`). WS-8 moves the store to PostgreSQL so limits hold
 * across replicas; the interface stays the same.
 *
 * Exceeding a limit emits a structured `auth.rate_limited` event WS-7 can alert on.
 */
/** Upper bound on tracked keys (~a few MB at most). */
const MAX_KEYS = 50_000;

@Injectable()
export class RateLimiter {
  private readonly log = new Logger('ratelimit');
  private readonly hits = new Map<string, number[]>();
  private lastSweep = Date.now();

  consume(key: string, rule: RateLimitRule, now = Date.now()): RateLimitDecision {
    this.sweep(now);
    const windowStart = now - rule.windowMs;
    // Keys come from request bodies (slug + e-mail, token prefix): cap how many are kept, so a
    // spray of random values cannot grow memory without bound. The oldest key goes first.
    if (!this.hits.has(key) && this.hits.size >= MAX_KEYS) this.hits.delete(this.hits.keys().next().value!);
    const arr = (this.hits.get(key) ?? []).filter((t) => t > windowStart);
    if (arr.length >= rule.limit) {
      this.hits.set(key, arr);
      const retryAfterSec = Math.max(1, Math.ceil((arr[0]! + rule.windowMs - now) / 1000));
      this.log.warn({ event: 'auth.rate_limited', keyType: key.split(':')[0], retryAfterSec }, 'Rate limit exceeded');
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    arr.push(now);
    this.hits.set(key, arr);
    return { allowed: true, remaining: rule.limit - arr.length, retryAfterSec: 0 };
  }

  /** Forget a key (e.g. after a successful login the per-account counter resets). */
  reset(key: string): void {
    this.hits.delete(key);
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    const horizon = now - 60 * 60_000;
    for (const [k, arr] of this.hits) {
      const kept = arr.filter((t) => t > horizon);
      if (kept.length === 0) this.hits.delete(k);
      else this.hits.set(k, kept);
    }
  }
}

export function ruleFromEnv(name: string, fallback: RateLimitRule): RateLimitRule {
  const raw = process.env[name];
  if (!raw) return fallback;
  const m = /^(\d+)\/(\d+)(s|m|h)$/.exec(raw.trim());
  if (!m) return fallback;
  const unit = { s: 1000, m: 60_000, h: 3_600_000 }[m[3] as 's' | 'm' | 'h'];
  return { limit: Number(m[1]), windowMs: Number(m[2]) * unit };
}

/** An env-overridable rule, resolved on every request (e.g. AUTH_RL_LOGIN_IP=30/1m). */
export interface EnvRule {
  env: string;
  fallback: RateLimitRule;
}

export function resolveRule(r: EnvRule): RateLimitRule {
  return ruleFromEnv(r.env, r.fallback);
}

/** Defaults; each can be overridden without a deploy, e.g. AUTH_RL_LOGIN_IP=30/1m. */
export const AUTH_RULES = {
  loginIp: { env: 'AUTH_RL_LOGIN_IP', fallback: { limit: 30, windowMs: 60_000 } },
  loginAccount: { env: 'AUTH_RL_LOGIN_ACCOUNT', fallback: { limit: 10, windowMs: 15 * 60_000 } },
  mfaIp: { env: 'AUTH_RL_MFA_IP', fallback: { limit: 30, windowMs: 60_000 } },
  mfaAccount: { env: 'AUTH_RL_MFA_ACCOUNT', fallback: { limit: 8, windowMs: 15 * 60_000 } },
  forgotIp: { env: 'AUTH_RL_FORGOT_IP', fallback: { limit: 10, windowMs: 60 * 60_000 } },
  forgotAccount: { env: 'AUTH_RL_FORGOT_ACCOUNT', fallback: { limit: 3, windowMs: 60 * 60_000 } },
  resetIp: { env: 'AUTH_RL_RESET_IP', fallback: { limit: 20, windowMs: 60 * 60_000 } },
} satisfies Record<string, EnvRule>;
