<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import { saveStreamed } from '~/composables/useDownload';

/**
 * Full data export (FR-PLT-015, BR-026): everything the clinic has in UCMS, any time, as a ZIP
 * of one open-format file per table with its documentation (schema, README) and checksums.
 */
const { t } = useI18n();
useHead({ title: t('nav.export') });
// Off by default on every server (PO decision, 26 Oct 2026): the page says so instead of loading.
const offered = computed(() => useAuth().feature('dataExport'));
const { fmt } = useLocalization();
interface Overview { tables: { name: string; description: string | null; columns: number }[]; excluded: string[]; running: boolean; recent: { at: string; by: string | null; format: string | null }[] }
const { data, refresh, error: loadError } = useApi<Overview>('/v1/data-export', { immediate: offered.value });
const format = ref<'csv' | 'jsonl'>('csv');
const busy = ref(false);
const error = ref<string | null>(null);
const done = ref(false);

async function exportAll() {
  busy.value = true;
  error.value = null;
  done.value = false;
  try {
    // Straight to a file where the browser can (a large clinic's archive never sits in the page).
    done.value = await saveStreamed('/v1/data-export', { format: format.value }, `ucms-export-${new Date().toISOString().slice(0, 10)}.zip`, { method: 'POST', errorCode: 'EXPORT_FAILED' });
    await refresh();
  } catch (e) {
    const err = e as ApiError;
    error.value = err.code === 'EXPORT_RUNNING' ? t('dataExport.running') : err.code === 'EXPORT_BUSY' ? t('dataExport.busy') : (err.message ?? t('errors.generic'));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <h1 class="text-h5 mb-1">{{ t('nav.export') }}</h1>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('dataExport.intro') }}</p>
  <VAlert v-if="!offered || loadError?.code === 'FEATURE_OFF'" type="info" variant="tonal" :text="t('dataExport.off')" data-testid="export-off" />
  <VAlert v-else-if="loadError" type="error" variant="tonal" :text="loadError.message ?? t('errors.generic')" />
  <VRow v-if="data">
    <VCol cols="12" md="7">
      <VCard data-testid="export-card">
        <VCardTitle class="text-subtitle-1">{{ t('dataExport.title') }}</VCardTitle>
        <VCardText>
          <VRadioGroup v-model="format" :label="t('dataExport.format')" density="compact">
            <VRadio value="csv" :label="t('dataExport.csv')" data-testid="export-format-csv" />
            <VRadio value="jsonl" :label="t('dataExport.jsonl')" data-testid="export-format-jsonl" />
          </VRadioGroup>
          <ul class="text-body-2 pl-5 mb-2">
            <li>{{ t('dataExport.holds', { n: data.tables.length }) }}</li>
            <li>{{ t('dataExport.snapshot') }}</li>
            <li>{{ t('dataExport.documented') }}</li>
            <li>{{ t('dataExport.excluded') }}</li>
            <li>{{ t('dataExport.audited') }}</li>
          </ul>
          <VAlert type="warning" variant="tonal" density="compact" class="mt-3" data-testid="export-sensitive" :text="t('dataExport.sensitive')" />
          <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mt-3" :text="error" />
          <VAlert v-if="done" type="success" variant="tonal" density="compact" class="mt-3" data-testid="export-done" :text="t('dataExport.done')" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn color="primary" variant="flat" prepend-icon="mdi-download" :loading="busy" :disabled="data.running" data-testid="export-download" @click="exportAll">{{ t('dataExport.download') }}</VBtn>
        </VCardActions>
      </VCard>
      <VCard class="mt-4">
        <VCardTitle class="text-subtitle-1">{{ t('dataExport.recent') }}</VCardTitle>
        <VCardText v-if="!data.recent.length" class="text-medium-emphasis">{{ t('dataExport.noneYet') }}</VCardText>
        <VList v-else density="compact">
          <VListItem v-for="(r, i) in data.recent" :key="i" :title="fmt.dateTime(r.at)" :subtitle="[r.by, r.format ? r.format.toUpperCase() : null].filter(Boolean).join(' · ')" prepend-icon="mdi-archive-arrow-down-outline" />
        </VList>
      </VCard>
    </VCol>
    <VCol cols="12" md="5">
      <VCard>
        <VCardTitle class="text-subtitle-1">{{ t('dataExport.tables', { n: data.tables.length }) }}</VCardTitle>
        <VList density="compact" max-height="520" class="overflow-y-auto">
          <VListItem v-for="tb in data.tables" :key="tb.name" :title="tb.name" :subtitle="tb.description ?? ''" />
        </VList>
      </VCard>
    </VCol>
  </VRow>
</template>
