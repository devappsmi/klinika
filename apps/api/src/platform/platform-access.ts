import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

export type PlatformRole = 'admin' | 'reviewer';

/**
 * Who is calling a platform-scope route (set by TenantScopeGuard):
 *  - `key`   — automation holding PLATFORM_API_KEY (provisioning API, metrics, bootstrap)
 *  - `staff` — a named Syntechmi staff member with a verified-MFA platform session
 */
export type PlatformActor =
  | { kind: 'key'; label: 'platform-api' }
  | { kind: 'staff'; staffId: string; email: string; displayName: string; role: PlatformRole; sessionId: string; mfaVerified: boolean; mustChangePassword: boolean; mfaEnrolled: boolean };

export const PLATFORM_ACCESS_KEY = 'ucms:platform-access';

export interface PlatformAccessSpec {
  /** Human decisions must be attributable: the shared key is refused (PLATFORM_STAFF_REQUIRED). */
  staffOnly?: boolean;
  /** Minimum staff role. Admin satisfies reviewer. */
  role?: PlatformRole;
}

/** Declares the caller a platform route accepts. Absent = key OR any staff member. */
export const PlatformAccess = (spec: PlatformAccessSpec) => SetMetadata(PLATFORM_ACCESS_KEY, spec);

declare module 'fastify' {
  interface FastifyRequest {
    platformActor?: PlatformActor;
  }
}

/** Handler parameter: the authenticated platform actor. */
export const CurrentPlatformActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): PlatformActor => {
  const actor = ctx.switchToHttp().getRequest<FastifyRequest>().platformActor;
  if (!actor) throw new Error('platform actor missing — route is not platform-scoped');
  return actor;
});

/** Label + id written to platform_audit_event for an actor. */
export function auditActor(actor: PlatformActor): { actorType: 'platform'; actorLabel: string; actorPlatformUserId: string | null } {
  return actor.kind === 'staff'
    ? { actorType: 'platform', actorLabel: actor.email, actorPlatformUserId: actor.staffId }
    : { actorType: 'platform', actorLabel: 'platform-api', actorPlatformUserId: null };
}
