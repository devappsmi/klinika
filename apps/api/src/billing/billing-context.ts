import { Inject, Injectable } from '@nestjs/common';
import type { PaymentMethod, TaxRate } from '../configuration/config-catalog.js';
import { currencyDecimals } from '../configuration/config-catalog.js';
import { ConfigService } from '../configuration/config.service.js';
import { percentToBp } from './money.js';

export type PrescriptionCharges = 'prescribed' | 'dispensed' | 'none';

export interface BillingContext {
  currency: string;
  currencyDecimals: number;
  timezone: string;
  methods: PaymentMethod[];
  taxes: (TaxRate & { rateBp: number })[];
  invoicePrefix: string;
  receiptPrefix: string;
  prescriptionCharges: PrescriptionCharges;
}

/**
 * Everything billing needs from configuration, read ONCE per request and before any
 * transaction opens (a config read inside a data transaction would hold two connections).
 */
@Injectable()
export class BillingContextService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async load(siteId?: string | null): Promise<BillingContext> {
    const all = await this.config.effective({ siteId: siteId ?? null });
    const v = (k: string) => all.find((e) => e.key === k)?.value;
    const currency = v('localization.currency') as string;
    const decimals = (v('localization.currency_decimals') as number | null) ?? currencyDecimals(currency);
    return {
      currency,
      currencyDecimals: decimals,
      timezone: v('localization.timezone') as string,
      methods: v('billing.payment_methods') as PaymentMethod[],
      taxes: (v('billing.tax_rates') as TaxRate[]).map((t) => ({ ...t, rateBp: percentToBp(t.ratePercent) })),
      invoicePrefix: v('billing.invoice_prefix') as string,
      receiptPrefix: v('billing.receipt_prefix') as string,
      prescriptionCharges: v('billing.prescription_charges') as PrescriptionCharges,
    };
  }
}

/** The tax a line is billed with; an unknown or inactive key is a problem the cashier must see. */
export function taxFor(ctx: BillingContext, key: string | null | undefined): { taxKey: string | null; rateBp: number; inclusive: boolean; problem?: string } {
  if (!key) return { taxKey: null, rateBp: 0, inclusive: false };
  const t = ctx.taxes.find((x) => x.key === key && x.active);
  if (!t) return { taxKey: key, rateBp: 0, inclusive: false, problem: 'TAX_RATE_UNKNOWN' };
  return { taxKey: key, rateBp: t.rateBp, inclusive: t.inclusive };
}

/** "INV-2026-000042" — counters restart every year (site time zone). */
export function documentNumber(prefix: string, year: string, n: number): string {
  return `${prefix}-${year}-${String(n).padStart(6, '0')}`;
}
