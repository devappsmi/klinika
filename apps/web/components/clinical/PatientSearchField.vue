<script setup lang="ts">
import type { PatientSummary } from '~/composables/useClinical';

/** One search box for MRN, identifier, phone, name or date of birth (FR-PAT-002). */
const model = defineModel<PatientSummary | null>({ default: null });
defineProps<{ label?: string; autofocus?: boolean }>();
const { t } = useI18n();
const { fmt } = useLocalization();
const items = ref<PatientSummary[]>([]);
const loading = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

function onSearch(q: string | null) {
  clearTimeout(timer);
  const term = (q ?? '').trim();
  if (term.length < 2 || (model.value && term === model.value.displayName)) return;
  timer = setTimeout(async () => {
    const mine = ++seq;
    loading.value = true;
    try {
      const rows = await apiCall<PatientSummary[]>('/v1/patients', { query: { q: term, limit: 15 } });
      if (mine === seq) items.value = rows;
    } catch {
      if (mine === seq) items.value = [];
    } finally {
      if (mine === seq) loading.value = false;
    }
  }, 250);
}
const subtitle = (p: PatientSummary) => [p.mrn, t(`clinical.sex.${p.sex}`), p.dateOfBirth ? fmt.value.date(`${p.dateOfBirth}T12:00:00Z`) : null, p.phone].filter(Boolean).join(' · ');
</script>

<template>
  <VAutocomplete
    v-model="model"
    :items="items"
    :loading="loading"
    item-title="displayName"
    return-object
    no-filter
    clearable
    :autofocus="autofocus"
    :label="label ?? t('clinical.patient.searchLabel')"
    :no-data-text="t('clinical.patient.searchNoData')"
    prepend-inner-icon="mdi-magnify"
    @update:search="onSearch"
  >
    <template #item="{ props: p, item }">
      <VListItem v-bind="p" :subtitle="subtitle(item)" />
    </template>
  </VAutocomplete>
</template>
