import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { DispensingController, DispensingService } from './dispensing.js';
import { StockController, StockService } from './stock.js';

/**
 * Pharmacy & stock (BRD §4.5, UC-04): goods receipt into batches → worklist of finalized
 * prescriptions → review with allergies → FEFO plan → dispensing (stock never negative, never
 * from an expired batch) → charges on the visit's invoice → label. Plus stock card, alerts,
 * adjustments and stock counts. Tables are tenant-isolated (migration 0009) and every route is
 * in the two-tenant harness.
 */
@Module({
  imports: [BillingModule],
  controllers: [StockController, DispensingController],
  providers: [StockService, DispensingService],
})
export class PharmacyModule {}
