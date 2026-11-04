import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthRateLimit, AuthRateLimitGuard, type AuthRateLimitSpec } from '../auth/auth-rate-limit.guard.js';
import { AUTH_RULES } from '../auth/rate-limiter.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { getEnv, mfaEnabled } from '../config/env.js';
import { AllowIncompleteSetup } from '../tenant/allow-incomplete-setup.decorator.js';
import { PlatformScope, Public } from '../tenant/scope.decorator.js';
import { CurrentPlatformActor, PlatformAccess, type PlatformActor } from './platform-access.js';
import { PlatformAuthService, type PlatformLoginResult } from './platform-auth.service.js';
import { CreateStaffSchema, PlatformChangePasswordSchema, PlatformLoginSchema, PlatformMfaConfirmSchema, PlatformMfaSchema, UpdateStaffSchema } from './platform.dto.js';
import { PlatformStaffService } from './platform-staff.service.js';

type Staff = Extract<PlatformActor, { kind: 'staff' }>;
const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined, requestId: String(req.id) });
const staffKey = (b: Record<string, unknown>) => (typeof b.email === 'string' ? `acct:platform:${b.email.trim().toLowerCase()}` : undefined);
const tokenKey = (b: Record<string, unknown>) => (typeof b.mfaToken === 'string' ? `tok:${b.mfaToken.slice(0, 16)}` : undefined);
const LOGIN: AuthRateLimitSpec = { name: 'platform_login', ip: AUTH_RULES.loginIp, account: { rule: AUTH_RULES.loginAccount, keyOf: staffKey } };
const MFA: AuthRateLimitSpec = { name: 'platform_mfa', ip: AUTH_RULES.mfaIp, account: { rule: AUTH_RULES.mfaAccount, keyOf: tokenKey } };

/** Platform staff sign-in. A separate cookie from clinic sessions; SameSite=Strict. */
@Controller('v1/platform/auth')
@UseGuards(AuthRateLimitGuard)
export class PlatformAuthController {
  constructor(@Inject(PlatformAuthService) private readonly auth: PlatformAuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @AuthRateLimit(LOGIN)
  async login(@Body(new ZodValidationPipe(PlatformLoginSchema)) dto: z.infer<typeof PlatformLoginSchema>, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.finish(await this.auth.login(dto, meta(req)), reply);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  @AuthRateLimit(MFA)
  async verify(@Body(new ZodValidationPipe(PlatformMfaSchema)) dto: z.infer<typeof PlatformMfaSchema>, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.finish(await this.auth.verifyMfa(dto, meta(req)), reply);
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @AllowIncompleteSetup()
  @Get('me')
  me(@CurrentPlatformActor() actor: Staff) {
    return { id: actor.staffId, email: actor.email, displayName: actor.displayName, role: actor.role, mustChangePassword: actor.mustChangePassword, mfaEnrollmentRequired: mfaEnabled() && !actor.mfaEnrolled, mfaVerified: actor.mfaVerified || !mfaEnabled(), features: { mfa: mfaEnabled() } };
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @AllowIncompleteSetup()
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentPlatformActor() actor: Staff, @Res({ passthrough: true }) reply: FastifyReply) {
    await this.auth.logout(actor);
    void reply.clearCookie(getEnv().PLATFORM_SESSION_COOKIE_NAME, { path: '/' });
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @AllowIncompleteSetup()
  @Post('password/change')
  @HttpCode(204)
  async changePassword(@CurrentPlatformActor() actor: Staff, @Body(new ZodValidationPipe(PlatformChangePasswordSchema)) dto: z.infer<typeof PlatformChangePasswordSchema>) {
    await this.auth.changePassword(actor, dto);
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @AllowIncompleteSetup()
  @Post('mfa/enroll')
  @HttpCode(200)
  enroll(@CurrentPlatformActor() actor: Staff) {
    if (actor.mustChangePassword) throw new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change your password first' });
    return this.auth.startEnrollment(actor);
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true })
  @AllowIncompleteSetup()
  @Post('mfa/enroll/confirm')
  @HttpCode(204)
  async confirm(@CurrentPlatformActor() actor: Staff, @Body(new ZodValidationPipe(PlatformMfaConfirmSchema)) dto: z.infer<typeof PlatformMfaConfirmSchema>) {
    await this.auth.confirmEnrollment(actor, dto);
  }

  private finish(r: PlatformLoginResult, reply: FastifyReply) {
    if (r.kind === 'mfa_required') return { mfaRequired: true, mfaToken: r.mfaToken, expiresAt: r.expiresAt };
    const env = getEnv();
    void reply.setCookie(env.PLATFORM_SESSION_COOKIE_NAME, r.token, { path: '/', httpOnly: true, sameSite: 'strict', secure: env.NODE_ENV === 'production', expires: r.expiresAt });
    return { mfaRequired: false, mustChangePassword: r.mustChangePassword, mfaEnrollmentRequired: r.mfaEnrollmentRequired, expiresAt: r.expiresAt };
  }
}

/** Staff administration (admin only). POST also accepts the key — for the FIRST admin only. */
@Controller('v1/platform/staff')
export class PlatformStaffController {
  constructor(@Inject(PlatformStaffService) private readonly staff: PlatformStaffService) {}

  @PlatformScope()
  @PlatformAccess({ staffOnly: true, role: 'admin' })
  @Get()
  list() {
    return this.staff.list();
  }

  @PlatformScope()
  @PlatformAccess({ role: 'admin' })
  @Post()
  @HttpCode(201)
  create(@CurrentPlatformActor() actor: PlatformActor, @Body(new ZodValidationPipe(CreateStaffSchema)) dto: z.infer<typeof CreateStaffSchema>) {
    return this.staff.create(actor, dto);
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true, role: 'admin' })
  @Patch(':id')
  update(@CurrentPlatformActor() actor: Staff, @Param('id', new ZodValidationPipe(z.string().uuid())) id: string, @Body(new ZodValidationPipe(UpdateStaffSchema)) dto: z.infer<typeof UpdateStaffSchema>) {
    return this.staff.update(actor, id, dto);
  }

  @PlatformScope()
  @PlatformAccess({ staffOnly: true, role: 'admin' })
  @Post(':id/mfa/reset')
  @HttpCode(204)
  async resetMfa(@CurrentPlatformActor() actor: Staff, @Param('id', new ZodValidationPipe(z.string().uuid())) id: string) {
    await this.staff.resetMfa(actor, id);
  }
}
