import { Global, Module } from '@nestjs/common';
import { LegalController, LegalPublicController, PlatformLegalController } from './legal.controller.js';
import { LegalService } from './legal.service.js';

@Global()
@Module({
  controllers: [LegalPublicController, LegalController, PlatformLegalController],
  providers: [LegalService],
  exports: [LegalService],
})
export class LegalModule {}
