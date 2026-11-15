<script setup lang="ts">
import type { Dashboard } from '~/composables/useReports';
import { greetingPeriod, hasSignal, hourIn, owedSplit, trendDelta } from '~/utils/home-metrics';

/**
 * Home (FR-ADM-008): today at the site, in the sections the caller's role works in — front
 * desk, my clinical day, pharmacy, cashier — and, for the manager and the administrator, the
 * clinic's figures with a 14-day trend. Counts only: each tile opens the worklist with the names.
 * Look ("Bento", 14 Nov 2026): a greeting, then tiles of different sizes: a big navy tile with the
 * day's headline figure (and the 14-day bars when the caller sees the clinic's figures), up to three
 * tinted tiles with the figures that wait for the caller, a coral "needs attention" tile, a trend
 * card with a Money / Visits switch and the owed balances. Everything drawn comes from
 * /v1/dashboard: no figure is invented, and a change badge appears only where the 14-day trend
 * supports it (see utils/home-metrics.ts).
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
const NuxtLink = resolveComponent('NuxtLink');
const { data: health } = useApi<{ status: string; db: boolean }>('/health/ready');
// Keep the numbers current while the page is open; a refetch keeps the previous figures on screen.
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => { timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 60_000); });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });

const f = useReportFormat(computed(() => data.value ?? null));
const money = (v: number) => f.money(v);

// ---- greeting: the clinic's clock decides the greeting. The greeting is drawn only once the clock is
// known (from the dashboard answer), so it never flips.
const greeting = computed(() => (data.value ? t(`home.hero.${greetingPeriod(hourIn(data.value.timezone))}`, { name: auth.me.value?.displayName ?? '' }) : ''));
const canOpenQueue = computed(() => auth.can('queue.manage') || auth.can('clinical.read'));
type Tile = { key: string; value: string; to?: string; tone?: 'warning' | 'error' };
const sections = computed(() => {
  const d = data.value;
  if (!d) return [];
  const n = (v: number) => fmt.value.number(v);
  const out: { key: string; tiles: Tile[] }[] = [];
  if (d.clinical) out.push({ key: 'clinical', tiles: [
    { key: 'queueWaiting', value: n(d.clinical.queueWaiting), to: '/queue' },
    { key: 'visitsToday', value: n(d.clinical.visitsToday), to: '/encounters' },
    { key: 'signedToday', value: n(d.clinical.signedToday), to: '/encounters' },
    { key: 'openCharts', value: n(d.clinical.openCharts), to: '/encounters', tone: d.clinical.openCharts > 0 ? 'warning' : undefined },
    { key: 'appointmentsToday', value: n(d.clinical.appointmentsToday), to: '/appointments' },
  ] });
  if (d.front) out.push({ key: 'front', tiles: [
    { key: 'appointments', value: n(d.front.appointments), to: '/appointments' },
    { key: 'appointmentsExpected', value: n(d.front.appointmentsExpected), to: '/appointments' },
    { key: 'appointmentsArrived', value: n(d.front.appointmentsArrived), to: '/appointments' },
    { key: 'noShows', value: n(d.front.noShows), to: '/appointments' },
    { key: 'queueWaiting', value: n(d.front.queueWaiting), to: '/queue' },
    { key: 'queueInConsultation', value: n(d.front.queueInConsultation), to: '/queue' },
    { key: 'queueCompleted', value: n(d.front.queueCompleted), to: '/queue' },
    { key: 'patientsRegistered', value: n(d.front.patientsRegistered), to: auth.can('patients.read') ? '/patients' : undefined },
  ] });
  if (d.pharmacy) out.push({ key: 'pharmacy', tiles: [
    { key: 'prescriptionsOpen', value: n(d.pharmacy.prescriptionsOpen), to: '/pharmacy' },
    { key: 'dispensedToday', value: n(d.pharmacy.dispensedToday), to: '/pharmacy?tab=done' },
    { key: 'lowStock', value: n(d.pharmacy.lowStock), to: '/pharmacy?tab=stock&filter=low', tone: d.pharmacy.lowStock > 0 ? 'warning' : undefined },
    { key: 'nearExpiry', value: n(d.pharmacy.nearExpiry), to: '/pharmacy?tab=stock&filter=near_expiry', tone: d.pharmacy.nearExpiry > 0 ? 'warning' : undefined },
    { key: 'expired', value: n(d.pharmacy.expired), to: '/pharmacy?tab=stock&filter=expired', tone: d.pharmacy.expired > 0 ? 'error' : undefined },
  ] });
  if (d.cashier) out.push({ key: 'cashier', tiles: [
    { key: 'toBill', value: n(d.cashier.toBill), to: '/cashier' },
    { key: 'drafts', value: n(d.cashier.drafts), to: '/cashier' },
    { key: 'openBalances', value: `${n(d.cashier.openBalances)} · ${money(d.cashier.openBalancesMinor)}`, to: '/cashier' },
    ...(d.cashier.collectedTodayMinor !== undefined ? [{ key: 'collectedToday', value: money(d.cashier.collectedTodayMinor), to: '/cashier/closing' }] : []),
    { key: 'myCollectedToday', value: money(d.cashier.myCollectedTodayMinor), to: '/cashier/closing' },
  ] });
  return out;
});

// ---- tiles of the role sections: an icon per figure, a tint per position; amber / red only for warnings
const TILE_ICON: Record<string, string> = {
  queueWaiting: 'mdi-human-queue',
  visitsToday: 'mdi-stethoscope',
  signedToday: 'mdi-file-sign',
  openCharts: 'mdi-file-document-edit-outline',
  appointmentsToday: 'mdi-calendar-clock',
  appointments: 'mdi-calendar-clock',
  appointmentsExpected: 'mdi-calendar-question',
  appointmentsArrived: 'mdi-calendar-check',
  noShows: 'mdi-calendar-remove',
  queueInConsultation: 'mdi-doctor',
  queueCompleted: 'mdi-check-all',
  patientsRegistered: 'mdi-account-plus-outline',
  prescriptionsOpen: 'mdi-prescription',
  dispensedToday: 'mdi-pill',
  lowStock: 'mdi-package-down',
  nearExpiry: 'mdi-timer-sand',
  expired: 'mdi-calendar-alert',
  toBill: 'mdi-receipt-text-outline',
  drafts: 'mdi-file-edit-outline',
  openBalances: 'mdi-account-cash-outline',
  collectedToday: 'mdi-cash-multiple',
  myCollectedToday: 'mdi-cash',
};
const CALM_TONES = ['blue', 'cyan', 'green', 'violet'] as const;
const tileTone = (tile: Tile, i: number) => (tile.tone === 'warning' ? 'amber' : tile.tone === 'error' ? 'red' : CALM_TONES[i % CALM_TONES.length]!);

// The API sends 15 days: the last 14 are drawn; the whole run is what the change badges compare
// (two completed weeks and today, see utils/home-metrics.ts).
const TREND_SHOWN = 14;
const trendAll = computed(() => data.value?.finance?.trend ?? []);
const trend = computed(() => trendAll.value.slice(-TREND_SHOWN));
const view = ref<'money' | 'visits'>('money');
const visitSeries = computed(() => trend.value.map((x) => x.visits));
// Nothing in the last 14 days: say so, instead of drawing an empty chart.
const hasActivity = computed(() => hasSignal(trend.value.flatMap((x) => [x.visits, x.invoicedMinor, x.collectedMinor])));
const invoicedSeries = computed(() => trend.value.map((x) => x.invoicedMinor));
const collectedSeries = computed(() => trend.value.map((x) => x.collectedMinor));
const visitDelta = computed(() => trendDelta(trendAll.value.map((x) => x.visits)));
const invoicedDelta = computed(() => trendDelta(trendAll.value.map((x) => x.invoicedMinor)));
const collectedDelta = computed(() => trendDelta(trendAll.value.map((x) => x.collectedMinor)));
const deltaDays = computed(() => visitDelta.value?.days ?? invoicedDelta.value?.days ?? collectedDelta.value?.days);
const pct = (n: number) => new Intl.NumberFormat(bundle.value.locale, { style: 'percent', maximumFractionDigits: 0 }).format(n / 100);
// What finalized invoices still have outstanding, split between the patients and the payers.
const owed = computed(() => {
  const r = data.value?.finance?.receivables;
  return r ? owedSplit(r.patientMinor, r.payerMinor) : null;
});
const dayLabel = (d: string, i: number) => new Intl.DateTimeFormat(bundle.value.locale, { day: 'numeric', ...(i === 0 || d.endsWith('-01') ? { month: 'short' } : {}), timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
const trendDays = computed(() => trend.value.map((x, i) => ({ key: x.day, label: dayLabel(x.day, i), tooltip: f.day(x.day) })));
const visitPoints = computed(() => trend.value.map((x, i) => ({ ...trendDays.value[i]!, value: x.visits })));
const moneySeries = computed(() => [
  { name: t('dashboard.finance.invoiced'), values: trend.value.map((x) => x.invoicedMinor) },
  { name: t('dashboard.finance.collected'), values: trend.value.map((x) => x.collectedMinor) },
]);
// The report a figure comes from, for the same site.
const reportLink = (report: string, period = 'today') => ({ path: '/reports', query: { report, period, site: data.value?.siteId } });

// ---- the first row of tiles. The big navy tile is today's headline figure: the visits of the whole clinic
// (with the 14-day bars and the change badge) for the roles that see the clinic's figures, else the first
// figure of the caller's own role. The tinted tiles beside it are what waits for the caller; the headline
// figure is never repeated among them.
type Fig = { key: string; label: string; value: string; to?: string | Record<string, unknown> };
// A role that may not open the queue gets the figure without a link.
const queueTo = computed(() => (canOpenQueue.value ? '/queue' : undefined));
const heroFigure = computed<(Fig & { delta?: { pct: number; days: number }; bars?: number[] }) | null>(() => {
  const d = data.value;
  if (!d) return null;
  const n = (v: number) => fmt.value.number(v);
  // Bars only when the visits themselves moved (the activity check also counts money).
  if (d.finance) return { key: 'visitsToday', label: t('home.hero.visitsToday'), value: n(d.finance.today.visits), to: reportLink('visits'), delta: visitDelta.value, bars: hasSignal(visitSeries.value) ? visitSeries.value : undefined };
  // A clinician's own count says so: it must not read like the clinic's.
  if (d.clinical) return { key: 'visitsToday', label: t('dashboard.clinical.visitsToday'), value: n(d.clinical.visitsToday), to: '/encounters' };
  const waiting = d.front?.queueWaiting;
  if (waiting !== undefined) return { key: 'waiting', label: t('home.hero.waiting'), value: n(waiting), to: queueTo.value };
  if (d.pharmacy) return { key: 'toDispense', label: t('home.hero.toDispense'), value: n(d.pharmacy.prescriptionsOpen), to: '/pharmacy' };
  if (d.cashier) return { key: 'toBill', label: t('home.hero.toBill'), value: n(d.cashier.toBill), to: '/cashier' };
  return null;
});
const stackTiles = computed(() => {
  const d = data.value;
  if (!d) return [];
  const n = (v: number) => fmt.value.number(v);
  const all: Fig[] = [];
  // The clinic's queue for whoever sees the clinic's figures (the administrator, the manager), else the clinician's own
  // ("Waiting for me") when there is one, else the front desk's.
  if (d.finance && d.front) all.push({ key: 'waiting', label: t('home.hero.waiting'), value: n(d.front.queueWaiting), to: queueTo.value });
  else if (d.clinical) all.push({ key: 'waiting', label: t('dashboard.clinical.queueWaiting'), value: n(d.clinical.queueWaiting), to: queueTo.value });
  else if (d.front) all.push({ key: 'waiting', label: t('home.hero.waiting'), value: n(d.front.queueWaiting), to: queueTo.value });
  if (d.pharmacy) all.push({ key: 'toDispense', label: t('home.hero.toDispense'), value: n(d.pharmacy.prescriptionsOpen), to: '/pharmacy' });
  // The site's takings come only with the clinic's figures; a cashier sees their own.
  if (d.finance) all.push({ key: 'collectedToday', label: t('home.hero.collectedToday'), value: money(d.finance.today.collectedMinor), to: reportLink('payments') });
  else if (d.cashier) all.push({ key: 'myCollectedToday', label: t('dashboard.cashier.myCollectedToday'), value: money(d.cashier.myCollectedTodayMinor), to: '/cashier/closing' });
  if (d.clinical) all.push({ key: 'chartsToSign', label: t('home.hero.chartsToSign'), value: n(d.clinical.openCharts), to: '/encounters' });
  if (d.cashier) all.push({ key: 'toBill', label: t('home.hero.toBill'), value: n(d.cashier.toBill), to: '/cashier' });
  return all.filter((x) => x.key !== heroFigure.value?.key).slice(0, 3);
});
// Yellow, mint, white: the order of the mockup.
const STACK_TONES = ['sun', 'mint', 'plain'] as const;
const BAR_MAX_PX = 96;
const heroBars = computed(() => {
  const series = heroFigure.value?.bars;
  if (!series) return [];
  const max = Math.max(...series, 1);
  return series.map((v, i) => ({ key: i, h: Math.max(4, Math.round((v / max) * BAR_MAX_PX)), last: i === series.length - 1 }));
});
const heroBarsLabel = computed(() => {
  const s = heroFigure.value?.bars;
  return s?.length ? t('home.hero.barsLabel', { n: s.length, today: fmt.value.number(s[s.length - 1]!), max: fmt.value.number(Math.max(...s)) }) : '';
});
const heroBarsCaption = computed(() => {
  const s = heroFigure.value?.bars;
  return s?.length ? t('home.hero.barsCaption', { n: s.length, avg: new Intl.NumberFormat(bundle.value.locale, { maximumFractionDigits: 1 }).format(s.reduce((a, b) => a + b, 0) / s.length) }) : '';
});

// ---- "needs attention": only what is above zero, with the worklist each item comes from. A role with none of
// these sections (the manager) gets no tile: "nothing needs attention" would be false reassurance about data it never sees.
const attentionApplies = computed(() => !!(data.value?.clinical || data.value?.pharmacy || data.value?.front || data.value?.cashier));
const attention = computed(() => {
  const d = data.value;
  if (!d) return [];
  const out: { key: string; count: number; label: string; to: string }[] = [];
  const add = (section: string, key: string, count: number | undefined, to: string) => {
    if (count && count > 0) out.push({ key: `${section}-${key}`, count, label: t(`dashboard.${section}.${key}`), to });
  };
  add('clinical', 'openCharts', d.clinical?.openCharts, '/encounters');
  add('pharmacy', 'expired', d.pharmacy?.expired, '/pharmacy?tab=stock&filter=expired');
  add('pharmacy', 'nearExpiry', d.pharmacy?.nearExpiry, '/pharmacy?tab=stock&filter=near_expiry');
  add('pharmacy', 'lowStock', d.pharmacy?.lowStock, '/pharmacy?tab=stock&filter=low');
  add('front', 'noShows', d.front?.noShows, '/appointments');
  add('cashier', 'openBalances', d.cashier?.openBalances, '/cashier');
  return out;
});
</script>

<template>
  <section class="home-top" data-testid="home-hero">
    <h1 v-if="!data" class="home-top__sr">{{ t('nav.home') }}</h1>
    <div v-if="data" class="home-top__text">
      <div class="home-top__date">{{ f.day(data.today) }}<template v-if="siteName"> · {{ siteName }}</template></div>
      <h1 class="home-top__title">{{ greeting }}</h1>
    </div>
    <div class="home-top__actions">
      <VSelect v-if="mySites.length > 1" :model-value="siteId ?? data?.siteId ?? null" :items="mySites.map((s) => ({ value: s.id, title: s.name }))" :label="t('dashboard.site')" density="compact" variant="outlined" hide-details style="max-width: 220px" data-testid="dash-site" @update:model-value="(v) => (siteId = v)" />
      <VChip v-if="health && (health.status !== 'ok' || !health.db)" color="warning" size="small" prepend-icon="mdi-alert-outline">{{ t('home.status.degraded') }}</VChip>
      <VBtn variant="text" prepend-icon="mdi-refresh" :loading="status === 'pending' && !!data" @click="refresh()">{{ t('actions.refresh') }}</VBtn>
      <VBtn v-if="data && canOpenQueue" variant="outlined" color="primary" size="large" to="/queue" data-testid="home-open-queue">{{ t('home.openQueue') }}</VBtn>
      <VBtn v-if="data && auth.can('patients.write')" color="primary" size="large" :to="{ path: '/patients', query: { new: '1' } }" data-testid="home-new-patient">{{ t('home.newPatient') }}</VBtn>
    </div>
  </section>

  <VAlert v-if="error && !data" type="error" variant="tonal" :text="t('home.apiUnreachable')" />
  <VSkeletonLoader v-else-if="!data" type="card, card" />
  <template v-else>
    <VAlert v-if="!sections.length && !data.finance" type="info" variant="tonal" class="mb-4" :text="t('dashboard.empty')" />

    <section v-if="heroFigure" class="bento" data-testid="home-bento">
      <component :is="heroFigure.to ? NuxtLink : 'div'" v-bind="heroFigure.to ? { to: heroFigure.to } : {}" class="tile tile--navy" :class="{ 'tile--tall': heroBars.length }" :data-testid="`hero-${heroFigure.key}`">
        <div class="tile__row">
          <span class="tile__label">{{ heroFigure.label }}</span>
          <HomeDeltaBadge v-if="heroFigure.delta" solid :pct="heroFigure.delta.pct" :days="heroFigure.delta.days" />
        </div>
        <div class="tile__giant">{{ heroFigure.value }}</div>
        <div v-if="heroBars.length" class="bars" role="img" :aria-label="heroBarsLabel">
          <span v-for="b in heroBars" :key="b.key" class="bars__bar" :class="{ 'bars__bar--today': b.last }" :style="{ height: `${b.h}px` }" />
        </div>
        <div v-if="heroBars.length" class="tile__caption">{{ heroBarsCaption }}</div>
      </component>
      <div v-if="stackTiles.length" class="bento__stack">
        <component :is="tile.to ? NuxtLink : 'div'" v-for="(tile, i) in stackTiles" :key="tile.key" v-bind="tile.to ? { to: tile.to } : {}" class="tile" :class="`tile--${STACK_TONES[i]}`" :data-testid="`hero-${tile.key}`">
          <span class="tile__label">{{ tile.label }}</span>
          <span class="tile__value">{{ tile.value }}</span>
        </component>
      </div>
    </section>

    <HomeAttentionTile v-if="!data.finance && attentionApplies" class="mb-4" :items="attention" />

    <template v-if="data.finance">
      <div class="d-flex align-center mb-2">
        <h2 class="text-title-large font-weight-bold">{{ t('dashboard.finance.title') }}</h2>
        <VSpacer />
        <VBtn variant="text" size="small" append-icon="mdi-arrow-right" to="/reports" data-testid="dash-open-reports">{{ t('dashboard.finance.openReports') }}</VBtn>
      </div>

      <p v-if="deltaDays" class="text-body-small text-medium-emphasis mb-2" data-testid="dash-delta-legend">{{ t('dashboard.delta.legend', { days: deltaDays }) }}</p>

      <VRow class="mb-1" data-testid="dash-finance">
        <VCol cols="12" lg="7">
          <VCard class="h-100" data-testid="dash-activity">
            <VCardItem>
              <VCardTitle>{{ t('dashboard.activity.title') }}</VCardTitle>
              <VCardSubtitle class="text-wrap">{{ t(view === 'money' ? 'dashboard.activity.moneySubtitle' : 'dashboard.activity.visitsSubtitle') }}</VCardSubtitle>
              <template #append>
                <VBtnToggle v-model="view" mandatory color="primary" density="compact" variant="outlined" divided role="group" :aria-label="t('dashboard.activity.view')" data-testid="dash-view">
                  <VBtn value="money" size="small" :aria-pressed="view === 'money'">{{ t('dashboard.activity.money') }}</VBtn>
                  <VBtn value="visits" size="small" :aria-pressed="view === 'visits'">{{ t('dashboard.activity.visits') }}</VBtn>
                </VBtnToggle>
              </template>
            </VCardItem>
            <VCardText>
              <div class="text-body-small text-medium-emphasis mb-1">{{ t('dashboard.finance.today') }}</div>
              <div class="d-flex flex-wrap gc-8 gr-3 mb-4">
                <NuxtLink :to="reportLink('visits')" class="dash-figure"><span class="text-body-small">{{ t('dashboard.finance.visits') }}</span><span class="text-headline-small">{{ fmt.number(data.finance.today.visits) }}</span></NuxtLink>
                <span class="dash-figure"><span class="text-body-small">{{ t('dashboard.finance.newPatients') }}</span><span class="text-headline-small">{{ fmt.number(data.finance.today.newPatients) }}</span></span>
                <NuxtLink :to="reportLink('revenue')" class="dash-figure"><span class="text-body-small">{{ t('dashboard.finance.invoiced') }}</span><span class="text-headline-small" data-testid="dash-today-invoiced">{{ money(data.finance.today.invoicedMinor) }}</span></NuxtLink>
                <NuxtLink :to="reportLink('payments')" class="dash-figure"><span class="text-body-small">{{ t('dashboard.finance.collected') }}</span><span class="text-headline-small">{{ money(data.finance.today.collectedMinor) }}</span></NuxtLink>
              </div>
              <template v-if="hasActivity">
                <ReportsLineChart v-if="view === 'money'" :labels="trendDays" :series="moneySeries" :format="money" :axis-format="f.axisMoney" :height="300" :caption="t('dashboard.finance.trendMoney')" />
                <ReportsColumnChart v-else :points="visitPoints" :format="f.number" :axis-format="f.axisCount" integer :height="300" :caption="t('dashboard.finance.trendVisits')" />
              </template>
              <p v-else class="dash-empty text-body-medium text-medium-emphasis" data-testid="dash-activity-empty">{{ t('dashboard.activity.empty') }}</p>
            </VCardText>
          </VCard>
        </VCol>

        <VCol cols="12" lg="5">
          <div class="d-flex flex-column ga-4 h-100">
            <HomeAttentionTile v-if="attentionApplies" :items="attention" />
            <VCard v-if="owed" class="flex-grow-1" data-testid="dash-owed">
              <VCardItem><VCardTitle>{{ t('dashboard.owed.title') }}</VCardTitle></VCardItem>
              <VCardText>
                <div class="text-headline-small font-weight-semibold dash-money">{{ money(owed.total) }}</div>
                <p class="text-body-medium text-medium-emphasis mt-1">{{ owed.total > 0 ? t('dashboard.owed.hint') : t('dashboard.owed.none') }}</p>
                <div class="owed-bar mt-3" aria-hidden="true">
                  <span v-if="owed.patient > 0" class="owed-bar__patient" :style="{ width: `${owed.patientPct}%` }" />
                  <span v-if="owed.payer > 0" class="owed-bar__payer" :style="{ width: `${owed.payerPct}%` }" />
                </div>
                <div class="d-flex flex-wrap gc-6 gr-1 mt-2 text-body-medium">
                  <span><span class="owed-dot owed-dot--patient" />{{ t('dashboard.owed.patients') }} <strong>{{ money(owed.patient) }}</strong><template v-if="owed.total > 0"> · {{ pct(owed.patientPct) }}</template></span>
                  <span><span class="owed-dot owed-dot--payer" />{{ t('dashboard.owed.payers') }} <strong>{{ money(owed.payer) }}</strong><template v-if="owed.total > 0"> · {{ pct(owed.payerPct) }}</template></span>
                </div>
                <VBtn variant="text" size="small" class="mt-2 ms-n2" append-icon="mdi-arrow-right" :to="reportLink('receivables')">{{ t('dashboard.owed.open') }}</VBtn>
              </VCardText>
            </VCard>
          </div>
        </VCol>
      </VRow>

      <div class="text-body-medium text-medium-emphasis mt-3 mb-2">{{ t('dashboard.finance.month', { from: f.day(data.finance.month.from) }) }}</div>
      <VRow class="mb-4">
        <VCol cols="12" sm="6" xl="3">
          <HomeKpiCard tone="blue" icon="mdi-receipt-text-outline" :value="money(data.finance.month.invoicedMinor)" :label="t('dashboard.kpi.invoicedMonth')" :note="t('dashboard.kpi.today', { value: money(data.finance.today.invoicedMinor) })" :spark="invoicedSeries" :delta="invoicedDelta" :to="reportLink('revenue', 'thisMonth')" data-testid="dash-kpi-invoiced" />
        </VCol>
        <VCol cols="12" sm="6" xl="3">
          <HomeKpiCard tone="green" icon="mdi-cash-multiple" :value="money(data.finance.month.collectedMinor)" :label="t('dashboard.kpi.collectedMonth')" :note="t('dashboard.kpi.today', { value: money(data.finance.today.collectedMinor) })" :spark="collectedSeries" :delta="collectedDelta" :to="reportLink('payments', 'thisMonth')" data-testid="dash-kpi-collected" />
        </VCol>
        <VCol cols="12" sm="6" xl="3">
          <HomeKpiCard tone="cyan" icon="mdi-stethoscope" :value="fmt.number(data.finance.month.visits)" :label="t('dashboard.kpi.visitsMonth')" :note="t('dashboard.kpi.today', { value: fmt.number(data.finance.today.visits) })" :spark="visitSeries" :delta="visitDelta" :to="reportLink('visits', 'thisMonth')" data-testid="dash-kpi-visits" />
        </VCol>
        <VCol cols="12" sm="6" xl="3">
          <HomeKpiCard tone="violet" icon="mdi-account-plus-outline" :value="fmt.number(data.finance.month.newPatients)" :label="t('dashboard.kpi.newPatientsMonth')" :note="t('dashboard.kpi.today', { value: fmt.number(data.finance.today.newPatients) })" :to="auth.can('patients.read') ? '/patients' : undefined" data-testid="dash-kpi-new-patients" />
        </VCol>
      </VRow>
    </template>

    <VCard v-for="s in sections" :key="s.key" class="mb-4" :data-testid="`dash-${s.key}`">
      <VCardTitle>{{ t(`dashboard.${s.key}.title`) }}</VCardTitle>
      <VCardText>
        <div class="dash-tiles">
          <HomeKpiCard v-for="(tile, i) in s.tiles" :key="tile.key" compact :tone="tileTone(tile, i)" :icon="TILE_ICON[tile.key] ?? 'mdi-chart-box-outline'" :value="tile.value" :label="t(`dashboard.${s.key}.${tile.key}`)" :to="tile.to" :data-testid="`dash-${s.key}-${tile.key}`" />
        </div>
      </VCardText>
    </VCard>
  </template>
</template>

<style scoped>
.home-top {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px 32px;
  margin-bottom: 20px;
  padding: 4px 4px 0;
}
.home-top__text {
  flex: 1 1 320px;
  min-width: 0;
}
.home-top__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.home-top__date {
  font-size: 0.95rem;
  font-weight: 700;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}
.home-top__title {
  margin: 4px 0 0;
  font-size: clamp(2.1rem, 4vw, 3.4rem);
  font-weight: 800;
  line-height: 1.05;
  letter-spacing: -0.03em;
  overflow-wrap: anywhere;
}
.home-top__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px 12px;
  margin-inline-start: auto;
}
/* The first row of tiles: one big navy tile and a stack of tinted tiles beside it. */
.bento {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 16px;
}
.bento__stack {
  display: flex;
  flex: 1 1 280px;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.tile {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  padding: 22px 26px;
  border: 1px solid transparent;
  border-radius: 28px;
  color: rgb(var(--v-theme-on-surface));
  text-decoration: none;
}
.tile:hover {
  box-shadow: var(--ucms-pop-shadow);
}
.tile:focus-visible {
  outline: 3px solid rgb(var(--v-theme-primary));
  outline-offset: 3px;
}
.bento__stack .tile {
  flex: 1 1 0;
  min-height: 104px;
}
.tile__label {
  font-size: 0.82rem;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.tile__value {
  font-size: clamp(2.1rem, 3.4vw, 2.9rem);
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.tile--sun {
  background: rgb(var(--v-theme-highlight));
  color: rgb(var(--v-theme-on-highlight));
}
.tile--mint {
  background: rgb(var(--v-theme-tone-green-surface));
  color: rgb(var(--v-theme-tone-green));
}
.tile--plain {
  border-color: rgba(var(--v-border-color), var(--v-border-opacity));
  background: rgb(var(--v-theme-surface));
}
/* The big tile is navy with white text in both colour modes (a lighter navy in the dark, like the patient band). */
.tile--navy {
  flex: 2.2 1 460px;
  gap: 18px;
  min-height: 220px;
  padding: 32px;
  border-radius: 32px;
  background: rgb(var(--v-theme-clinical-patient-band));
  color: #fff;
}
.tile--tall {
  min-height: 340px;
}
.tile--navy .tile__label {
  color: #c9d3e8;
}
.tile__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.tile__giant {
  font-size: clamp(4.5rem, 9vw, 8rem);
  font-weight: 800;
  line-height: 0.95;
  letter-spacing: -0.05em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.tile__caption {
  font-size: 0.87rem;
  font-weight: 600;
  color: #c9d3e8;
}
.bars {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  height: 96px;
  margin-top: auto;
}
.bars__bar {
  flex: 1 1 0;
  min-width: 0;
  border-radius: 8px;
  background: #5b79b8;
}
.bars__bar--today {
  background: rgb(var(--v-theme-highlight));
}
.dash-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 12px;
}
.dash-figure {
  display: flex;
  flex-direction: column;
  color: inherit;
  text-decoration: none;
  min-width: 120px;
}
a.dash-figure:hover .text-headline-small {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.dash-empty {
  padding: 32px 0 24px;
  text-align: center;
}
.dash-money {
  overflow-wrap: anywhere;
}
.owed-bar {
  display: flex;
  height: 10px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(var(--v-theme-on-surface), 0.08);
}
.owed-bar__patient {
  background: rgb(var(--v-theme-tone-blue));
  /* A gap between the two segments: blue and violet are close in lightness, so the bar must not rely on hue. */
  border-inline-end: 2px solid rgb(var(--v-theme-surface));
  box-sizing: border-box;
}
.owed-bar__payer {
  background: rgb(var(--v-theme-tone-violet));
}
.owed-dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin-inline-end: 6px;
  border-radius: 50%;
}
.owed-dot--patient {
  background: rgb(var(--v-theme-tone-blue));
}
.owed-dot--payer {
  background: rgb(var(--v-theme-tone-violet));
}
</style>
