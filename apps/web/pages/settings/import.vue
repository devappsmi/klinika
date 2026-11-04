<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import { downloadFile, saveBlob } from '~/composables/useDownload';
import { IMPORT_ICONS, reportCsv, sendImport, useImportIssues, type ImportEntity, type ImportIssue, type ImportOverview, type ImportReport, type ImportResult } from '~/composables/useImports';

/**
 * Master data import (FR-ADM-016): a template per kind of master data (Excel or CSV), a check
 * of the filled file that lists every problem by row and column, then an import of that same
 * file — all of it or nothing. Possible duplicates are warnings to review and accept.
 */
const { t } = useI18n();
useHead({ title: t('nav.import') });
const { fmt } = useLocalization();
const issues = useImportIssues();
const { data, refresh, error: loadError } = useApi<ImportOverview>('/v1/imports');
const error = ref<string | null>(null);

const downloading = ref<string | null>(null);
async function template(entity: ImportEntity | 'code_sets', format: 'csv' | 'xlsx') {
  downloading.value = `${entity}-${format}`;
  error.value = null;
  try {
    await downloadFile(`/v1/imports/${entity}/template`, { format }, `ucms-import-${entity}.${format}`);
  } catch (e) {
    error.value = issues.fileError(e as ApiError);
  } finally {
    downloading.value = null;
  }
}

// ---- importing one file ---------------------------------------------------------------------
const entity = ref<ImportEntity | null>(null);
const file = ref<File | null>(null);
const report = ref<ImportReport | null>(null);
const result = ref<ImportResult | null>(null);
const accept = ref(false);
const busy = ref<'check' | 'commit' | null>(null);
const dialogError = ref<string | null>(null);
const tab = ref<'errors' | 'warnings'>('errors');
const columns = computed(() => data.value?.entities.find((e) => e.entity === entity.value)?.columns ?? []);

function open(e: ImportEntity) {
  entity.value = e;
  file.value = null;
  report.value = null;
  result.value = null;
  accept.value = false;
  dialogError.value = null;
}
watch(file, () => {
  report.value = null;
  result.value = null;
  accept.value = false;
  dialogError.value = null;
});

async function check() {
  if (!entity.value || !file.value) return;
  busy.value = 'check';
  dialogError.value = null;
  try {
    report.value = await sendImport<ImportReport>(`/v1/imports/${entity.value}/check`, file.value, {});
    tab.value = report.value.errorCount ? 'errors' : 'warnings';
  } catch (e) {
    dialogError.value = issues.fileError(e as ApiError);
  } finally {
    busy.value = null;
  }
}

async function commit() {
  if (!entity.value || !file.value || !report.value) return;
  busy.value = 'commit';
  dialogError.value = null;
  try {
    result.value = await sendImport<ImportResult>(`/v1/imports/${entity.value}`, file.value, { sha256: report.value.sha256, acceptWarnings: accept.value ? 'true' : 'false' });
    await refresh();
  } catch (e) {
    const err = e as ApiError & { report?: ImportReport };
    // The clinic's data changed since the check: the new report replaces the old one.
    if (err.report) {
      report.value = err.report;
      accept.value = false;
      tab.value = err.report.errorCount ? 'errors' : 'warnings';
    }
    dialogError.value = issues.fileError(err);
  } finally {
    busy.value = null;
  }
}

const issueRows = computed<ImportIssue[]>(() => (report.value ? (tab.value === 'errors' ? report.value.errors : report.value.warnings) : []));
function downloadReport() {
  if (!report.value) return;
  saveBlob(
    reportCsv(report.value, issues.text, { row: t('imports.row'), column: t('imports.column'), severity: t('imports.severity'), problem: t('imports.problem'), error: t('imports.error'), warning: t('imports.warning') }),
    `${report.value.fileName.replace(/\.[^.]+$/, '')}-report.csv`,
  );
}
const createdText = (c: Record<string, number>) => Object.entries(c).map(([k, n]) => t(`imports.created.${k}`, { n }, n)).join(' · ');
const sizeMb = computed(() => Math.round((data.value?.maxBytes ?? 0) / 1024 / 1024));
const typeText = (c: ImportOverview['entities'][number]['columns'][number]) => (c.type === 'enum' ? (c.values ?? []).join(' / ') : c.type === 'money' ? t('imports.types.money', { currency: data.value?.currency ?? '' }) : t(`imports.types.${c.type}`));
</script>

<template>
  <h1 class="text-h5 mb-1">{{ t('nav.import') }}</h1>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('imports.intro') }}</p>
  <VAlert v-if="loadError" type="error" variant="tonal" :text="issues.fileError(loadError)" />
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" @click:close="error = null" />

  <template v-if="data">
    <VAlert type="info" variant="tonal" density="compact" class="mb-4" :text="t('imports.order', { rows: data.maxRows.toLocaleString(), size: sizeMb })" />
    <VRow>
      <VCol v-for="e in data.entities" :key="e.entity" cols="12" sm="6" lg="4">
        <VCard class="h-100 d-flex flex-column" :data-testid="`import-${e.entity}`">
          <VCardItem :prepend-icon="IMPORT_ICONS[e.entity]">
            <VCardTitle class="text-subtitle-1">{{ t(`imports.entities.${e.entity}.title`) }}</VCardTitle>
          </VCardItem>
          <VCardText class="flex-grow-1">
            <p class="text-body-2 text-medium-emphasis">{{ t(`imports.entities.${e.entity}.description`) }}</p>
            <VAlert v-if="!e.allowed" type="warning" variant="tonal" density="compact" class="mt-3" :text="t('imports.notAllowed')" />
          </VCardText>
          <VCardActions class="flex-wrap">
            <VBtn size="small" variant="text" prepend-icon="mdi-microsoft-excel" :loading="downloading === `${e.entity}-xlsx`" :data-testid="`import-template-${e.entity}`" @click="template(e.entity, 'xlsx')">{{ t('imports.templateXlsx') }}</VBtn>
            <VBtn size="small" variant="text" prepend-icon="mdi-file-delimited-outline" :loading="downloading === `${e.entity}-csv`" @click="template(e.entity, 'csv')">{{ t('imports.templateCsv') }}</VBtn>
            <VSpacer />
            <VBtn v-if="e.allowed" size="small" color="primary" variant="tonal" prepend-icon="mdi-upload" :data-testid="`import-open-${e.entity}`" @click="open(e.entity)">{{ t('imports.importFile') }}</VBtn>
          </VCardActions>
        </VCard>
      </VCol>
      <VCol cols="12" sm="6" lg="4">
        <VCard class="h-100 d-flex flex-column" data-testid="import-code_sets">
          <VCardItem :prepend-icon="IMPORT_ICONS.code_sets">
            <VCardTitle class="text-subtitle-1">{{ t('imports.entities.code_sets.title') }}</VCardTitle>
          </VCardItem>
          <VCardText class="flex-grow-1"><p class="text-body-2 text-medium-emphasis">{{ t('imports.entities.code_sets.description') }}</p></VCardText>
          <VCardActions>
            <VBtn size="small" variant="text" prepend-icon="mdi-file-delimited-outline" :loading="downloading === 'code_sets-csv'" @click="template('code_sets', 'csv')">{{ t('imports.templateCsv') }}</VBtn>
            <VSpacer />
            <VBtn v-if="data.codeSets.allowed" size="small" color="primary" variant="tonal" to="/settings/code-sets" append-icon="mdi-arrow-right">{{ t('nav.codeSets') }}</VBtn>
          </VCardActions>
        </VCard>
      </VCol>
    </VRow>

    <VCard class="mt-6" data-testid="import-history">
      <VCardTitle class="text-subtitle-1">{{ t('imports.history') }}</VCardTitle>
      <VCardText v-if="!data.history.length" class="text-medium-emphasis">{{ t('imports.noHistory') }}</VCardText>
      <VTable v-else density="compact">
        <thead><tr><th>{{ t('imports.when') }}</th><th>{{ t('imports.kind') }}</th><th>{{ t('imports.file') }}</th><th class="text-right">{{ t('imports.rows') }}</th><th>{{ t('imports.result') }}</th><th>{{ t('imports.by') }}</th></tr></thead>
        <tbody>
          <tr v-for="r in data.history" :key="r.id">
            <td>{{ fmt.dateTime(r.importedAt) }}</td>
            <td>{{ t(`imports.entities.${r.entity}.title`) }}</td>
            <td><span :title="r.fileSha256">{{ r.fileName }}</span></td>
            <td class="text-right">{{ r.rowCount.toLocaleString() }}</td>
            <td>{{ createdText(r.created) }}</td>
            <td>{{ r.importedByName }}</td>
          </tr>
        </tbody>
      </VTable>
    </VCard>
  </template>

  <VDialog :model-value="Boolean(entity)" max-width="980" scrollable @update:model-value="(v) => { if (!v && busy !== 'commit') entity = null; }">
    <VCard v-if="entity" data-testid="import-dialog">
      <VCardTitle>{{ t('imports.dialogTitle', { kind: t(`imports.entities.${entity}.title`) }) }}</VCardTitle>
      <VCardText>
        <VAlert v-if="result" type="success" variant="tonal" class="mb-4" data-testid="import-done" :text="t('imports.done', { rows: result.rows.toLocaleString(), created: createdText(result.created) })" />
        <template v-else>
          <VExpansionPanels variant="accordion" class="mb-4">
            <VExpansionPanel :title="t('imports.columnsTitle', { n: columns.length })">
              <VExpansionPanelText>
                <VTable density="compact">
                  <thead><tr><th>{{ t('imports.column') }}</th><th>{{ t('imports.format') }}</th><th>{{ t('imports.example') }}</th></tr></thead>
                  <tbody>
                    <tr v-for="c in columns" :key="c.key">
                      <td><code>{{ c.key }}</code><span v-if="c.required" class="text-error"> *</span></td>
                      <td>{{ typeText(c) }}<span v-if="c.default" class="text-medium-emphasis"> · {{ t('imports.emptyMeans', { value: c.default }) }}</span></td>
                      <td class="text-medium-emphasis">{{ c.example }}</td>
                    </tr>
                  </tbody>
                </VTable>
              </VExpansionPanelText>
            </VExpansionPanel>
          </VExpansionPanels>
          <div class="d-flex align-center ga-3 flex-wrap">
            <VFileInput v-model="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" :label="t('imports.chooseFile')" prepend-icon="" prepend-inner-icon="mdi-paperclip" density="compact" hide-details style="min-width: 280px" data-testid="import-file" />
            <VBtn color="primary" variant="tonal" :disabled="!file" :loading="busy === 'check'" prepend-icon="mdi-file-search-outline" data-testid="import-check" @click="check">{{ t('imports.check') }}</VBtn>
          </div>
          <VAlert v-if="dialogError" type="error" variant="tonal" class="mt-4" data-testid="import-error" :text="dialogError" />

          <template v-if="report">
            <div class="d-flex align-center flex-wrap ga-2 mt-4" data-testid="import-summary">
              <VChip size="small" variant="tonal">{{ t('imports.rowsRead', { n: report.rows.toLocaleString() }) }}</VChip>
              <VChip size="small" variant="tonal" :color="report.errorCount ? 'error' : 'success'" :prepend-icon="report.errorCount ? 'mdi-alert-circle-outline' : 'mdi-check-circle-outline'">{{ t('imports.errorCount', { n: report.errorCount }, report.errorCount) }}</VChip>
              <VChip size="small" variant="tonal" :color="report.warningCount ? 'warning' : undefined" prepend-icon="mdi-alert-outline">{{ t('imports.warningCount', { n: report.warningCount }, report.warningCount) }}</VChip>
              <VSpacer />
              <VBtn v-if="report.errorCount || report.warningCount" size="small" variant="text" prepend-icon="mdi-download" data-testid="import-report-download" @click="downloadReport">{{ t('imports.downloadReport') }}</VBtn>
            </div>
            <VAlert v-if="report.errorCount" type="error" variant="tonal" density="compact" class="mt-3" :text="t('imports.fixAndRetry')" />
            <template v-if="report.errorCount || report.warningCount">
              <VTabs v-model="tab" density="compact" class="mt-2">
                <VTab value="errors" :disabled="!report.errorCount">{{ t('imports.errorsTab') }}</VTab>
                <VTab value="warnings" :disabled="!report.warningCount">{{ t('imports.warningsTab') }}</VTab>
              </VTabs>
              <VTable density="compact" fixed-header height="300" data-testid="import-issues">
                <thead><tr><th>{{ t('imports.row') }}</th><th>{{ t('imports.column') }}</th><th>{{ t('imports.problem') }}</th></tr></thead>
                <tbody>
                  <tr v-for="(i, n) in issueRows" :key="n">
                    <td>{{ i.row ?? t('imports.wholeFile') }}</td>
                    <td><code v-if="i.column">{{ i.column }}</code></td>
                    <td>{{ issues.text(i) }}</td>
                  </tr>
                </tbody>
              </VTable>
              <p v-if="(tab === 'errors' ? report.errorCount : report.warningCount) > issueRows.length" class="text-caption text-medium-emphasis mt-1">{{ t('imports.moreInReport', { shown: issueRows.length, total: tab === 'errors' ? report.errorCount : report.warningCount }) }}</p>
            </template>
            <VCheckbox v-if="report.ready && report.warningCount" v-model="accept" :label="t('imports.acceptWarnings')" density="compact" hide-details class="mt-3" data-testid="import-accept" />
            <VAlert v-if="report.ready && !report.warningCount" type="success" variant="tonal" density="compact" class="mt-3" :text="t('imports.readyText', { n: report.rows.toLocaleString() })" />
          </template>
        </template>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" :disabled="busy === 'commit'" @click="entity = null">{{ result ? t('actions.done') : t('actions.cancel') }}</VBtn>
        <VBtn v-if="!result" color="primary" variant="flat" :disabled="!report?.ready || (report.warningCount > 0 && !accept)" :loading="busy === 'commit'" prepend-icon="mdi-database-import-outline" data-testid="import-commit" @click="commit">{{ t('imports.importRows', { n: (report?.rows ?? 0).toLocaleString() }) }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
