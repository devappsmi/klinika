<script setup lang="ts">
import { NUMERIC_COLUMNS as NUMERIC, type Report, type ReportTable } from '~/composables/useReports';

/** One table of a report: typed cells, numbers right-aligned in tabular figures, a totals row. */
const props = defineProps<{ report: Report; table: ReportTable; exporting?: boolean }>();
const emit = defineEmits<{ export: [table: string] }>();
const { t } = useI18n();
const { cell, column: label } = useReportFormat(computed(() => props.report));
const title = computed(() => t(`reports.tables.${props.report.key}.${props.table.key}`));
const scroll = computed(() => props.table.rows.length > 15);
</script>

<template>
  <VCard :data-testid="`report-table-${table.key}`">
    <VCardTitle class="d-flex align-center text-subtitle-1">
      {{ title }}
      <VSpacer />
      <VBtn size="small" variant="text" prepend-icon="mdi-file-delimited-outline" :loading="exporting" :disabled="!table.rows.length" class="no-print" @click="emit('export', table.key)">{{ t('reports.export.tableCsv') }}</VBtn>
    </VCardTitle>
    <VTable density="compact" :fixed-header="scroll" :height="scroll ? 520 : undefined" class="report-table">
      <thead>
        <tr>
          <th v-for="c in table.columns" :key="c.key" :class="{ 'text-end': NUMERIC.has(c.type) }">{{ label(c.key) }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="!table.rows.length">
          <td :colspan="table.columns.length" class="text-medium-emphasis">{{ t('reports.noRows') }}</td>
        </tr>
        <tr v-for="(r, i) in table.rows" :key="i">
          <td v-for="c in table.columns" :key="c.key" :class="{ 'text-end num': NUMERIC.has(c.type) }">
            {{ cell(r[c.key], c.type) }}
          </td>
        </tr>
      </tbody>
      <tfoot v-if="table.totals && table.rows.length">
        <tr>
          <th v-for="(c, i) in table.columns" :key="c.key" :class="{ 'text-end num': NUMERIC.has(c.type) }">
            {{ i === 0 ? t('reports.total') : c.key in table.totals ? cell(table.totals[c.key], c.type) : '' }}
          </th>
        </tr>
      </tfoot>
    </VTable>
  </VCard>
</template>

<style scoped>
.report-table .num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.report-table tfoot th {
  font-weight: 600;
  border-top: 1px solid rgba(var(--v-theme-on-surface), 0.2);
}
</style>
