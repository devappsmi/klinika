import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { dataExportEnabled, getEnv, mfaEnabled } from '../config/env.js';
import { TenantDb } from '../db/tenant-db.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthenticatedOnly } from '../authz/require-permission.decorator.js';
import { AllowIncompleteSetup } from '../tenant/allow-incomplete-setup.decorator.js';
import { Public } from '../tenant/scope.decorator.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { AuthRateLimit, AuthRateLimitGuard, FORGOT_LIMITS, LOGIN_LIMITS, MFA_LIMITS, RESET_LIMITS } from './auth-rate-limit.guard.js';
import {
  ChangePasswordSchema,
  ForgotPasswordSchema,
  LoginSchema,
  MfaConfirmSchema,
  MfaDisableSchema,
  MfaLoginSchema,
  ResetPasswordSchema,
  type ChangePasswordDto,
  type ForgotPasswordDto,
  type LoginDto,
  type MfaConfirmDto,
  type MfaDisableDto,
  type MfaLoginDto,
  type ResetPasswordDto,
} from './auth.dto.js';
import { AuthService, type LoginResult } from './auth.service.js';
import { SessionService } from './session.service.js';

function cookieOptions(expires: Date) {
  const env = getEnv();
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.NODE_ENV === 'production',
    expires,
  };
}

@Controller('v1/auth')
@UseGuards(AuthRateLimitGuard)
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // ---- sign in / out ---------------------------------------------------------

  @Public()
  @Post('login')
  @HttpCode(200)
  @AuthRateLimit(LOGIN_LIMITS)
  async login(@Body(new ZodValidationPipe(LoginSchema)) dto: LoginDto, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const result = await this.auth.login(dto, { ip: req.ip, userAgent: req.headers['user-agent'] });
    return this.finishLogin(result, reply);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  @AuthRateLimit(MFA_LIMITS)
  async mfaVerify(@Body(new ZodValidationPipe(MfaLoginSchema)) dto: MfaLoginDto, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const result = await this.auth.completeMfaLogin(dto, { ip: req.ip, userAgent: req.headers['user-agent'] });
    return this.finishLogin(result, reply);
  }

  @AuthenticatedOnly()
  @AllowIncompleteSetup()
  @Post('logout')
  @HttpCode(204)
  async logout(@Res({ passthrough: true }) reply: FastifyReply) {
    await this.auth.logout();
    void reply.clearCookie(getEnv().SESSION_COOKIE_NAME, { path: '/' });
  }

  @AuthenticatedOnly()
  @AllowIncompleteSetup()
  @Get('me')
  me() {
    const p = this.ctx.requirePrincipal();
    const { tenantId } = this.ctx.require();
    return {
      organizationId: tenantId,
      userId: p.userId,
      email: p.email,
      displayName: p.displayName,
      roles: p.roleKeys,
      permissions: [...p.permissions].sort(),
      siteIds: p.siteIds,
      mfaVerified: p.mfaVerified,
      mustChangePassword: p.mustChangePassword,
      mfaEnrollmentRequired: p.mfaEnrollmentRequired,
      breakGlassActive: Boolean(p.breakGlassId),
      // Features switched on or off for this server (the UI hides what is off).
      features: { dataExport: dataExportEnabled(), mfa: mfaEnabled() },
      legalPending: p.legalPending,
      organizationStatus: p.organizationStatus,
    };
  }

  // ---- passwords -------------------------------------------------------------

  @Public()
  @Post('password/forgot')
  @HttpCode(202)
  @AuthRateLimit(FORGOT_LIMITS)
  async forgot(@Body(new ZodValidationPipe(ForgotPasswordSchema)) dto: ForgotPasswordDto) {
    await this.auth.forgotPassword(dto);
    return { message: 'If the account exists, a reset link has been sent.' };
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  @AuthRateLimit(RESET_LIMITS)
  async reset(@Body(new ZodValidationPipe(ResetPasswordSchema)) dto: ResetPasswordDto) {
    await this.auth.resetPassword(dto);
  }

  @AuthenticatedOnly()
  @AllowIncompleteSetup()
  @Post('password/change')
  @HttpCode(204)
  async change(@Body(new ZodValidationPipe(ChangePasswordSchema)) dto: ChangePasswordDto) {
    await this.auth.changePassword(dto);
  }

  // ---- MFA (own account) -----------------------------------------------------

  @AuthenticatedOnly()
  @AllowIncompleteSetup()
  @Post('mfa/enroll')
  @HttpCode(200)
  enroll() {
    return this.auth.startMfaEnrollment();
  }

  @AuthenticatedOnly()
  @AllowIncompleteSetup()
  @Post('mfa/enroll/confirm')
  @HttpCode(200)
  confirm(@Body(new ZodValidationPipe(MfaConfirmSchema)) dto: MfaConfirmDto) {
    return this.auth.confirmMfaEnrollment(dto);
  }

  @AuthenticatedOnly()
  @Post('mfa/disable')
  @HttpCode(204)
  async disable(@Body(new ZodValidationPipe(MfaDisableSchema)) dto: MfaDisableDto) {
    await this.auth.disableMfa(dto);
  }

  @AuthenticatedOnly()
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  recovery(@Body(new ZodValidationPipe(MfaConfirmSchema)) dto: MfaConfirmDto) {
    return this.auth.regenerateRecoveryCodes(dto);
  }

  // ---- own sessions ----------------------------------------------------------

  @AuthenticatedOnly()
  @Get('sessions')
  listSessions() {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant((tx) => this.sessions.listActiveForUser(tx, p.userId));
  }

  @AuthenticatedOnly()
  @Delete('sessions/:id')
  @HttpCode(204)
  async revokeOwn(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string) {
    const p = this.ctx.requirePrincipal();
    await this.db.withTenant(async (tx) => {
      const mine = (await this.sessions.listActiveForUser(tx, p.userId)).some((s) => s.id === id);
      if (mine && (await this.sessions.revoke(tx, id, p.userId, 'revoked_by_owner'))) {
        await this.audit.record(tx, { action: 'auth.session.revoked', category: 'auth', resourceType: 'session', resourceId: id });
      }
    });
  }

  private finishLogin(result: LoginResult, reply: FastifyReply) {
    if (result.kind === 'mfa_required') return { mfaRequired: true, mfaToken: result.mfaToken, expiresAt: result.expiresAt };
    void reply.setCookie(getEnv().SESSION_COOKIE_NAME, result.token, cookieOptions(result.expiresAt));
    return { mfaRequired: false, mustChangePassword: result.mustChangePassword, mfaEnrollmentRequired: result.mfaEnrollmentRequired, expiresAt: result.expiresAt };
  }
}
