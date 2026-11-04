import { Module } from '@nestjs/common';
import { DataExportController, DataExportService } from './data-export.js';

/** Full data export (FR-PLT-015, BR-026). */
@Module({
  controllers: [DataExportController],
  providers: [DataExportService],
})
export class DataExportModule {}
