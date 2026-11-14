import { describe, expect, it } from 'vitest';
import { tenancyRedirect } from '../utils/tenancy';

/**
 * Where a visitor is sent on a server that is one clinic (TENANCY=single). The route middleware asks this
 * before every navigation; a multi-clinic server must not change at all.
 */
const out = { signedIn: false };
const inn = { signedIn: true };
const multi = { single: false, needsSetup: false };
const empty = { single: true, needsSetup: true }; // no clinic yet
const ready = { single: true, needsSetup: false }; // the clinic exists

describe('tenancyRedirect', () => {
  it('a multi-clinic server is left alone, on every path, signed in or not', () => {
    for (const path of ['/', '/signup', '/signup/verify', '/auth/login', '/platform/login', '/patients/1']) {
      expect(tenancyRedirect(path, { ...multi, ...out })).toBeNull();
      expect(tenancyRedirect(path, { ...multi, ...inn })).toBeNull();
    }
  });

  it('no clinic yet: every page leads signed-out visitors to the set-up form, which stays reachable (and its steps)', () => {
    for (const path of ['/', '/auth/login', '/auth/forgot-password', '/patients', '/legal/accept']) expect(tenancyRedirect(path, { ...empty, ...out })).toBe('/signup');
    for (const path of ['/signup', '/signup/sent', '/signup/verify']) expect(tenancyRedirect(path, { ...empty, ...out })).toBeNull();
  });

  it('the clinic exists: the set-up form is closed (sign-in instead); other pages are untouched', () => {
    for (const path of ['/signup', '/signup/sent', '/signup/verify']) expect(tenancyRedirect(path, { ...ready, ...out })).toBe('/auth/login');
    for (const path of ['/auth/login', '/auth/forgot-password', '/patients']) expect(tenancyRedirect(path, { ...ready, ...out })).toBeNull();
  });

  it('signed in: the set-up form is closed (home instead); everything else is untouched', () => {
    expect(tenancyRedirect('/signup', { ...ready, ...inn })).toBe('/');
    expect(tenancyRedirect('/signup/verify', { ...ready, ...inn })).toBe('/');
    expect(tenancyRedirect('/setup', { ...ready, ...inn })).toBeNull();
    expect(tenancyRedirect('/', { ...ready, ...inn })).toBeNull();
  });

  it('the platform console does not exist on a single-clinic server, whatever the state', () => {
    for (const state of [empty, ready]) {
      for (const who of [out, inn]) {
        expect(tenancyRedirect('/platform/login', { ...state, ...who })).toBe('/auth/login');
        expect(tenancyRedirect('/platform/signups', { ...state, ...who })).toBe('/auth/login');
      }
    }
  });

  it('a path that only starts like /signup or /platform is not mistaken for it', () => {
    expect(tenancyRedirect('/signups-report', { ...ready, ...out })).toBeNull();
    expect(tenancyRedirect('/platformer', { ...ready, ...out })).toBeNull();
  });
});
