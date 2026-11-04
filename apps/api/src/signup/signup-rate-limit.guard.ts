import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { RateLimiter, ruleFromEnv, type EnvRule } from '../auth/rate-limiter.js';
import { networkPrefix } from './signup-signals.js';

export const SIGNUP_RATE_LIMIT_KEY = 'ucms:signup-rate-limit';

export interface SignupRateLimitSpec {
  name: string;
  ip: EnvRule;
  /** Per network block (/24 IPv4, /48 IPv6) — one host-hopping script is still one block (hpm AC-1). */
  net?: EnvRule;
  /** Per subject taken from the body (e-mail, token prefix). */
  key?: EnvRule & { of: (body: Record<string, unknown>) => string | undefined };
}

export const SignupRateLimit = (spec: SignupRateLimitSpec) => SetMetadata(SIGNUP_RATE_LIMIT_KEY, spec);

const H = 3_600_000;
export const SIGNUP_LIMITS: SignupRateLimitSpec = {
  name: 'signup',
  ip: { env: 'SIGNUP_RL_IP', fallback: { limit: 5, windowMs: H } },
  net: { env: 'SIGNUP_RL_NET', fallback: { limit: 20, windowMs: H } },
  // Per address: re-submits resume a waiting request, and without e-mail confirmation they carry its password.
  key: { env: 'SIGNUP_RL_EMAIL', fallback: { limit: 10, windowMs: H }, of: (b) => (typeof b.email === 'string' ? `email:${b.email.trim().toLowerCase()}` : undefined) },
};
export const RESEND_LIMITS: SignupRateLimitSpec = {
  name: 'signup_resend',
  ip: { env: 'SIGNUP_RL_RESEND_IP', fallback: { limit: 10, windowMs: H } },
  net: { env: 'SIGNUP_RL_RESEND_NET', fallback: { limit: 40, windowMs: H } },
  key: { env: 'SIGNUP_RL_RESEND_EMAIL', fallback: { limit: 5, windowMs: H }, of: (b) => (typeof b.email === 'string' ? `email:${b.email.trim().toLowerCase()}` : undefined) },
};
export const VERIFY_LIMITS: SignupRateLimitSpec = {
  name: 'signup_verify',
  ip: { env: 'SIGNUP_RL_VERIFY_IP', fallback: { limit: 30, windowMs: H } },
  key: { env: 'SIGNUP_RL_VERIFY_TOKEN', fallback: { limit: 10, windowMs: 15 * 60_000 }, of: (b) => (typeof b.token === 'string' ? `tok:${b.token.slice(0, 16)}` : undefined) },
};

/**
 * Sign-up limiter: per IP, per network block and per subject. Thresholds are read from env
 * on every request (SIGNUP_RL_*, e.g. "5/1h") so an operator can tighten them during an
 * abuse wave with a restart, not a deploy. Same in-process store as the auth limiter;
 * WS-8 moves it to PostgreSQL for multi-replica accuracy.
 */
@Injectable()
export class SignupRateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const spec = this.reflector.get<SignupRateLimitSpec | undefined>(SIGNUP_RATE_LIMIT_KEY, context.getHandler());
    if (!spec) return true;
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    const decisions = [this.limiter.consume(`ip:${spec.name}:${req.ip}`, ruleFromEnv(spec.ip.env, spec.ip.fallback))];
    const net = networkPrefix(req.ip);
    if (spec.net && net) decisions.push(this.limiter.consume(`net:${spec.name}:${net}`, ruleFromEnv(spec.net.env, spec.net.fallback)));
    const subject = spec.key?.of((req.body ?? {}) as Record<string, unknown>);
    if (spec.key && subject) decisions.push(this.limiter.consume(`${spec.name}:${subject}`, ruleFromEnv(spec.key.env, spec.key.fallback)));
    const blocked = decisions.find((d) => !d.allowed);
    if (blocked) {
      void reply.header('Retry-After', String(blocked.retryAfterSec));
      throw new HttpException({ code: 'RATE_LIMITED', message: 'Too many attempts. Try again later.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
