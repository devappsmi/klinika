import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { ClinicalModule } from '../clinical/clinical.module.js';
import { ImportsController } from './imports.controller.js';
import { ImportsService } from './imports.service.js';

/** Master data import (FR-ADM-016): templates, check (dry run), all-or-nothing commit, history. */
@Module({
  imports: [ClinicalModule, BillingModule],
  controllers: [ImportsController],
  providers: [ImportsService],
})
export class ImportsModule {}
