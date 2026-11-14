/**
 * Where a visitor belongs on a server that is ONE clinic (TENANCY=single; the API reports it on the
 * public /v1/signup/config). Pure, so it can be tested without a browser: the route middleware asks it
 * before every navigation. Returns the path to go to instead, or null to stay.
 *
 *  - multi-clinic server: nothing changes (null).
 *  - the platform console does not exist on a single-clinic server: back to sign-in.
 *  - signed in: the sign-up pages are closed, home instead.
 *  - signed out and the clinic is not set up yet: every page leads to the set-up form (/signup).
 *  - signed out and the clinic exists: the sign-up pages are closed, sign-in instead.
 */
export function tenancyRedirect(path: string, s: { single: boolean; needsSetup: boolean; signedIn: boolean }): string | null {
  if (!s.single) return null;
  if (path === '/platform' || path.startsWith('/platform/')) return '/auth/login';
  const inSignup = path === '/signup' || path.startsWith('/signup/');
  if (s.signedIn) return inSignup ? '/' : null;
  if (s.needsSetup) return inSignup ? null : '/signup';
  return inSignup ? '/auth/login' : null;
}
