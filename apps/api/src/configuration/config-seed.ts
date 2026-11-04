import type { Tx } from '../db/tenant-db.js';
import { configSetting } from '../db/schema.js';

/**
 * Starting values written at provisioning (FR-ADM-001). Only what the sign-up form told us:
 * timezone, and — as a convenience, not a country rule — a currency/locale guess the admin
 * confirms in the setup wizard (WS-5). Everything else stays at the catalog's conservative
 * defaults until the clinic decides otherwise.
 */
const CURRENCY_HINT: Record<string, string> = {
  ID: 'IDR', MY: 'MYR', SG: 'SGD', PH: 'PHP', TH: 'THB', VN: 'VND', IN: 'INR', PK: 'PKR', BD: 'BDT', LK: 'LKR', NP: 'NPR',
  US: 'USD', CA: 'CAD', MX: 'MXN', BR: 'BRL', AR: 'ARS', CL: 'CLP', CO: 'COP', PE: 'PEN',
  GB: 'GBP', IE: 'EUR', DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', BE: 'EUR', AT: 'EUR', PT: 'EUR', FI: 'EUR', GR: 'EUR',
  CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', RO: 'RON', TR: 'TRY', RU: 'RUB', UA: 'UAH',
  AU: 'AUD', NZ: 'NZD', JP: 'JPY', KR: 'KRW', CN: 'CNY', HK: 'HKD', TW: 'TWD',
  AE: 'AED', SA: 'SAR', QA: 'QAR', KW: 'KWD', BH: 'BHD', OM: 'OMR', JO: 'JOD', EG: 'EGP', MA: 'MAD', TN: 'TND',
  NG: 'NGN', KE: 'KES', GH: 'GHS', ZA: 'ZAR', TZ: 'TZS', UG: 'UGX', ET: 'ETB', RW: 'RWF',
};

export function currencyHintFor(countryCode: string): string | undefined {
  return CURRENCY_HINT[countryCode.toUpperCase()];
}

export function localeHintFor(countryCode: string): string {
  const candidate = `en-${countryCode.toUpperCase()}`;
  try {
    return Intl.getCanonicalLocales(candidate)[0] ?? 'en-US';
  } catch {
    return 'en-US';
  }
}

export async function seedConfiguration(tx: Tx, organizationId: string, input: { timezone: string; countryCode: string }): Promise<void> {
  const now = new Date();
  const rows: { key: string; value: unknown }[] = [
    { key: 'localization.timezone', value: input.timezone },
    { key: 'localization.locale', value: localeHintFor(input.countryCode) },
  ];
  const currency = currencyHintFor(input.countryCode);
  if (currency) rows.push({ key: 'localization.currency', value: currency });
  await tx.insert(configSetting).values(rows.map((r) => ({ organizationId, siteId: null, key: r.key, value: r.value, effectiveFrom: now, note: 'Set at provisioning from the sign-up form' })));
}
