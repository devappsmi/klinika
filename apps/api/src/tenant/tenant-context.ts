import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';

export interface TenantContextValue {
  /** organization.id — the tenant. */
  tenantId: string;
  /** Where the id came from; logged with every security event (EX-025). */
  source: 'session' | 'provisioning' | 'test';
  requestId?: string;
  ip?: string;
  /** Present when the request is authenticated (WS-2). */
  principal?: Principal;
}

export interface Principal {
  userId: string;
  sessionId: string;
  email: string;
  displayName: string;
  roleKeys: string[];
  permissions: ReadonlySet<string>;
  /** Sites the user may act in; null = every site of the organization (hp7 AC-4). */
  siteIds: string[] | null;
  mfaVerified: boolean;
  mustChangePassword: boolean;
  /** A role mandates MFA and the user has not enrolled yet → gated to setup routes. */
  mfaEnrollmentRequired: boolean;
  /** Active break-glass session, if any — attached to every audit row (BR-019). */
  breakGlassId?: string;
  /** A current ToS/DPA version is not yet accepted by the organization (WS-5, hpj AC-4). */
  legalPending: boolean;
  /** organization.status — 'setup' until the setup wizard is finished (hpn AC-6). */
  organizationStatus: string;
}

export class TenantContextMissingError extends Error {
  override readonly name = 'TenantContextMissingError';
  constructor(message = 'Tenant context is missing for this operation') {
    super(message);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

/**
 * Request-scoped tenant context carried through async calls (AsyncLocalStorage),
 * so services deep in the call stack never receive the tenant id as a parameter
 * they could get wrong. There is NO default tenant — ever (EX-025).
 */
@Injectable()
export class TenantContext {
  private readonly als = new AsyncLocalStorage<TenantContextValue>();

  run<T>(value: TenantContextValue, fn: () => T): T {
    if (!isUuid(value.tenantId)) throw new TenantContextMissingError('Tenant id is not a UUID');
    return this.als.run(value, fn);
  }

  /** Returns the current tenant or undefined. Prefer `require()` in data paths. */
  current(): TenantContextValue | undefined {
    return this.als.getStore();
  }

  /** Throws when absent — the only acceptable behaviour on a data path (BR-032). */
  require(): TenantContextValue {
    const v = this.als.getStore();
    if (!v) throw new TenantContextMissingError();
    return v;
  }

  /** Authenticated principal or undefined. */
  principal(): Principal | undefined {
    return this.als.getStore()?.principal;
  }

  requirePrincipal(): Principal {
    const p = this.principal();
    if (!p) throw new TenantContextMissingError('Authenticated principal is required');
    return p;
  }
}
