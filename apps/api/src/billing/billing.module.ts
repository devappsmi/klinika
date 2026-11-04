import { Module } from '@nestjs/common';
import { BillingContextService } from './billing-context.js';
import { BillingCatalogController, BillingCatalogService } from './catalog.js';
import { ClaimsController, ClaimsService } from './claims.js';
import { InvoicesController, InvoicesService } from './invoices.js';
import { PayersController, PayersService } from './payers.js';
import { PaymentsController, PaymentsService } from './payments.js';

/**
 * Billing MVP slice (BRD §4.6, UC-05): services & price list → invoice from the visit →
 * payment / deposit / refund → receipt → cashier closing; payers, guarantors, split billing,
 * claims and receivables (0011).
 * Every table is tenant-isolated (migration 0007) and every route is in the two-tenant harness.
 */
@Module({
  controllers: [BillingCatalogController, InvoicesController, PaymentsController, PayersController, ClaimsController],
  providers: [BillingContextService, BillingCatalogService, InvoicesService, PaymentsService, PayersService, ClaimsService],
  // Pharmacy charges dispensed lines onto invoices (FR-PHM-003) and reads the money settings.
  exports: [BillingContextService, InvoicesService],
})
export class BillingModule {}
