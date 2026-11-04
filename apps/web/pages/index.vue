<script setup lang="ts">
import type { Dashboard } from '~/composables/useReports';

/**
 * Home (FR-ADM-008): today at the site, in the sections the caller's role works in — front
 * desk, my clinical day, pharmacy, cashier — and, for the manager and the administrator, the
 * clinic's figures with a 14-day trend. Counts only: each tile opens the worklist with the names.
 */
const { t } = useI18n();
const auth = useAuth();
const { fmt, bundle } = useLocalization();
useHead({ title: t('nav.home') });

const route = useRoute();
// Multi-site clinics: the site the figures are for (default: the user's default site).
const siteId = ref<string | null>(typeof route.query.site === 'string' ? route.query.site : null);
const { data: sites } = useApi<{ id: string; name: string; status: string }[]>('/v1/sites', { immediate: auth.can('sites.read') });
const mySites = computed(() => (sites.value ?? []).filter((s) => s.status === 'active' && (auth.me.value?.siteIds == null || auth.me.value.siteIds.includes(s.id))));
const siteName = computed(() => (mySites.value.length > 1 ? mySites.value.find((s) => s.id === data.value?.siteId)?.name : undefined));
watch(siteId, (v) => { void navigateTo({ query: v ? { site: v } : {} }, { replace: true }); });
const { data, error, refresh, status } = useApi<Dashboard>('/v1/dashboard', { query: computed(() => (siteId.value ? { siteId: siteId.value } : {})) });
const { data: health } = useApi<{ status: string; db: boolean }>('/health/ready');
// Keep the numbers current while the page is open; a refetch keeps the previous figures on screen.
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => { timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 60_000); });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });

const f = useReportFormat(computed(() => data.value ?? null));
const money = (v: number) => f.money(v);
type Tile = { key: string; value: string; to?: string; tone?: 'warning' | 'error' };
const sections = computed(() => {
  const d = data.value;
  if (!d) return [];
  const n = (v: number) => fmt.value.number(v);
  const out: { key: string; icon: string; tiles: Tile[] }[] = [];
  if (d.clinical) out.push({ key: 'clinical', icon: 'mdi-stethoscope', tiles: [
    { key: 'queueWaiting', value: n(d.clinical.queueWaiting), to: '/queue' },
    { key: 'visitsToday', value: n(d.clinical.visitsToday), to: '/encounters' },
    { key: 'signedToday', value: n(d.clinical.signedToday), to: '/encounters' },
    { key: 'openCharts', value: n(d.clinical.openCharts), to: '/encounters', tone: d.clinical.openCharts > 0 ? 'warning' : undefined },
    { key: 'appointmentsToday', value: n(d.clinical.appointmentsToday), to: '/appointments' },
  ] });
  if (d.front) out.push({ key: 'front', icon: 'mdi-desk', tiles: [
    { key: 'appointments', value: n(d.front.appointments), to: '/appointments' },
    { key: 'appointmentsExpected', value: n(d.front.appointmentsExpected), to: '/appointments' },
    { key: 'appointmentsArrived', value: n(d.front.appointmentsArrived), to: '/appointments' },
    { key: 'noShows', value: n(d.front.noShows), to: '/appointments' },
    { key: 'queueWaiting', value: n(d.front.queueWaiting), to: '/queue' },
    { key: 'queueInConsultation', value: n(d.front.queueInConsultation), to: '/queue' },
    { key: 'queueCompleted', value: n(d.front.queueCompleted), to: '/queue' },
    { key: 'patientsRegistered', value: n(d.front.patientsRegistered), to: auth.can('patients.read') ? '/patients' : undefined },
  ] });
  if (d.pharmacy) out.push({ key: 'pharmacy', icon: 'mdi-mortar-pestle-plus', tiles: [
    { key: 'prescriptionsOpen', value: n(d.pharmacy.prescriptionsOpen), to: '/pharmacy' },
    { key: 'dispensedToday', value: n(d.pharmacy.dispensedToday), to: '/pharmacy?tab=done' },
    { key: 'lowStock', value: n(d.pharmacy.lowStock), to: '/pharmacy?tab=stock&filter=low', tone: d.pharmacy.lowStock > 0 ? 'warning' : undefined },
    { key: 'nearExpiry', value: n(d.pharmacy.nearExpiry), to: '/pharmacy?tab=stock&filter=near_expiry', tone: d.pharmacy.nearExpiry > 0 ? 'warning' : undefined },
    { key: 'expired', value: n(d.pharmacy.expired), to: '/pharmacy?tab=stock&filter=expired', tone: d.pharmacy.expired > 0 ? 'error' : undefined },
  ] });
  if (d.cashier) out.push({ key: 'cashier', icon: 'mdi-cash-register', tiles: [
    { key: 'toBill', value: n(d.cashier.toBill), to: '/cashier' },
    { key: 'drafts', value: n(d.cashier.drafts), to: '/cashier' },
    { key: 'openBalances', value: `${n(d.cashier.openBalances)} · ${money(d.cashier.openBalancesMinor)}`, to: '/cashier' },
    ...(d.cashier.collectedTodayMinor !== undefined ? [{ key: 'collectedToday', value: money(d.cashier.collectedTodayMinor), to: '/cashier/closing' }] : []),
    { key: 'myCollectedToday', value: money(d.cashier.myCollectedTodayMinor), to: '/cashier/closing' },
  ] });
  return out;
});

const trend = computed(() => data.value?.finance?.trend ?? []);
const dayLabel = (d: string, i: number) => new Intl.DateTimeFormat(bundle.value.locale, { day: 'numeric', ...(i === 0 || d.endsWith('-01') ? { month: 'short' } : {}), timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
const trendDays = computed(() => trend.value.map((x, i) => ({ key: x.day, label: dayLabel(x.day, i), tooltip: f.day(x.day) })));
const visitPoints = computed(() => trend.value.map((x, i) => ({ ...trendDays.value[i]!, value: x.visits })));
const moneySeries = computed(() => [
  { name: t('dashboard.finance.invoiced'), values: trend.value.map((x) => x.invoicedMinor) },
  { name: t('dashboard.finance.collected'), values: trend.value.map((x) => x.collectedMinor) },
]);
// The report a figure comes from, for the same site.
const reportLink = (report: string, period = 'today') => ({ path: '/reports', query: { report, period, site: data.value?.siteId } });
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-1">
    <h1 class="text-h5">{{ t('dashboard.title') }}</h1>
    <span v-if="data" class="text-body-2 text-medium-emphasis">{{ f.day(data.today) }}<template v-if="siteName"> · {{ siteName }}</template></span>
    <VSpacer />
    <VSelect v-if="mySites.length > 1" :model-value="siteId ?? data?.siteId ?? null" :items="mySites.map((s) => ({ value: s.id, title: s.name }))" :label="t('dashboard.site')" density="compact" variant="outlined" hide-details style="max-width: 220px" data-testid="dash-site" @update:model-value="(v) => (siteId = v)" />
    <VChip v-if="health && (health.status !== 'ok' || !health.db)" color="warning" size="small" prepend-icon="mdi-alert-outline">{{ t('home.status.degraded') }}</VChip>
    <VBtn variant="text" prepend-icon="mdi-refresh" :loading="status === 'pending' && !!data" @click="refresh()">{{ t('actions.refresh') }}</VBtn>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('home.welcome', { name: auth.me.value?.displayName ?? '' }) }}</p>

  <VAlert v-if="error && !data" type="error" variant="tonal" :text="t('home.apiUnreachable')" />
  <VSkeletonLoader v-else-if="!data" type="card, card" />
  <template v-else>
    <VAlert v-if="!sections.length && !data.finance" type="info" variant="tonal" class="mb-4" :text="t('dashboard.empty')" />

    <VCard v-for="s in sections" :key="s.key" class="mb-4" :data-testid="`dash-${s.key}`">
      <VCardTitle class="d-flex align-center text-subtitle-1"><VIcon :icon="s.icon" size="small" class="mr-2" />{{ t(`dashboard.${s.key}.title`) }}</VCardTitle>
      <VCardText>
        <VRow dense>
          <VCol v-for="tile in s.tiles" :key="tile.key" cols="6" sm="4" md="3" lg="">
            <VCard :to="tile.to" variant="tonal" :color="tile.tone" class="h-100" :data-testid="`dash-${s.key}-${tile.key}`">
              <VCardText class="py-3">
                <div class="text-caption">{{ t(`dashboard.${s.key}.${tile.key}`) }}</div>
                <div class="text-h6 font-weight-medium">{{ tile.value }}</div>
              </VCardText>
            </VCard>
          </VCol>
        </VRow>
      </VCardText>
    </VCard>

    <template v-if="data.finance">
      <div class="d-flex align-center mb-2 mt-2">
        <h2 class="text-subtitle-1 font-weight-medium">{{ t('dashboard.finance.title') }}</h2>
        <VSpacer />
        <VBtn variant="text" size="small" append-icon="mdi-arrow-right" to="/reports" data-testid="dash-open-reports">{{ t('dashboard.finance.openReports') }}</VBtn>
      </div>
      <VRow dense class="mb-2" data-testid="dash-finance">
        <VCol cols="12" md="6">
          <VCard class="h-100">
            <VCardTitle class="text-subtitle-2 text-medium-emphasis">{{ t('dashboard.finance.today') }}</VCardTitle>
            <VCardText class="d-flex flex-wrap ga-6">
              <NuxtLink :to="reportLink('revenue')" class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.invoiced') }}</span><span class="text-h5" data-testid="dash-today-invoiced">{{ money(data.finance.today.invoicedMinor) }}</span></NuxtLink>
              <NuxtLink :to="reportLink('payments')" class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.collected') }}</span><span class="text-h5">{{ money(data.finance.today.collectedMinor) }}</span></NuxtLink>
              <NuxtLink :to="reportLink('visits')" class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.visits') }}</span><span class="text-h5">{{ fmt.number(data.finance.today.visits) }}</span></NuxtLink>
              <span class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.newPatients') }}</span><span class="text-h5">{{ fmt.number(data.finance.today.newPatients) }}</span></span>
            </VCardText>
          </VCard>
        </VCol>
        <VCol cols="12" md="6">
          <VCard class="h-100">
            <VCardTitle class="text-subtitle-2 text-medium-emphasis">{{ t('dashboard.finance.month', { from: f.day(data.finance.month.from) }) }}</VCardTitle>
            <VCardText class="d-flex flex-wrap ga-6">
              <NuxtLink :to="reportLink('revenue', 'thisMonth')" class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.invoiced') }}</span><span class="text-h5">{{ money(data.finance.month.invoicedMinor) }}</span></NuxtLink>
              <NuxtLink :to="reportLink('payments', 'thisMonth')" class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.collected') }}</span><span class="text-h5">{{ money(data.finance.month.collectedMinor) }}</span></NuxtLink>
              <NuxtLink :to="reportLink('visits', 'thisMonth')" class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.visits') }}</span><span class="text-h5">{{ fmt.number(data.finance.month.visits) }}</span></NuxtLink>
              <NuxtLink :to="reportLink('receivables')" class="dash-figure"><span class="text-caption">{{ t('dashboard.finance.receivables') }}</span><span class="text-h5">{{ money(data.finance.receivables.patientMinor + data.finance.receivables.payerMinor) }}</span></NuxtLink>
            </VCardText>
          </VCard>
        </VCol>
        <VCol cols="12" lg="5">
          <VCard class="h-100">
            <VCardTitle class="text-subtitle-1">{{ t('dashboard.finance.trendVisits') }}</VCardTitle>
            <VCardText><ReportsColumnChart :points="visitPoints" :format="f.number" :axis-format="f.axisCount" integer :height="190" :caption="t('dashboard.finance.trendVisits')" /></VCardText>
          </VCard>
        </VCol>
        <VCol cols="12" lg="7">
          <VCard class="h-100">
            <VCardTitle class="text-subtitle-1">{{ t('dashboard.finance.trendMoney') }}</VCardTitle>
            <VCardText><ReportsLineChart :labels="trendDays" :series="moneySeries" :format="money" :axis-format="f.axisMoney" :height="190" :caption="t('dashboard.finance.trendMoney')" /></VCardText>
          </VCard>
        </VCol>
      </VRow>
    </template>
  </template>
</template>

<style scoped>
.dash-figure {
  display: flex;
  flex-direction: column;
  color: inherit;
  text-decoration: none;
  min-width: 120px;
}
a.dash-figure:hover .text-h5 {
  text-decoration: underline;
  text-underline-offset: 3px;
}
</style>
