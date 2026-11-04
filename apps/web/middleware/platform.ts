/** Platform pages (except the login page) need a staff session that finished setup. */
export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server) return;
  const auth = usePlatformAuth();
  if (!auth.loaded.value) await auth.refresh();
  if (!auth.ready.value) return navigateTo({ path: '/platform/login', query: { next: to.fullPath } });
  if (to.meta.platformRole === 'admin' && auth.me.value?.role !== 'admin') return navigateTo('/platform/signups');
});
