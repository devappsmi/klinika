/**
 * Server-side message catalog (ticket hpc AC-2): e-mail subjects/bodies and the few API
 * messages a person will read. Codes stay the API's contract; this is for text delivered
 * by the server itself (e-mails, future PDFs). Plurals use Intl.PluralRules so non-English
 * rules work without code changes; interpolation is `{name}`.
 *
 * Catalog shape: en.ts is the source; other locales are files with the same keys. Missing
 * keys fall back to English and are logged once so translators see the gap.
 */
import { en } from './en.js';

export type MessageCatalog = Record<string, string | Record<string, string>>;

const catalogs: Record<string, MessageCatalog> = { en };
const warned = new Set<string>();

export function registerCatalog(locale: string, catalog: MessageCatalog): void {
  catalogs[locale] = catalog;
}

function lookup(locale: string, key: string): string | Record<string, string> | undefined {
  const lang = locale.split('-')[0]!;
  return catalogs[locale]?.[key] ?? catalogs[lang]?.[key] ?? catalogs.en![key];
}

/**
 * t('email.password_reset.subject', { clinic: 'X' }, 'id-ID')
 * Plural entries are objects keyed by CLDR category: { one: '…', other: '…' }, chosen with `count`.
 */
export function t(key: string, params: Record<string, string | number> = {}, locale = 'en'): string {
  const entry = lookup(locale, key);
  if (entry === undefined) {
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(`[i18n] missing server message: ${key}`);
    }
    return key;
  }
  let text: string;
  if (typeof entry === 'string') text = entry;
  else {
    const count = Number(params.count ?? 0);
    const category = new Intl.PluralRules(locale).select(count);
    text = entry[category] ?? entry.other ?? Object.values(entry)[0] ?? key;
  }
  return text.replace(/\{(\w+)\}/g, (_, name: string) => (params[name] !== undefined ? String(params[name]) : `{${name}}`));
}

export function hasMessage(key: string, locale = 'en'): boolean {
  return lookup(locale, key) !== undefined;
}

export const EMAIL_TEMPLATES = [
  'password_reset', 'password_changed', 'password_reset_by_admin', 'mfa_reset', 'account_invited',
  // WS-5 sign-up (platform outbox)
  'signup_verify', 'signup_welcome', 'signup_welcome_single', 'signup_held', 'signup_approved', 'signup_rejected',
] as const;

/** Data keys whose values are secrets (one-time links); scrubbed from the outbox after delivery. */
export const SECRET_EMAIL_KEYS = ['link'] as const;
export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number];

export function renderEmail(template: EmailTemplate, data: Record<string, string | number>, locale = 'en'): { subject: string; text: string } {
  return { subject: t(`email.${template}.subject`, data, locale), text: t(`email.${template}.text`, data, locale) };
}
