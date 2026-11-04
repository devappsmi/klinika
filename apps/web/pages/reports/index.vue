<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import { PERIOD_PRESETS, REPORT_ICONS, REPORT_ORDER, downloadReport, presetRange, type PeriodPreset, type Report, type ReportKey, type ReportQuery } from '~/composables/useReports';

/**
 * Core reports (FR-ADM-015) with their export (FR-ADM-009): one report at a time, for a period
 * and a site, as figures, a chart and tables — the same tables the CSV/XLSX file and the print
 * view carry. Each report is shown in the caller's scope (the whole clinic, or their own work).
 */
const { t, te } = useI18n();
useHead({ title: t('nav.reports') });
const route = useRoute();
const auth = useAuth();
const { bundle, fmt } = useLocalization();
const billingError = useBillingErrors();
const describe = (e: unknown) => {
  const code = (e as ApiError)?.code;
  return code && te(`reports.errors.${code}`) ? t(`reports.errors.${code}`) : billingError(e);
};

const { data: catalog, error: catalogError } = useApi<{ reports: { key: ReportKey; scope: 'all' | 'own' }[] }>('/v1/reports');
const reports = computed(() => REPORT_ORDER.map((k) => catalog.value?.reports.find((r) => r.key === k)).filter((r): r is { key: ReportKey; scope: 'all' | 'own' } => !!r));
const { data: sites } = useApi<{ id: string; name: string; status: string }[]>('/v1/sites', { immediate: auth.can('sites.read') });
// The sites the user works at (a closed branch included: its past can still be reported).
const mySites = computed(() => (sites.value ?? []).filter((s) => auth.me.value?.siteIds == null || auth.me.value.siteIds.includes(s.id)));
const siteItems = computed(() => [{ value: null, title: t('reports.allSites') }, ...mySites.value.map((s) => ({ value: s.id, title: s.status === 'active' ? s.name : `${s.name} (${t('reports.closedSite')})` }))]);

const today = computed(() => new Intl.DateTimeFormat('en-CA', { timeZone: bundle.value.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
const q = (k: string) => (typeof route.query[k] === 'string' ? (route.query[k] as string) : undefined);
const key = ref<ReportKey | null>((q('report') as ReportKey) ?? null);
const preset = ref<PeriodPreset>((PERIOD_PRESETS as readonly string[]).includes(q('period') ?? '') ? (q('period') as PeriodPreset) : 'thisMonth');
const custom = reactive({ from: q('from') ?? '', to: q('to') ?? '' });
const siteId = ref<string | null>(q('site') ?? null);
watch(reports, (list) => { if (list.length && !list.some((r) => r.key === key.value)) key.value = list[0]!.key; }, { immediate: true });

const query = computed<ReportQuery>(() => {
  const range = preset.value === 'custom' ? { from: custom.from || undefined, to: custom.to || undefined } : presetRange(preset.value, today.value);
  return { ...range, ...(siteId.value ? { siteId: siteId.value } : {}) };
});

const report = ref<Report | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
let seq = 0;
async function load() {
  if (!key.value) return;
  const mine = ++seq;
  loading.value = true;
  error.value = null;
  try {
    const r = await apiCall<Report>(`/v1/reports/${key.value}`, { query: query.value });
    if (mine === seq) report.value = r;
  } catch (e) {
    if (mine === seq) error.value = describe(e);
  } finally {
    if (mine === seq) loading.value = false;
  }
}
watch([key, query], () => {
  void navigateTo({ query: { report: key.value ?? undefined, period: preset.value, ...(preset.value === 'custom' ? { from: custom.from, to: custom.to } : {}), site: siteId.value ?? undefined } }, { replace: true });
  void load();
}, { immediate: true, deep: true });

const f = useReportFormat(report);
const scopeOf = (k: ReportKey) => reports.value.find((r) => r.key === k)?.scope;
const meta = computed(() => {
  const r = report.value;
  if (!r) return '';
  const period = r.from === r.to ? f.day(r.from) : `${f.day(r.from)} – ${f.day(r.to)}`;
  return t('reports.meta', { period, tz: r.timezone, time: fmt.value.dateTime(r.generatedAt) });
});
const summaryValue = (s: Report['summary'][number]) => f.figure(s);
const wide = (tb: Report['tables'][number]) => tb.columns.length > 4 || tb.rows.length > 12;

const exporting = ref<string | null>(null);
async function exportAs(format: 'csv' | 'xlsx', table?: string) {
  if (!key.value) return;
  exporting.value = table ?? format;
  try {
    await downloadReport(key.value, query.value, format, table);
  } catch (e) {
    error.value = (e as ApiError).code && (e as ApiError).code !== 'EXPORT_FAILED' ? describe(e) : t('reports.export.failed');
  } finally {
    exporting.value = null;
  }
}
const printUrl = computed(() => ({ path: `/print/report/${key.value}`, query: { ...query.value } }));
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-1">
    <h1 class="text-h5">{{ t('nav.reports') }}</h1>
    <VSpacer />
    <VMenu v-if="report">
      <template #activator="{ props: menu }">
        <VBtn v-bind="menu" color="primary" variant="tonal" prepend-icon="mdi-download" :loading="exporting === 'csv' || exporting === 'xlsx'" data-testid="report-export">{{ t('reports.export.menu') }}</VBtn>
      </template>
      <VList density="compact">
        <VListItem prepend-icon="mdi-file-excel-outline" :title="t('reports.export.xlsx')" data-testid="report-export-xlsx" @click="exportAs('xlsx')" />
        <VListItem prepend-icon="mdi-file-delimited-outline" :title="t('reports.export.csv')" data-testid="report-export-csv" @click="exportAs('csv')" />
        <VListItem prepend-icon="mdi-printer-outline" :title="t('reports.export.print')" :to="printUrl" data-testid="report-print" />
      </VList>
    </VMenu>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-3">{{ t('reports.intro') }}</p>
  <VAlert v-if="catalogError" type="error" variant="tonal" :text="describe(catalogError)" />
  <VAlert v-else-if="catalog && !reports.length" type="info" variant="tonal" :text="t('reports.none')" />

  <template v-if="reports.length">
    <VTabs v-model="key" show-arrows color="primary" class="mb-3" data-testid="report-tabs">
      <VTab v-for="r in reports" :key="r.key" :value="r.key" :prepend-icon="REPORT_ICONS[r.key]" :data-testid="`report-tab-${r.key}`">{{ t(`reports.names.${r.key}`) }}</VTab>
    </VTabs>

    <!-- One filter row above everything it scopes. -->
    <div class="d-flex flex-wrap align-center ga-3 mb-2">
      <VSelect v-model="preset" :items="PERIOD_PRESETS.map((p) => ({ value: p, title: t(`reports.period.${p}`) }))" :label="t('reports.period.label')" :disabled="key === 'receivables'" density="compact" variant="outlined" hide-details style="max-width: 200px" data-testid="report-period" />
      <template v-if="preset === 'custom' && key !== 'receivables'">
        <VTextField v-model="custom.from" type="date" :max="custom.to || undefined" :label="t('reports.from')" density="compact" hide-details style="max-width: 180px" data-testid="report-from" />
        <VTextField v-model="custom.to" type="date" :min="custom.from || undefined" :label="t('reports.to')" density="compact" hide-details style="max-width: 180px" data-testid="report-to" />
      </template>
      <VSelect v-if="siteItems.length > 2" v-model="siteId" :items="siteItems" :label="t('reports.site')" density="compact" variant="outlined" hide-details style="max-width: 240px" data-testid="report-site" />
      <VProgressCircular v-if="loading" indeterminate size="20" width="2" color="primary" />
    </div>

    <VAlert v-if="error" type="error" variant="tonal" class="mb-3" closable :text="error" @click:close="error = null" />

    <div v-if="report && report.key === key" :class="{ 'report-stale': loading }" data-testid="report-body">
      <p class="text-body-2 text-medium-emphasis mb-1">{{ t(`reports.about.${report.key}`) }}</p>
      <p class="text-caption text-medium-emphasis mb-3">
        <VChip size="x-small" variant="tonal" :color="scopeOf(report.key) === 'own' ? 'info' : undefined" class="mr-2">{{ t(`reports.scope.${report.scope}`) }}</VChip>
        <template v-if="report.asOfNow">{{ t('reports.asOfNow', { date: f.day(report.to) }) }} · </template>{{ meta }}
      </p>

      <VRow class="mb-1" dense>
        <VCol v-for="s in report.summary" :key="s.key" cols="6" sm="4" md="3" xl="2">
          <VCard variant="tonal" class="h-100" :data-testid="`report-sum-${s.key}`">
            <VCardText class="py-3">
              <div class="text-caption text-medium-emphasis">{{ t(`reports.summary.${s.key}`) }}</div>
              <div class="text-h6 font-weight-medium">{{ summaryValue(s) }}</div>
            </VCardText>
          </VCard>
        </VCol>
      </VRow>

      <ReportsCharts :report="report" />

      <VRow>
        <VCol v-for="tb in report.tables" :key="tb.key" cols="12" :lg="wide(tb) ? 12 : 6">
          <ReportsTable :report="report" :table="tb" :exporting="exporting === tb.key" @export="(tk) => exportAs('csv', tk)" />
        </VCol>
      </VRow>
    </div>
  </template>
</template>

<style scoped>
.report-stale {
  opacity: 0.55;
  transition: opacity 0.15s;
}
</style>
