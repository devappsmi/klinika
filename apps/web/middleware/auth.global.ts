/**
 * Every route outside the public ones (/auth/*, /signup*, /platform/*) needs a session.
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
  // Platform operations use their own staff session (middleware/platform.ts), never the clinic one.
  if (to.path.startsWith('/platform/')) return;
  const auth = useAuth();
  if (!auth.loaded.value) await auth.refresh();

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
