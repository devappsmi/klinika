<script setup lang="ts">
/**
 * Application shell ("Bento" look, 14 Nov 2026): on wide screens a floating white pill bar on the
 * grey page holds the brand, the everyday sections as pills (the current one in navy), two menus
 * for the rest (Clinic, Settings), patient search, notifications, the colour mode and the account
 * menu. Below 1280 px the sections move into a drawer (the same grouped list as before), opened
 * from the menu button. The bar wraps onto a second row instead of clipping when a longer
 * language needs the room.
 */
import { useDisplay } from 'vuetify';

const { t, locale, locales, setLocale } = useI18n();
const auth = useAuth();
const route = useRoute();

// Wide screens: the pill bar. Narrow screens: a drawer that opens from the menu button and closes
// when a page is chosen. The switch is at 1280 px (Vuetify's own `lg` starts at 1145 px).
const BAR_MIN_WIDTH = 1280;
const { width } = useDisplay();
const lgAndUp = computed(() => width.value >= BAR_MIN_WIDTH);
const drawer = ref(false);
watch(() => route.path, () => { drawer.value = false; });
watch(lgAndUp, (wide) => { if (wide) drawer.value = false; });

// Patient search from anywhere: hands the text to the patient register, which runs the search.
const search = ref('');
const searchOpen = ref(false);
const canSearchPatients = computed(() => auth.can('patients.read') || auth.can('patients.read_limited'));
async function searchPatients() {
  const q = search.value.trim();
  searchOpen.value = false;
  await navigateTo({ path: '/patients', query: q ? { q } : {} });
  search.value = ''; // the register has its own box now; two boxes with the same text drift apart
}

const nav = computed(() =>
  [
    { to: '/', group: null, icon: 'mdi-view-dashboard-outline', label: 'nav.home', show: true },
    { to: '/patients', group: 'frontDesk', icon: 'mdi-account-search-outline', label: 'nav.patients', show: auth.can('patients.read') || auth.can('patients.read_limited') },
    { to: '/appointments', group: 'frontDesk', icon: 'mdi-calendar-clock', label: 'nav.appointments', show: auth.can('appointments.read') },
    { to: '/queue', group: 'frontDesk', icon: 'mdi-human-queue', label: 'nav.queue', show: auth.can('queue.manage') || auth.can('clinical.read') },
    { to: '/encounters', group: 'frontDesk', icon: 'mdi-stethoscope', label: 'nav.encounters', show: auth.can('clinical.read') },
    { to: '/visits', group: 'frontDesk', icon: 'mdi-text-box-search-outline', label: 'nav.visits', show: auth.can('clinical.read') },
    { to: '/orders', group: 'frontDesk', icon: 'mdi-flask-outline', label: 'nav.orders', show: auth.can('clinical.read') },
    { to: '/pharmacy', group: 'frontDesk', icon: 'mdi-mortar-pestle-plus', label: 'nav.pharmacy', show: auth.can('pharmacy.read') },
    { to: '/cashier', group: 'frontDesk', icon: 'mdi-cash-register', label: 'nav.cashier', show: auth.can('billing.invoice.create') || auth.can('billing.payment.record') },
    { to: '/cashier/receivables', group: 'frontDesk', icon: 'mdi-account-cash-outline', label: 'nav.receivables', show: auth.can('billing.invoice.read') || auth.can('reports.full') },
    { to: '/reports', group: 'clinic', icon: 'mdi-chart-box-outline', label: 'nav.reports', show: ['reports.aggregate', 'reports.own_activity', 'reports.pharmacy', 'reports.cashier', 'reports.full'].some((p) => auth.can(p)) },
    { to: '/setup', group: null, icon: 'mdi-flag-checkered', label: 'nav.setup', show: auth.can('organization.manage') && auth.me.value?.organizationStatus === 'setup' },
    { to: '/settings/organization', group: 'settings', icon: 'mdi-hospital-building', label: 'nav.organization', show: auth.can('organization.read') },
    { to: '/settings/localization', group: 'settings', icon: 'mdi-translate', label: 'nav.localization', show: auth.can('config.read') || auth.can('config.manage') },
    { to: '/settings/regulatory', group: 'settings', icon: 'mdi-gavel', label: 'nav.regulatory', show: auth.can('config.read') || auth.can('config.manage') },
    { to: '/settings/users', group: 'settings', icon: 'mdi-account-multiple-outline', label: 'nav.users', show: auth.can('users.read') || auth.can('users.manage') },
    { to: '/settings/roles', group: 'settings', icon: 'mdi-shield-account-outline', label: 'nav.roles', show: auth.can('roles.read') || auth.can('roles.manage') },
    { to: '/settings/practitioners', group: 'clinic', icon: 'mdi-card-account-details-outline', label: 'nav.practitioners', show: auth.can('users.read') || auth.can('users.manage') },
    { to: '/settings/schedules', group: 'clinic', icon: 'mdi-calendar-account', label: 'nav.schedules', show: auth.can('config.manage') || auth.can('appointments.own_schedule') || auth.can('appointments.manage') },
    { to: '/settings/medications', group: 'clinic', icon: 'mdi-pill', label: 'nav.medications', show: auth.can('pharmacy.catalog') },
    { to: '/settings/diagnostics', group: 'clinic', icon: 'mdi-test-tube', label: 'nav.diagnostics', show: auth.can('config.manage') },
    { to: '/settings/services', group: 'clinic', icon: 'mdi-tag-text-outline', label: 'nav.services', show: auth.can('config.manage') },
    { to: '/settings/payers', group: 'clinic', icon: 'mdi-shield-account-variant-outline', label: 'nav.payers', show: auth.can('config.manage') },
    { to: '/settings/consents', group: 'clinic', icon: 'mdi-file-sign', label: 'nav.consents', show: auth.can('config.manage') },
    { to: '/settings/documents', group: 'clinic', icon: 'mdi-file-document-outline', label: 'nav.documents', show: auth.can('config.manage') },
    { to: '/settings/billing', group: 'clinic', icon: 'mdi-receipt-text-outline', label: 'nav.billingSettings', show: auth.can('config.manage') },
    { to: '/settings/code-sets', group: 'clinic', icon: 'mdi-book-open-variant', label: 'nav.codeSets', show: auth.can('config.manage') },
    { to: '/settings/import', group: 'settings', icon: 'mdi-database-import-outline', label: 'nav.import', show: auth.can('config.manage') || auth.can('users.manage') || auth.can('pharmacy.catalog') },
    { to: '/settings/export', group: 'settings', icon: 'mdi-database-export-outline', label: 'nav.export', show: auth.can('data.export') && auth.feature('dataExport') },
    { to: '/settings/audit', group: 'settings', icon: 'mdi-clipboard-text-clock-outline', label: 'nav.audit', show: auth.can('audit.read') },
    { to: '/account', group: 'settings', icon: 'mdi-account-circle-outline', label: 'nav.account', show: true },
  ].filter((i) => i.show),
);

// The current page is the item with the longest path that starts the URL: /patients/123 keeps
// "Patients" lit, and /cashier/receivables lights "Receivables" without lighting "Cashier".
const activeTo = computed(() => {
  const path = route.path;
  return nav.value
    .filter((i) => (i.to === '/' ? path === '/' : path === i.to || path.startsWith(`${i.to}/`)))
    .sort((a, b) => b.to.length - a.to.length)[0]?.to;
});

// ---- the narrow-screen drawer: Home and the setup wizard stand alone at the top; the rest sit under a label.
const sections = computed(() =>
  ([null, 'frontDesk', 'clinic', 'settings'] as const)
    .map((key) => ({ key, items: nav.value.filter((i) => i.group === key) }))
    .filter((sec) => sec.items.length),
);

// ---- the wide-screen bar: the everyday sections as pills, in this order; everything else in two menus.
// "My account" has its own place in the account menu.
const BAR = ['/', '/setup', '/patients', '/appointments', '/queue', '/encounters', '/visits', '/orders', '/pharmacy', '/cashier', '/reports'];
const barItems = computed(() => BAR.map((to) => nav.value.find((i) => i.to === to)).filter((i): i is NonNullable<typeof i> => !!i));
const barMenus = computed(() =>
  [
    { key: 'clinic', items: nav.value.filter((i) => !BAR.includes(i.to) && i.group !== 'settings') },
    { key: 'settings', items: nav.value.filter((i) => !BAR.includes(i.to) && i.group === 'settings' && i.to !== '/account') },
  ].filter((m) => m.items.length),
);

const initials = computed(() => (auth.me.value?.displayName ?? '').split(/\s+/).map((w) => w.match(/\p{L}/u)?.[0]).filter((c): c is string => !!c).slice(0, 2).join('').toLocaleUpperCase());

const { data: notifications, refresh: refreshNotifications } = useApi<{ id: string; title: string; body: string | null; readAt: string | null }[]>('/v1/notifications', { query: { unreadOnly: 'true' }, immediate: Boolean(auth.me.value) });
async function markRead(id: string) {
  await apiCall(`/v1/notifications/${id}/read`, { method: 'PATCH' });
  await refreshNotifications();
}
</script>

<template>
  <!-- Narrow screens: the grouped list in a drawer. -->
  <VNavigationDrawer v-if="!lgAndUp" v-model="drawer" temporary class="ucms-nav" :width="290" :aria-label="t('nav.main')">
    <div class="d-flex align-center ga-3 px-5 pt-5 pb-3">
      <BrandMark />
      <span class="text-title-large font-weight-bold">{{ t('app.name') }}</span>
    </div>
    <VList nav density="comfortable" class="px-3 py-2">
      <template v-for="sec in sections" :key="sec.key ?? 'top'">
        <VListSubheader v-if="sec.key">{{ t(`nav.groups.${sec.key}`) }}</VListSubheader>
        <VListItem v-for="item in sec.items" :key="item.to" :to="item.to" :prepend-icon="item.icon" :title="t(item.label)" :active="item.to === activeTo" />
      </template>
    </VList>
  </VNavigationDrawer>

  <header class="ucms-bar-wrap">
    <div class="ucms-bar">
      <VBtn v-if="!lgAndUp" icon variant="text" :aria-label="t('nav.toggle')" :aria-expanded="drawer" data-testid="nav-toggle" @click="drawer = !drawer">
        <VIcon icon="mdi-menu" />
      </VBtn>
      <NuxtLink to="/" class="ucms-brand" :aria-label="`${t('app.name')}, ${t('nav.home')}`">
        <BrandMark />
        <span class="ucms-brand__name">{{ t('app.name') }}</span>
      </NuxtLink>

      <nav v-if="lgAndUp" class="ucms-bar__nav" :aria-label="t('nav.main')">
        <NuxtLink v-for="item in barItems" :key="item.to" :to="item.to" class="ucms-pill" :class="{ 'ucms-pill--active': item.to === activeTo }" :aria-current="item.to === activeTo ? 'page' : undefined">{{ t(item.label) }}</NuxtLink>
        <VMenu v-for="m in barMenus" :key="m.key" location="bottom start" :offset="8">
          <template #activator="{ props: menu }">
            <button v-bind="menu" type="button" class="ucms-pill" :class="{ 'ucms-pill--active': m.items.some((i) => i.to === activeTo) }" :data-testid="`nav-menu-${m.key}`">
              {{ t(`nav.groups.${m.key}`) }}
              <VIcon icon="mdi-chevron-down" size="18" aria-hidden="true" />
            </button>
          </template>
          <VList nav density="comfortable" class="ucms-menu-list">
            <VListItem v-for="item in m.items" :key="item.to" :to="item.to" :prepend-icon="item.icon" :title="t(item.label)" :active="item.to === activeTo" />
          </VList>
        </VMenu>
      </nav>
      <VSpacer v-else />

      <div class="ucms-bar__actions">
        <VChip v-if="auth.me.value?.breakGlassActive" color="clinical-allergy" variant="flat" prepend-icon="mdi-alert">{{ t('breakGlass.activeBadge') }}</VChip>
        <VMenu v-if="canSearchPatients" v-model="searchOpen" :close-on-content-click="false" location="bottom end" :offset="8">
          <template #activator="{ props: menu }">
            <VBtn v-bind="menu" icon variant="outlined" class="ucms-round" :aria-label="t('nav.searchPlaceholder')" data-testid="global-search-open">
              <VIcon icon="mdi-magnify" />
            </VBtn>
          </template>
          <VCard class="pa-3" :width="lgAndUp ? 420 : 300">
            <VTextField
              v-model="search"
              type="search"
              density="comfortable"
              hide-details
              single-line
              autofocus
              prepend-inner-icon="mdi-magnify"
              enterkeyhint="search"
              :placeholder="t('nav.searchPlaceholder')"
              :aria-label="t('nav.searchPlaceholder')"
              data-testid="global-search"
              @keydown.enter="searchPatients"
            />
          </VCard>
        </VMenu>
        <VMenu location="bottom end" :offset="8">
          <template #activator="{ props: menu }">
            <VBtn v-bind="menu" icon variant="outlined" class="ucms-round" :aria-label="t('notifications.title')">
              <VBadge :content="notifications?.length ?? 0" :model-value="(notifications?.length ?? 0) > 0" color="error">
                <VIcon icon="mdi-bell-outline" />
              </VBadge>
            </VBtn>
          </template>
          <VList width="360" density="compact">
            <VListItem v-if="!notifications?.length" :title="t('notifications.empty')" />
            <VListItem v-for="n in notifications ?? []" :key="n.id" :title="n.title" :subtitle="n.body ?? undefined" lines="three" @click="markRead(n.id)" />
          </VList>
        </VMenu>
        <ThemeToggle />
        <VMenu location="bottom end" :offset="8">
          <template #activator="{ props: menu }">
            <button v-bind="menu" type="button" class="ucms-avatar" :aria-label="t('nav.accountMenu', { name: auth.me.value?.displayName ?? '' })" data-testid="account-menu">
              <template v-if="initials">{{ initials }}</template>
              <VIcon v-else icon="mdi-account" aria-hidden="true" />
            </button>
          </template>
          <VList density="comfortable" nav>
            <VListItem :title="auth.me.value?.displayName" :subtitle="auth.me.value?.email" class="ucms-menu-head" />
            <VDivider class="my-1" />
            <VListItem to="/account" prepend-icon="mdi-account-cog-outline" :title="t('nav.account')" />
            <VListSubheader>{{ t('nav.language') }}</VListSubheader>
            <VListItem v-for="l in locales" :key="typeof l === 'string' ? l : l.code" :prepend-icon="locale === (typeof l === 'string' ? l : l.code) ? 'mdi-check' : 'mdi-blank'" :title="typeof l === 'string' ? l : l.name" :active="locale === (typeof l === 'string' ? l : l.code)" @click="setLocale(typeof l === 'string' ? l : l.code)" />
            <VDivider class="my-1" />
            <VListItem prepend-icon="mdi-logout" :title="t('auth.signOut')" @click="auth.logout()" />
          </VList>
        </VMenu>
      </div>
    </div>
  </header>

  <VMain>
    <VContainer fluid class="pa-4 pa-sm-6">
      <VAlert v-if="auth.me.value?.legalPending && !auth.can('legal.accept')" type="info" variant="tonal" density="compact" class="mb-4" :text="t('legal.pendingForOthers')" />
      <VAlert v-else-if="auth.me.value?.legalPending" type="warning" variant="tonal" density="compact" class="mb-4">
        {{ t('legal.pendingBanner') }}
        <template #append><VBtn size="small" variant="text" to="/legal/accept">{{ t('legal.review') }}</VBtn></template>
      </VAlert>
      <VAlert v-if="auth.me.value?.organizationStatus === 'setup' && !auth.can('organization.manage')" type="info" variant="tonal" density="compact" class="mb-4" :text="t('setup.inProgressForOthers')" />
      <slot />
    </VContainer>
  </VMain>
</template>
