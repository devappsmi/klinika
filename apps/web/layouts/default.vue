<script setup lang="ts">
/**
 * Application shell ("Sky" look, 8 Nov 2026): a grouped navigation panel that floats on the
 * light-blue page and folds into an icon rail, a 72 px top bar with a patient-search pill, and a
 * drawer on narrow screens. The rail keeps the "02 Patient Shell" behaviour (Arah-Design-UI):
 * see `inPatient` below.
 */
import { useDisplay } from 'vuetify';

const { t, locale, setLocale } = useI18n();
const auth = useAuth();
const route = useRoute();
// Patient Shell (Arah Design 02): opening a patient or an encounter folds the main navigation
// into an icon rail so the patient's own band and tabs get the width. The toggle still works.
const inPatient = (path: string) => /^\/(patients|encounters|invoices)\/[^/]+/.test(path);
const rail = ref(inPatient(route.path));
watch(() => route.path, (p, prev) => { if (inPatient(p) !== inPatient(prev ?? '')) rail.value = inPatient(p); });

// Wide screens: the sidebar is always there (full or rail). Narrow screens: a drawer that
// opens from the menu button and closes when a page is chosen.
const { mdAndUp } = useDisplay();
const drawer = ref(false);
const isRail = computed(() => mdAndUp.value && rail.value);
function toggleNav() {
  if (mdAndUp.value) rail.value = !rail.value;
  else drawer.value = !drawer.value;
}
watch(() => route.path, () => { drawer.value = false; });

// Patient search from anywhere: hands the text to the patient register, which runs the search.
const search = ref('');
const canSearchPatients = computed(() => auth.can('patients.read') || auth.can('patients.read_limited'));
async function searchPatients() {
  const q = search.value.trim();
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

// Home and the setup wizard stand alone at the top; the rest sit under a label.
const sections = computed(() =>
  ([null, 'frontDesk', 'clinic', 'settings'] as const)
    .map((key) => ({ key, items: nav.value.filter((i) => i.group === key) }))
    .filter((sec) => sec.items.length),
);

const { data: notifications, refresh: refreshNotifications } = useApi<{ id: string; title: string; body: string | null; readAt: string | null }[]>('/v1/notifications', { query: { unreadOnly: 'true' }, immediate: Boolean(auth.me.value) });
async function markRead(id: string) {
  await apiCall(`/v1/notifications/${id}/read`, { method: 'PATCH' });
  await refreshNotifications();
}
</script>

<template>
  <!-- Wide screens: a transparent drawer reserves the width (panel + 20 px margin all round) and the pale-blue panel
       floats in it. Narrow screens: an ordinary drawer holding the same panel. -->
  <VNavigationDrawer :model-value="mdAndUp || drawer" class="ucms-nav" :class="{ 'ucms-nav--floating': mdAndUp }" :rail="isRail" :permanent="mdAndUp" :temporary="!mdAndUp" :rail-width="120" :width="mdAndUp ? 295 : 275" :aria-label="t('nav.main')" @update:model-value="(v) => (drawer = v)">
    <div class="ucms-nav__panel">
      <div class="d-flex align-center ga-3 px-5 pt-5 pb-3">
        <BrandMark />
        <span v-if="!isRail" class="text-title-large font-weight-bold">{{ t('app.name') }}</span>
      </div>
      <VList nav density="comfortable" class="px-3 py-2">
        <template v-for="sec in sections" :key="sec.key ?? 'top'">
          <template v-if="sec.key">
            <VListSubheader v-if="!isRail">{{ t(`nav.groups.${sec.key}`) }}</VListSubheader>
            <VDivider v-else class="my-2" />
          </template>
          <VTooltip v-for="item in sec.items" :key="item.to" :text="t(item.label)" location="end" :disabled="!isRail">
            <template #activator="{ props: tip }">
              <VListItem v-bind="tip" :to="item.to" :prepend-icon="item.icon" :title="t(item.label)" :active="item.to === activeTo" />
            </template>
          </VTooltip>
        </template>
      </VList>
    </div>
  </VNavigationDrawer>

  <VAppBar flat height="72" class="ucms-topbar ucms-topbar--page">
    <VAppBarNavIcon :aria-label="t('nav.toggle')" @click="toggleNav" />
    <VTextField
      v-if="canSearchPatients"
      v-model="search"
      class="ucms-topsearch ml-1"
      type="search"
      density="comfortable"
      hide-details
      single-line
      prepend-inner-icon="mdi-magnify"
      enterkeyhint="search"
      :placeholder="t('nav.searchPlaceholder')"
      :aria-label="t('nav.searchPlaceholder')"
      data-testid="global-search"
      @keydown.enter="searchPatients"
    />
    <VSpacer />
    <VChip v-if="auth.me.value?.breakGlassActive" color="clinical-allergy" variant="flat" class="mr-3" prepend-icon="mdi-alert">{{ t('breakGlass.activeBadge') }}</VChip>
    <VMenu>
      <template #activator="{ props }">
        <VBtn v-bind="props" icon variant="text" :aria-label="t('notifications.title')">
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
    <VBtnToggle :model-value="locale" density="compact" variant="outlined" mandatory class="mx-2 d-none d-sm-flex" @update:model-value="(v) => setLocale(v)">
      <VBtn value="en" size="small">EN</VBtn>
      <VBtn value="pseudo" size="small">ⓟⓢ</VBtn>
    </VBtnToggle>
    <ThemeToggle />
    <VMenu>
      <template #activator="{ props }">
        <VBtn v-bind="props" variant="text" prepend-icon="mdi-account-circle" class="px-2 px-sm-3" :aria-label="auth.me.value?.displayName">
          <span class="d-none d-sm-inline">{{ auth.me.value?.displayName }}</span>
        </VBtn>
      </template>
      <VList density="compact">
        <VListItem to="/account" prepend-icon="mdi-account-cog-outline" :title="t('nav.account')" />
        <VListItem prepend-icon="mdi-logout" :title="t('auth.signOut')" @click="auth.logout()" />
      </VList>
    </VMenu>
  </VAppBar>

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
