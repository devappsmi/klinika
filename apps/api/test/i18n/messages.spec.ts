import { describe, expect, it } from 'vitest';
import { EMAIL_TEMPLATES, hasMessage, registerCatalog, renderEmail, t } from '../../src/i18n/messages.js';

describe('server message catalog (hpc AC-2/3)', () => {
  it('every e-mail template the mailer can queue has a subject and a body', () => {
    for (const tpl of EMAIL_TEMPLATES) {
      expect(hasMessage(`email.${tpl}.subject`), tpl).toBe(true);
      expect(hasMessage(`email.${tpl}.text`), tpl).toBe(true);
    }
  });

  it('interpolates and leaves unknown placeholders visible rather than blank', () => {
    const r = renderEmail('password_reset', { displayName: 'Dr A', link: 'https://x/y', expiresAt: '2026-01-01' });
    expect(r.text).toContain('Dr A');
    expect(r.text).toContain('https://x/y');
    expect(t('email.mfa_reset.text', { displayName: 'B' })).toContain('{by}');
  });

  it('plurals follow CLDR rules of the locale, not English hard-coding', () => {
    expect(t('sessions.revoked', { count: 1 })).toBe('1 session was signed out.');
    expect(t('sessions.revoked', { count: 3 })).toBe('3 sessions were signed out.');
    // Arabic has six categories; a catalog may provide them and the selector must pick "few" for 3.
    registerCatalog('ar', { 'sessions.revoked': { zero: 'z', one: 'o', two: 't', few: 'f {count}', many: 'm', other: 'x' } });
    expect(t('sessions.revoked', { count: 3 }, 'ar')).toBe('f 3');
    expect(t('sessions.revoked', { count: 2 }, 'ar')).toBe('t');
  });

  it('falls back to English for a missing locale/key instead of throwing', () => {
    expect(t('email.password_changed.subject', {}, 'xx-YY')).toBe('Your UCMS password was changed');
    expect(t('nope.missing')).toBe('nope.missing');
  });
});
