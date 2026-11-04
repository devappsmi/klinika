import { Global, Module } from '@nestjs/common';
import { AuthzModule } from '../../authz/authz.module.js';
import { ProvisioningService } from './provisioning.service.js';

@Global()
@Module({
  imports: [AuthzModule],
  providers: [ProvisioningService],
  exports: [ProvisioningService],
})
export class ProvisioningModule {}
