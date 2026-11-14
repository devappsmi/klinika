import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { singleTenant } from '../config/env.js';
import { AUTH_RULES, RateLimiter, resolveRule, type EnvRule } from './rate-limiter.js';

export const AUTH_RATE_LIMIT_KEY = 'ucms:auth-rate-limit';

export interface AuthRateLimitSpec {
  /** Bucket name so each endpoint's IP window is independent. */
  name: string;
  ip: EnvRule;
  /** Per-account key built from the body; undefined = IP only. */
  account?: { rule: EnvRule; keyOf: (body: Record<string, unknown>) => string | undefined };
}

export const AuthRateLimit = (spec: AuthRateLimitSpec) => SetMetadata(AUTH_RATE_LIMIT_KEY, spec);

const accountKey = (body: Record<string, unknown>) => {
  // A single-clinic server ignores the Clinic ID, so it must not buy a fresh bucket for the same account.
  const slug = singleTenant() ? '' : typeof body.organizationSlug === 'string' ? body.organizationSlug.toLowerCase() : '';
  const email = typeof body.email === 'string' ? body.email.toLowerCase().trim() : '';
  // No Clinic ID counted (a single-clinic server): the account is the e-mail alone, still limited per account.
  return email ? `acct:${slug || '-'}:${email}` : undefined;
};
const tokenKey = (field: string) => (body: Record<string, unknown>) => (typeof body[field] === 'string' ? `tok:${(body[field] as string).slice(0, 16)}` : undefined);

export const LOGIN_LIMITS: AuthRateLimitSpec = { name: 'login', ip: AUTH_RULES.loginIp, account: { rule: AUTH_RULES.loginAccount, keyOf: accountKey } };
export const MFA_LIMITS: AuthRateLimitSpec = { name: 'mfa', ip: AUTH_RULES.mfaIp, account: { rule: AUTH_RULES.mfaAccount, keyOf: tokenKey('mfaToken') } };
export const FORGOT_LIMITS: AuthRateLimitSpec = { name: 'forgot', ip: AUTH_RULES.forgotIp, account: { rule: AUTH_RULES.forgotAccount, keyOf: accountKey } };
export const RESET_LIMITS: AuthRateLimitSpec = { name: 'reset', ip: AUTH_RULES.resetIp };

/**
 * Per-IP AND per-account limiting on authentication endpoints (ticket 86ez01hp2).
 * Runs before the handler so a limited request never touches argon2 or the database.
 * 429 carries Retry-After; the body is identical whether or not the account exists.
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const spec = this.reflector.get<AuthRateLimitSpec | undefined>(AUTH_RATE_LIMIT_KEY, context.getHandler());
    if (!spec) return true;
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();

    // Rules resolve per request so thresholds follow env without a redeploy (and tests can tighten them).
    const decisions = [this.limiter.consume(`ip:${spec.name}:${req.ip}`, resolveRule(spec.ip))];
    const body = (req.body ?? {}) as Record<string, unknown>;
    const acct = spec.account?.keyOf(body);
    if (spec.account && acct) decisions.push(this.limiter.consume(`${spec.name}:${acct}`, resolveRule(spec.account.rule)));

    const blocked = decisions.find((d) => !d.allowed);
    if (blocked) {
      void reply.header('Retry-After', String(blocked.retryAfterSec));
      throw new HttpException({ code: 'RATE_LIMITED', message: 'Too many attempts. Try again later.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
