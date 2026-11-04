import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { PlatformAuthController, PlatformStaffController } from './platform.controller.js';
import { PlatformAuthService } from './platform-auth.service.js';
import { PlatformStaffService } from './platform-staff.service.js';

@Module({
  imports: [AuthModule, TenantModule],
  controllers: [PlatformAuthController, PlatformStaffController],
  providers: [PlatformAuthService, PlatformStaffService],
})
export class PlatformModule {}
