import { SetMetadata } from '@nestjs/common';

/**
 * Route scope. Default (no decorator) is 'tenant': a request MUST carry tenant context
 * or it is rejected before reaching the handler (EX-025).
 *
 *   tenant   — clinic data; tenant context required. The default.
 *   platform — Syntechmi operations (provisioning, metering); PLATFORM_API_KEY required.
 *   public   — health, sign-up (WS-5); no tenant, no key.
 */
export type RouteScope = 'tenant' | 'platform' | 'public';

export const ROUTE_SCOPE_KEY = 'ucms:route-scope';

export const Scope = (scope: RouteScope) => SetMetadata(ROUTE_SCOPE_KEY, scope);
export const Public = () => Scope('public');
export const PlatformScope = () => Scope('platform');
