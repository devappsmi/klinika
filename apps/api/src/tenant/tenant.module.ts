import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { SessionService } from '../auth/session.service.js';
import { PlatformSessionService } from '../platform/platform-session.service.js';
import { TenantRequestHook } from './tenant-request.hook.js';
import { TenantScopeGuard } from './tenant-scope.guard.js';
import { TenantErrorFilter } from './tenant-error.filter.js';

@Module({
  providers: [SessionService, PlatformSessionService, TenantRequestHook, { provide: APP_GUARD, useClass: TenantScopeGuard }, { provide: APP_FILTER, useClass: TenantErrorFilter }],
  exports: [SessionService, PlatformSessionService],
})
export class TenantModule {}
