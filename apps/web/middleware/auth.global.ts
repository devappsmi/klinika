/**
 * Every route outside the public ones (/auth/*, /signup*, /platform/*) needs a session.
 * On a single-clinic server (TENANCY=single) the first visitor is led to the set-up form, the sign-up and
 * platform pages are closed afterwards (utils/tenancy.ts).
 * Accounts in a setup state (forced password change, mandatory MFA, pending ToS/DPA for
 * the clinic's acceptor) are sent to that step first — the API enforces the same gates
 * server-side; this just avoids a wall of 403s. A clinic still in setup lands on the
 * wizard instead of the home page.
 */
const SETUP_PAGES = ['/auth/change-password', '/auth/mfa-setup', '/legal/accept'];
/** Reachable while terms are pending: the legal gate never blocks one's own account / emergency access. */
const LEGAL_EXEMPT = ['/account'];

export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server) return;
  const tenancy = useTenancy();
  if (!tenancy.loaded.value) await tenancy.refresh();
  // Platform operations use their own staff session (middleware/platform.ts), never the clinic one.
  if (to.path.startsWith('/platform/')) {
    const away = tenancyRedirect(to.path, { single: tenancy.single.value, needsSetup: tenancy.needsSetup.value, signedIn: false });
    return away ? navigateTo(away) : undefined;
  }
  const auth = useAuth();
  if (!auth.loaded.value) await auth.refresh();
  const state = () => ({ single: tenancy.single.value, needsSetup: tenancy.needsSetup.value, signedIn: Boolean(auth.me.value) });
  let away = tenancyRedirect(to.path, state());
  if (away === '/signup' && to.path !== '/signup') {
    // The set-up may have finished since this page was opened (another tab, a confirmed e-mail link, a sign-out):
    // look again before sending anyone to a form that is closed by now.
    await tenancy.refresh();
    away = tenancyRedirect(to.path, state());
  }
  if (away && away !== to.path) return navigateTo(away);

  if (!auth.me.value) {
    if (isPublicPath(to.path)) return;
    return navigateTo({ path: '/auth/login', query: { next: to.fullPath } });
  }

  const setup = auth.setupRedirect();
  if (setup && to.path !== setup && !(setup === '/legal/accept' && LEGAL_EXEMPT.includes(to.path))) return navigateTo(setup);
  if (!setup && SETUP_PAGES.includes(to.path)) return navigateTo('/');
  if (!setup && to.path === '/auth/login') return navigateTo('/');
  if (!setup && to.path === '/' && auth.needsSetup.value) return navigateTo('/setup');
});
