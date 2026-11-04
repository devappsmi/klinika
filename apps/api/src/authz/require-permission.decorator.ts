import { SetMetadata } from '@nestjs/common';
import type { Permission } from './permissions.js';

export const ROUTE_PERMISSION_KEY = 'ucms:route-permission';

/**
 * Declares the permission a tenant-scoped handler needs (BR-003). Enforced server-side by
 * PermissionGuard on every request. A tenant route WITHOUT this decorator is rejected with
 * 500 `PERMISSION_UNDECLARED` at runtime and fails the build in
 * test/tenant-isolation/routes-registered.spec.ts — "default open" does not exist here.
 *
 * Several permissions = any of them suffices.
 */
export const RequirePermission = (...permissions: [Permission, ...Permission[]]) => SetMetadata(ROUTE_PERMISSION_KEY, permissions);

/**
 * For the few tenant routes any signed-in user may call (own profile, own sessions,
 * change own password). Explicit, so the "undeclared" check still catches omissions.
 */
export const AuthenticatedOnly = () => SetMetadata(ROUTE_PERMISSION_KEY, []);
