<script setup lang="ts">
import { NUMERIC_COLUMNS as NUMERIC, type Report } from '~/composables/useReports';

/**
 * A report on paper (FR-ADM-009 "PDF": print, or save as PDF): the clinic, the period and the
 * scope, the summary figures and every table — the same content as the CSV/XLSX export.
 */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const describe = useBillingErrors();
// print=true: the API records the print view (paper or PDF) as an export, like a file.
const query = computed(() => ({ ...Object.fromEntries(['from', 'to', 'siteId'].filter((k) => typeof route.query[k] === 'string').map((k) => [k, route.query[k] as string])), print: 'true' }));
const { data, error } = useApi<Report>(() => `/v1/reports/${String(route.params.key)}`, { query });
const { data: org } = useApi<{ name: string; legalName: string | null }>('/v1/organization');
const f = useReportFormat(data);
const title = computed(() => (data.value ? t(`reports.names.${data.value.key}`) : t('nav.reports')));
useHead({ title });
const label = (k: string) => f.column(k);
const period = computed(() => (data.value ? (data.value.from === data.value.to ? f.day(data.value.from) : `${f.day(data.value.from)} – ${f.day(data.value.to)}`) : ''));
const summaryValue = (s: Report['summary'][number]) => f.figure(s);
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" data-testid="print-report">
    <header class="d-flex justify-space-between">
      <div>
        <div class="muted">{{ org?.legalName || org?.name }}</div>
        <h1>{{ title }}</h1>
      </div>
      <div class="text-right muted">
        <div>{{ data.asOfNow ? t('reports.asOfNow', { date: f.day(data.to) }) : period }}</div>
        <div>{{ t(`reports.scope.${data.scope}`) }} · {{ data.timezone }}</div>
        <div>{{ t('reports.printedAt', { time: fmt.dateTime(data.generatedAt) }) }}</div>
      </div>
    </header>
    <div class="rule" />
    <h2>{{ t('reports.summaryTitle') }}</h2>
    <table class="summary">
      <tbody>
        <tr v-for="s in data.summary" :key="s.key">
          <td>{{ t(`reports.summary.${s.key}`) }}</td>
          <td class="num">{{ summaryValue(s) }}</td>
        </tr>
      </tbody>
    </table>
    <section v-for="tb in data.tables" :key="tb.key">
      <h2>{{ t(`reports.tables.${data.key}.${tb.key}`) }}</h2>
      <table class="grid">
        <thead>
          <tr><th v-for="c in tb.columns" :key="c.key" :class="{ num: NUMERIC.has(c.type) }">{{ label(c.key) }}</th></tr>
        </thead>
        <tbody>
          <tr v-if="!tb.rows.length"><td :colspan="tb.columns.length" class="muted">{{ t('reports.noRows') }}</td></tr>
          <tr v-for="(r, i) in tb.rows" :key="i">
            <td v-for="c in tb.columns" :key="c.key" :class="{ num: NUMERIC.has(c.type) }">{{ f.cell(r[c.key], c.type) }}</td>
          </tr>
        </tbody>
        <tfoot v-if="tb.totals && tb.rows.length">
          <tr>
            <th v-for="(c, i) in tb.columns" :key="c.key" :class="{ num: NUMERIC.has(c.type) }">{{ i === 0 ? t('reports.total') : c.key in tb.totals ? f.cell(tb.totals[c.key], c.type) : '' }}</th>
          </tr>
        </tfoot>
      </table>
    </section>
  </article>
</template>

<style scoped>
.num {
  text-align: right !important;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.summary {
  max-width: 420px;
}
.grid {
  font-size: 9.5pt;
  margin-bottom: 6px;
}
.grid thead th {
  border-bottom: 1px solid #999;
}
.grid tfoot th {
  border-top: 1px solid #999;
}
section {
  break-inside: avoid-page;
}
</style>
