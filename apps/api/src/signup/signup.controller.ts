import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { getEnv } from '../config/env.js';
import { PlatformScope, Public } from '../tenant/scope.decorator.js';
import { CurrentPlatformActor, PlatformAccess, type PlatformActor } from '../platform/platform-access.js';
import { DisposableDomainsSchema, ListSignupsSchema, ResendSchema, ReviewSchema, SignupSchema, VerifySchema, type DisposableDomainsDto, type ResendDto, type ReviewDto, type SignupDto, type VerifyDto } from './signup.dto.js';
import { RESEND_LIMITS, SIGNUP_LIMITS, SignupRateLimit, SignupRateLimitGuard, VERIFY_LIMITS } from './signup-rate-limit.guard.js';
import { SignupService, type VerifyResult } from './signup.service.js';

const metaOf = (req: FastifyRequest) => ({ ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined, requestId: String(req.id) });

@Controller('v1/signup')
@UseGuards(SignupRateLimitGuard)
export class SignupController {
  constructor(@Inject(SignupService) private readonly svc: SignupService) {}

  @Public()
  @Get('config')
  config() {
    return this.svc.publicConfig();
  }

  /**
   * 202 verification_sent · with SIGNUP_EMAIL_VERIFICATION=off: 201 provisioned (+ session
   * cookie) or 202 held for review — the same outcomes as /verify.
   */
  @Public()
  @Post()
  @HttpCode(202)
  @SignupRateLimit(SIGNUP_LIMITS)
  async signup(@Body(new ZodValidationPipe(SignupSchema)) dto: SignupDto, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const r = await this.svc.signup(dto, metaOf(req));
    if (r.status !== 'provisioned') return r;
    return this.provisioned(r, reply);
  }

  @Public()
  @Post('resend')
  @HttpCode(202)
  @SignupRateLimit(RESEND_LIMITS)
  resend(@Body(new ZodValidationPipe(ResendSchema)) dto: ResendDto, @Req() req: FastifyRequest) {
    return this.svc.resend(dto.email, metaOf(req));
  }

  /** 201 provisioned (+ session cookie) · 202 held for review · 200 already provisioned. */
  @Public()
  @Post('verify')
  @SignupRateLimit(VERIFY_LIMITS)
  async verify(@Body(new ZodValidationPipe(VerifySchema)) dto: VerifyDto, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const r = await this.svc.verify(dto, metaOf(req));
    if (r.status === 'held') {
      void reply.status(202);
      return { status: 'held' };
    }
    return this.provisioned(r, reply);
  }

  /** Signed in (session cookie, 201) when provisioned now; 200 when it already was. */
  private provisioned(r: Extract<VerifyResult, { status: 'provisioned' }>, reply: FastifyReply) {
    if (r.session) {
      const env = getEnv();
      void reply.setCookie(env.SESSION_COOKIE_NAME, r.session.token, { path: '/', httpOnly: true, sameSite: 'lax', secure: env.NODE_ENV === 'production', expires: r.session.expiresAt });
      void reply.status(201);
    } else void reply.status(200);
    return { status: 'provisioned', organizationSlug: r.organizationSlug, signedIn: Boolean(r.session), alreadyDone: Boolean(r.alreadyDone) };
  }
}

/** System Admin review of held sign-ups + operations (hpm AC-4/5/6). */
@Controller('v1/platform/signups')
export class PlatformSignupController {
  constructor(@Inject(SignupService) private readonly svc: SignupService) {}

  @PlatformScope()
  @Get()
  list(@Query(new ZodValidationPipe(ListSignupsSchema)) q: z.infer<typeof ListSignupsSchema>) {
    return this.svc.list(q);
  }

  @PlatformScope()
  @Get('metrics')
  metrics() {
    return this.svc.metrics();
  }

  /** Review decisions are a person's call: named staff only (any role). */
  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @Post(':id/release')
  @HttpCode(200)
  release(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string, @Body(new ZodValidationPipe(ReviewSchema)) dto: ReviewDto, @Req() req: FastifyRequest, @CurrentPlatformActor() actor: PlatformActor) {
    return this.svc.release(id, dto, actor, metaOf(req));
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string, @Body(new ZodValidationPipe(ReviewSchema)) dto: ReviewDto, @Req() req: FastifyRequest, @CurrentPlatformActor() actor: PlatformActor) {
    return this.svc.reject(id, dto, actor, metaOf(req));
  }

  @PlatformScope()
  @Post('maintenance')
  @HttpCode(200)
  maintenance() {
    return this.svc.runMaintenance();
  }
}

@Controller('v1/platform/disposable-domains')
export class PlatformDisposableDomainController {
  constructor(@Inject(SignupService) private readonly svc: SignupService) {}

  @PlatformScope()
  @Get()
  list() {
    return this.svc.listDisposable();
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @Post()
  @HttpCode(200)
  add(@Body(new ZodValidationPipe(DisposableDomainsSchema)) dto: DisposableDomainsDto, @Req() req: FastifyRequest, @CurrentPlatformActor() actor: PlatformActor) {
    return this.svc.addDisposable(dto, actor, metaOf(req));
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @Delete(':domain')
  remove(@Param('domain', new ZodValidationPipe(z.string().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/))) domain: string, @Req() req: FastifyRequest, @CurrentPlatformActor() actor: PlatformActor) {
    return this.svc.removeDisposable(domain, actor, metaOf(req));
  }
}
