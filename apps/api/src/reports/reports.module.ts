import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { DashboardController, DashboardService } from './dashboard.js';
import { ReportsController, ReportsService } from './reports.js';

/**
 * Dashboard and core reports (BRD §5.7: FR-ADM-008, 009, 015). Read-only over the operational
 * tables (indexes in migration 0012); every route is in the two-tenant harness.
 */
@Module({
  imports: [BillingModule],
  controllers: [ReportsController, DashboardController],
  providers: [ReportsService, DashboardService],
})
export class ReportsModule {}
