import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AuditService } from '../audit/audit.service.js';
import { ROUTE_PERMISSION_KEY } from '../authz/require-permission.decorator.js';
import { PRIVILEGED_PERMISSIONS, type Permission } from '../authz/permissions.js';
import { ALLOW_PENDING_LEGAL_KEY } from './allow-pending-legal.decorator.js';
import { PlatformAuditService } from '../audit/platform-audit.service.js';
import { TenantDb } from '../db/tenant-db.js';
import { PLATFORM_ACCESS_KEY, type PlatformAccessSpec, type PlatformActor } from '../platform/platform-access.js';
import { PlatformSessionService } from '../platform/platform-session.service.js';
import { getEnv } from '../config/env.js';
import { ALLOW_INCOMPLETE_SETUP_KEY } from './allow-incomplete-setup.decorator.js';
import { ROUTE_SCOPE_KEY, type RouteScope } from './scope.decorator.js';
import { TenantContext } from './tenant-context.js';

export const PLATFORM_KEY_HEADER = 'x-platform-key';
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'UCMS';

/**
 * Global guard: scope → authentication → account state → CSRF → permission (BR-003).
 *
 *  public    — through.
 *  platform  — EITHER the PLATFORM_API_KEY header (automation; constant-time compare) OR a
 *              named staff session cookie with MFA verified (humans). @PlatformAccess may
 *              demand a staff member (human decisions must be attributable) and a role.
 *  tenant    — a resolved session is required (401 otherwise, never a default tenant);
 *              then: forced password change / mandatory-MFA enrolment gate the account to
 *              its setup routes; mutating requests must carry the CSRF header; finally the
 *              handler's @RequirePermission is checked. A tenant handler WITHOUT a
 *              permission declaration is a bug → 500 PERMISSION_UNDECLARED, never open.
 *              Last, the legal gate: administrative-only routes pause while the
 *              organization has an unaccepted ToS/DPA version (WS-5).
 */
@Injectable()
export class TenantScopeGuard implements CanActivate {
  private readonly log = new Logger('authz');

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PlatformSessionService) private readonly platformSessions: PlatformSessionService,
    @Inject(PlatformAuditService) private readonly platformAudit: PlatformAuditService,
    @Inject(TenantDb) private readonly db: TenantDb,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const scope = this.reflector.getAllAndOverride<RouteScope | undefined>(ROUTE_SCOPE_KEY, targets) ?? 'tenant';
    const req = context.switchToHttp().getRequest<FastifyRequest>();

    if (scope === 'public') return true;

    if (scope === 'platform') {
      await this.platformGate(req, targets);
      return true;
    }

    // ---- tenant scope -------------------------------------------------------
    const current = this.ctx.current();
    if (!current?.principal) {
      // EX-025: reject, log as a security event, never assume a tenant.
      this.log.warn({ event: 'auth.unauthenticated', requestId: req.id, method: req.method, path: req.url }, 'No session');
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Sign in required' });
    }
    const p = current.principal;

    // CSRF: cookie-authenticated mutations must come from our own front-end (custom header
    // forces a CORS preflight for any cross-origin page).
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const h = req.headers[CSRF_HEADER];
      if ((Array.isArray(h) ? h[0] : h) !== CSRF_HEADER_VALUE) {
        throw new ForbiddenException({ code: 'CSRF_HEADER_MISSING', message: `Header ${CSRF_HEADER}: ${CSRF_HEADER_VALUE} is required` });
      }
    }

    // Account in a setup state may only reach its setup routes.
    const allowIncomplete = this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_INCOMPLETE_SETUP_KEY, targets) ?? false;
    if (!allowIncomplete) {
      if (p.mustChangePassword) throw new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change your password to continue' });
      if (p.mfaEnrollmentRequired) throw new ForbiddenException({ code: 'MFA_ENROLLMENT_REQUIRED', message: 'Your role requires MFA. Enrol to continue' });
    }

    const required = this.reflector.getAllAndOverride<string[] | undefined>(ROUTE_PERMISSION_KEY, targets);
    if (required === undefined) {
      this.log.error({ event: 'authz.undeclared', method: req.method, path: req.url }, 'Tenant route without @RequirePermission');
      throw new InternalServerErrorException({ code: 'PERMISSION_UNDECLARED', message: 'Endpoint has no permission declaration' });
    }
    if (required.length === 0) return true; // @AuthenticatedOnly()
    if (!required.some((perm) => p.permissions.has(perm))) {
      await this.audit.denied({ permission: required.join('|'), method: req.method, path: req.url });
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission for this action' });
    }

    // Legal gate (WS-5, hpj AC-4): while a current ToS/DPA version is unaccepted, purely
    // ADMINISTRATIVE routes pause; anything a clinician needs (non-privileged) keeps working.
    if (p.legalPending && required.every((perm) => PRIVILEGED_PERMISSIONS.has(perm as Permission))) {
      const allowPending = this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_PENDING_LEGAL_KEY, targets) ?? false;
      if (!allowPending) throw new ForbiddenException({ code: 'LEGAL_ACCEPTANCE_REQUIRED', message: 'Your clinic must accept the current Terms of Service and Data Processing Agreement before administrative changes' });
    }
    return true;
  }

  /** Platform scope: key or staff session; then setup gating, staff-only and role checks. */
  private async platformGate(req: FastifyRequest, targets: Parameters<Reflector['getAllAndOverride']>[1]): Promise<void> {
    const access = this.reflector.getAllAndOverride<PlatformAccessSpec | undefined>(PLATFORM_ACCESS_KEY, targets) ?? {};
    const env = getEnv();
    const raw = req.headers[PLATFORM_KEY_HEADER];
    const provided = Array.isArray(raw) ? raw[0] : raw;
    let actor: PlatformActor | undefined;

    if (provided !== undefined) {
      if (!env.PLATFORM_API_KEY || !constantTimeEqual(provided, env.PLATFORM_API_KEY)) {
        this.log.warn({ event: 'platform.key_rejected', requestId: req.id, path: req.url }, 'Platform key rejected');
        throw new UnauthorizedException(AUTH_REQUIRED);
      }
      actor = { kind: 'key', label: 'platform-api' };
    } else {
      const token = (req as FastifyRequest & { cookies?: Record<string, string | undefined> }).cookies?.[env.PLATFORM_SESSION_COOKIE_NAME];
      const staff = await this.platformSessions.resolve(token);
      if (!staff) throw new UnauthorizedException(AUTH_REQUIRED);
      if (MUTATING(req.method)) {
        const h = req.headers[CSRF_HEADER];
        if ((Array.isArray(h) ? h[0] : h) !== CSRF_HEADER_VALUE) throw new ForbiddenException({ code: 'CSRF_HEADER_MISSING', message: `Header ${CSRF_HEADER}: ${CSRF_HEADER_VALUE} is required` });
      }
      const allowIncomplete = this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_INCOMPLETE_SETUP_KEY, targets) ?? false;
      if (!allowIncomplete) {
        if (staff.mustChangePassword) throw new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change your password to continue' });
        if (!staff.mfaEnrolled) throw new ForbiddenException({ code: 'MFA_ENROLLMENT_REQUIRED', message: 'Platform staff must enrol MFA' });
        if (!staff.mfaVerified) throw new ForbiddenException({ code: 'MFA_REQUIRED', message: 'Sign in again with your authenticator code' });
      }
      actor = staff;
    }

    const denied = access.staffOnly && actor.kind === 'key' ? 'PLATFORM_STAFF_REQUIRED' : access.role === 'admin' && actor.kind === 'staff' && actor.role !== 'admin' ? 'FORBIDDEN' : null;
    if (denied) {
      await this.db
        .withPlatform((tx) =>
          this.platformAudit.record(tx, {
            action: 'platform.denied',
            actorType: 'platform',
            actorLabel: actor.kind === 'staff' ? actor.email : 'platform-api',
            actorPlatformUserId: actor.kind === 'staff' ? actor.staffId : null,
            outcome: 'denied',
            subjectType: 'endpoint',
            subjectId: `${req.method} ${req.url.split('?')[0]}`,
            ip: req.ip,
            requestId: String(req.id),
            metadata: { reason: denied, required: access },
          }),
        )
        .catch(() => undefined);
      throw new ForbiddenException(
        denied === 'PLATFORM_STAFF_REQUIRED'
          ? { code: denied, message: 'This action must be taken by a named staff member, not with the platform key' }
          : { code: denied, message: 'Your platform role does not allow this action' },
      );
    }
    req.platformActor = actor;
  }
}

const AUTH_REQUIRED = { code: 'PLATFORM_AUTH_REQUIRED', message: 'Platform credentials required' };
const MUTATING = (m: string) => !['GET', 'HEAD', 'OPTIONS'].includes(m);

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
