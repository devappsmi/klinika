import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';
import { AuditController } from './audit.controller.js';
import { PlatformAuditService } from './platform-audit.service.js';

@Global()
@Module({
  providers: [AuditService, PlatformAuditService],
  controllers: [AuditController],
  exports: [AuditService, PlatformAuditService],
})
export class AuditModule {}
