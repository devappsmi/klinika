<script setup lang="ts">
import type { Report } from '~/composables/useReports';

/**
 * The picture of a report, above its tables: what changes over the days (visits, money in and
 * out), what is largest (categories, diagnoses), how old what is owed is. Tax and stock are
 * read as tables only. Every value drawn is also in a table below.
 */
const props = defineProps<{ report: Report }>();
const { t } = useI18n();
const f = useReportFormat(computed(() => props.report));
const { bundle } = useLocalization();
const table = (k: string) => props.report.tables.find((x) => x.key === k);
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const dayLabel = computed(() => {
  const short = new Intl.DateTimeFormat(bundle.value.locale, { day: 'numeric', timeZone: 'UTC' });
  const withMonth = new Intl.DateTimeFormat(bundle.value.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (d: string, i: number) => ((i === 0 || d.endsWith('-01')) ? withMonth : short).format(new Date(`${d}T00:00:00Z`));
});
const days = (k: string) => (table(k)?.rows ?? []).map((r, i) => ({ key: String(r.day), label: dayLabel.value(String(r.day), i), tooltip: f.day(String(r.day)), row: r }));
const multiDay = computed(() => props.report.from !== props.report.to);

const visits = computed(() => days('byDay').map((d) => ({ ...d, value: num(d.row.visits) })));
const revenueDays = computed(() => days('byDay'));
const revenueSeries = computed(() => [
  { name: t('reports.columns.invoiced'), values: revenueDays.value.map((d) => num(d.row.invoiced)) },
  { name: t('reports.columns.collected'), values: revenueDays.value.map((d) => num(d.row.collected)) },
]);
const paymentsDays = computed(() => days('byDay').map((d) => ({ ...d, value: num(d.row.net) })));
const categories = computed(() => (table('byCategory')?.rows ?? []).map((r) => ({ key: String(r.category), label: f.code(String(r.category)), value: num(r.total) })));
const topDx = computed(() => (table('top')?.rows ?? []).slice(0, 10).map((r) => ({ key: String(r.rank), label: r.code ? `${r.code} ${r.diagnosis}` : String(r.diagnosis), value: num(r.visits) })));
const aging = computed(() => {
  const totals = table('aging')?.totals ?? {};
  return ['d0_30', 'd31_60', 'd61_90', 'd90_plus'].map((k) => ({ key: k, label: t(`reports.columns.${k}`), value: num(totals[k]) }));
});
const has = computed(() => ({
  days: multiDay.value && ['visits', 'revenue', 'payments'].includes(props.report.key),
  bars: (props.report.key === 'revenue' && categories.value.length > 1) || (props.report.key === 'diagnoses' && topDx.value.length > 0) || (props.report.key === 'receivables' && aging.value.some((a) => a.value !== 0)),
}));
</script>

<template>
  <VRow v-if="has.days || has.bars" class="mb-1">
    <VCol v-if="has.days" cols="12" :lg="has.bars ? 7 : 12">
      <VCard height="100%">
        <VCardTitle class="text-subtitle-1">{{ t(`reports.charts.${report.key}.days`) }}</VCardTitle>
        <VCardText>
          <ReportsColumnChart v-if="report.key === 'visits'" :points="visits" :format="f.number" :axis-format="f.axisCount" integer :caption="t(`reports.charts.${report.key}.days`)" />
          <ReportsLineChart v-else-if="report.key === 'revenue'" :labels="revenueDays" :series="revenueSeries" :format="f.money" :axis-format="f.axisMoney" :caption="t('reports.charts.revenue.days')" />
          <ReportsColumnChart v-else :points="paymentsDays" :format="f.money" :axis-format="f.axisMoney" :caption="t('reports.charts.payments.days')" />
        </VCardText>
      </VCard>
    </VCol>
    <VCol v-if="has.bars" cols="12" :lg="has.days ? 5 : 12">
      <VCard height="100%">
        <VCardTitle class="text-subtitle-1">{{ t(`reports.charts.${report.key}.bars`) }}</VCardTitle>
        <VCardText>
          <ReportsBarList v-if="report.key === 'revenue'" :rows="categories" :format="f.money" :caption="t('reports.charts.revenue.bars')" />
          <ReportsBarList v-else-if="report.key === 'diagnoses'" :rows="topDx" :format="f.number" :caption="t('reports.charts.diagnoses.bars')" />
          <ReportsBarList v-else :rows="aging" :format="f.money" :caption="t('reports.charts.receivables.bars')" />
        </VCardText>
      </VCard>
    </VCol>
  </VRow>
</template>
