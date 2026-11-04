import { Module } from '@nestjs/common';
import { AuthzModule } from '../../authz/authz.module.js';
import { EntitlementController, OrganizationController, PlatformOrganizationController, SiteController } from './organization.controller.js';
import { OrganizationService } from './organization.service.js';

@Module({
  imports: [AuthzModule],
  controllers: [OrganizationController, SiteController, EntitlementController, PlatformOrganizationController],
  providers: [OrganizationService],
  exports: [OrganizationService],
})
export class OrganizationModule {}
