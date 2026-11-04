import { Global, Module } from '@nestjs/common';
import { ConfigController } from './config.controller.js';
import { ConfigService } from './config.service.js';
import { DocumentTemplatesController, DocumentTemplatesService } from './document-templates.js';

@Global()
@Module({
  controllers: [ConfigController, DocumentTemplatesController],
  providers: [ConfigService, DocumentTemplatesService],
  exports: [ConfigService, DocumentTemplatesService],
})
export class ConfigurationModule {}
