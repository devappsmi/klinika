<script setup lang="ts">
/**
 * Placeholder shell until the Sneat layout (@layouts) is dropped in (OD-20).
 * Rail width 84px mirrors Sneat's $layout-vertical-nav-collapsed-width so the
 * "02 Patient Shell" direction (Arah-Design-UI) can be built on top later.
 */
const { t, locale, setLocale } = useI18n();
const auth = useAuth();
const route = useRoute();
// Patient Shell (Arah Design 02): opening a patient or an encounter folds the main navigation
// into an icon rail so the patient's own band and tabs get the width. The toggle still works.
const inPatient = (path: string) => /^\/(patients|encounters|invoices)\/[^/]+/.test(path);
const rail = ref(inPatient(route.path));
watch(() => route.path, (p, prev) => { if (inPatient(p) !== inPatient(prev ?? '')) rail.value = inPatient(p); });

const nav = computed(() =>
  [
    { to: '/', icon: 'mdi-view-dashboard-outline', label: 'nav.home', show: true },
    { to: '/patients', icon: 'mdi-account-search-outline', label: 'nav.patients', show: auth.can('patients.read') || auth.can('patients.read_limited') },
    { to: '/appointments', icon: 'mdi-calendar-clock', label: 'nav.appointments', show: auth.can('appointments.read') },
    { to: '/queue', icon: 'mdi-human-queue', label: 'nav.queue', show: auth.can('queue.manage') || auth.can('clinical.read') },
    { to: '/encounters', icon: 'mdi-stethoscope', label: 'nav.encounters', show: auth.can('clinical.read') },
    { to: '/pharmacy', icon: 'mdi-mortar-pestle-plus', label: 'nav.pharmacy', show: auth.can('pharmacy.read') },
    { to: '/cashier', icon: 'mdi-cash-register', label: 'nav.cashier', show: auth.can('billing.invoice.create') || auth.can('billing.payment.record') },
    { to: '/cashier/receivables', icon: 'mdi-account-cash-outline', label: 'nav.receivables', show: auth.can('billing.invoice.read') || auth.can('reports.full') },
    { to: '/reports', icon: 'mdi-chart-box-outline', label: 'nav.reports', show: ['reports.aggregate', 'reports.own_activity', 'reports.pharmacy', 'reports.cashier', 'reports.full'].some((p) => auth.can(p)) },
    { to: '/setup', icon: 'mdi-flag-checkered', label: 'nav.setup', show: auth.can('organization.manage') && auth.me.value?.organizationStatus === 'setup' },
    { to: '/settings/organization', icon: 'mdi-hospital-building', label: 'nav.organization', show: auth.can('organization.read') },
    { to: '/settings/localization', icon: 'mdi-translate', label: 'nav.localization', show: auth.can('config.read') || auth.can('config.manage') },
    { to: '/settings/regulatory', icon: 'mdi-gavel', label: 'nav.regulatory', show: auth.can('config.read') || auth.can('config.manage') },
    { to: '/settings/users', icon: 'mdi-account-multiple-outline', label: 'nav.users', show: auth.can('users.read') || auth.can('users.manage') },
    { to: '/settings/roles', icon: 'mdi-shield-account-outline', label: 'nav.roles', show: auth.can('roles.read') || auth.can('roles.manage') },
    { to: '/settings/practitioners', icon: 'mdi-card-account-details-outline', label: 'nav.practitioners', show: auth.can('users.read') || auth.can('users.manage') },
    { to: '/settings/schedules', icon: 'mdi-calendar-account', label: 'nav.schedules', show: auth.can('config.manage') || auth.can('appointments.own_schedule') || auth.can('appointments.manage') },
    { to: '/settings/medications', icon: 'mdi-pill', label: 'nav.medications', show: auth.can('pharmacy.catalog') },
    { to: '/settings/services', icon: 'mdi-tag-text-outline', label: 'nav.services', show: auth.can('config.manage') },
    { to: '/settings/payers', icon: 'mdi-shield-account-variant-outline', label: 'nav.payers', show: auth.can('config.manage') },
    { to: '/settings/consents', icon: 'mdi-file-sign', label: 'nav.consents', show: auth.can('config.manage') },
    { to: '/settings/documents', icon: 'mdi-file-document-outline', label: 'nav.documents', show: auth.can('config.manage') },
    { to: '/settings/billing', icon: 'mdi-receipt-text-outline', label: 'nav.billingSettings', show: auth.can('config.manage') },
    { to: '/settings/code-sets', icon: 'mdi-book-open-variant', label: 'nav.codeSets', show: auth.can('config.manage') },
    { to: '/settings/import', icon: 'mdi-database-import-outline', label: 'nav.import', show: auth.can('config.manage') || auth.can('users.manage') || auth.can('pharmacy.catalog') },
    { to: '/settings/export', icon: 'mdi-database-export-outline', label: 'nav.export', show: auth.can('data.export') && auth.feature('dataExport') },
    { to: '/settings/audit', icon: 'mdi-clipboard-text-clock-outline', label: 'nav.audit', show: auth.can('audit.read') },
    { to: '/account', icon: 'mdi-account-circle-outline', label: 'nav.account', show: true },
  ].filter((i) => i.show),
);

const { data: notifications, refresh: refreshNotifications } = useApi<{ id: string; title: string; body: string | null; readAt: string | null }[]>('/v1/notifications', { query: { unreadOnly: 'true' }, immediate: Boolean(auth.me.value) });
async function markRead(id: string) {
  await apiCall(`/v1/notifications/${id}/read`, { method: 'PATCH' });
  await refreshNotifications();
}
</script>

<template>
  <VNavigationDrawer :rail="rail" permanent rail-width="84" width="260">
    <VListItem class="py-3" prepend-icon="mdi-plus-box" :title="t('app.name')" />
    <VDivider />
    <VList density="comfortable" nav color="primary">
      <VTooltip v-for="item in nav" :key="item.to" :text="t(item.label)" location="end" :disabled="!rail">
        <template #activator="{ props: tip }">
          <VListItem v-bind="tip" :to="item.to" :prepend-icon="item.icon" :title="t(item.label)" :exact="item.to === '/'" />
        </template>
      </VTooltip>
    </VList>
  </VNavigationDrawer>

  <VAppBar flat border="b">
    <VAppBarNavIcon @click="rail = !rail" />
    <VSpacer />
    <VChip v-if="auth.me.value?.breakGlassActive" color="clinical-allergy" variant="flat" class="mr-3" prepend-icon="mdi-alert">{{ t('breakGlass.activeBadge') }}</VChip>
    <VMenu>
      <template #activator="{ props }">
        <VBtn v-bind="props" icon variant="text">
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
    <VBtnToggle :model-value="locale" density="compact" variant="outlined" mandatory class="mx-3" @update:model-value="(v) => setLocale(v)">
      <VBtn value="en" size="small">EN</VBtn>
      <VBtn value="pseudo" size="small">ⓟⓢ</VBtn>
    </VBtnToggle>
    <VMenu>
      <template #activator="{ props }">
        <VBtn v-bind="props" variant="text" prepend-icon="mdi-account-circle">{{ auth.me.value?.displayName }}</VBtn>
      </template>
      <VList density="compact">
        <VListItem to="/account" prepend-icon="mdi-account-cog-outline" :title="t('nav.account')" />
        <VListItem prepend-icon="mdi-logout" :title="t('auth.signOut')" @click="auth.logout()" />
      </VList>
    </VMenu>
  </VAppBar>

  <VMain>
    <VContainer fluid class="pa-6">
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
