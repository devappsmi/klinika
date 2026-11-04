import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { RolesController, UsersController } from './authz.controller.js';
import { RolesService } from './roles.service.js';
import { TenantSeedService } from './tenant-seed.service.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [AuthModule, TenantModule],
  controllers: [UsersController, RolesController],
  providers: [UsersService, RolesService, TenantSeedService],
  exports: [UsersService, RolesService, TenantSeedService],
})
export class AuthzModule {}
