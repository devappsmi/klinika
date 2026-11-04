import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { PlatformDisposableDomainController, PlatformSignupController, SignupController } from './signup.controller.js';
import { SignupMaintenance } from './signup-maintenance.service.js';
import { SignupRateLimitGuard } from './signup-rate-limit.guard.js';
import { SignupService } from './signup.service.js';

@Module({
  imports: [AuthModule, TenantModule],
  controllers: [SignupController, PlatformSignupController, PlatformDisposableDomainController],
  providers: [SignupService, SignupMaintenance, SignupRateLimitGuard],
  exports: [SignupService],
})
export class SignupModule {}
