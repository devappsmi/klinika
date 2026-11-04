export interface LocalizationBundle {
  locale: string;
  currency: string;
  currencyDecimals: number;
  timezone: string;
  dateStyle: 'short' | 'medium' | 'long';
  hourCycle: 'locale' | 'h12' | 'h23';
  firstDayOfWeek: string;
  unitSystem: 'metric' | 'imperial';
  temperatureUnit: 'C' | 'F';
}

export const DEFAULT_BUNDLE: LocalizationBundle = {
  locale: 'en-US', currency: 'USD', currencyDecimals: 2, timezone: 'UTC', dateStyle: 'medium', hourCycle: 'locale', firstDayOfWeek: 'locale', unitSystem: 'metric', temperatureUnit: 'C',
};

/**
 * Formatting per FR-LOC-002: timestamps are UTC in the API and rendered in the SITE's zone
 * with the clinic's locale; money uses the clinic's currency and its configured minor digits.
 * Pure functions take a bundle so the settings screen can preview any candidate bundle.
 */
export function makeFormatters(b: LocalizationBundle) {
  const hour12 = b.hourCycle === 'locale' ? undefined : b.hourCycle === 'h12';
  const date = new Intl.DateTimeFormat(b.locale, { dateStyle: b.dateStyle, timeZone: b.timezone });
  const dateTime = new Intl.DateTimeFormat(b.locale, { dateStyle: b.dateStyle, timeStyle: 'short', timeZone: b.timezone, hour12 });
  const time = new Intl.DateTimeFormat(b.locale, { timeStyle: 'short', timeZone: b.timezone, hour12 });
  const number = new Intl.NumberFormat(b.locale);
  const money = new Intl.NumberFormat(b.locale, { style: 'currency', currency: b.currency, minimumFractionDigits: b.currencyDecimals, maximumFractionDigits: b.currencyDecimals });
  return {
    date: (d: Date | string) => date.format(new Date(d)),
    dateTime: (d: Date | string) => dateTime.format(new Date(d)),
    time: (d: Date | string) => time.format(new Date(d)),
    number: (n: number) => number.format(n),
    money: (n: number) => money.format(n),
    weight: (kg: number) => (b.unitSystem === 'metric' ? `${number.format(kg)} kg` : `${number.format(Math.round(kg * 2.20462 * 10) / 10)} lb`),
    height: (cm: number) => (b.unitSystem === 'metric' ? `${number.format(cm)} cm` : `${Math.floor(cm / 30.48)}′ ${Math.round((cm % 30.48) / 2.54)}″`),
    temperature: (c: number) => (b.temperatureUnit === 'C' ? `${number.format(c)} °C` : `${number.format(Math.round(((c * 9) / 5 + 32) * 10) / 10)} °F`),
  };
}

export function useLocalization() {
  const bundle = useState<LocalizationBundle>('localization.bundle', () => DEFAULT_BUNDLE);
  const auth = useAuth();

  async function refresh(siteId?: string | null) {
    if (!auth.me.value) return;
    try {
      bundle.value = await apiCall<LocalizationBundle>('/v1/config/localization', { query: siteId ? { siteId } : undefined });
    } catch {
      /* keep previous bundle */
    }
  }

  const fmt = computed(() => makeFormatters(bundle.value));
  return { bundle, fmt, refresh };
}
