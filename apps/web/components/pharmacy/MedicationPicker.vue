<script setup lang="ts">
import type { PickedMedication } from '~/composables/usePharmacy';

/** Search the catalog (drugs and consumables) and pick one item. */
const model = defineModel<PickedMedication | null>({ default: null });
defineProps<{ label?: string; autofocus?: boolean; testid?: string; density?: 'default' | 'compact' | 'comfortable' }>();
const { t } = useI18n();
const items = ref<PickedMedication[]>([]);
const loading = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
function onSearch(q: string | null) {
  clearTimeout(timer);
  const term = (q ?? '').trim();
  if (term.length < 2 || (model.value && term === titleOf(model.value))) return;
  timer = setTimeout(async () => {
    const mine = ++seq;
    loading.value = true;
    try {
      const rows = await apiCall<PickedMedication[]>('/v1/medications', { query: { q: term, limit: 20 } });
      if (mine === seq) items.value = rows;
    } catch {
      if (mine === seq) items.value = [];
    } finally {
      if (mine === seq) loading.value = false;
    }
  }, 250);
}
watch(model, (m) => {
  if (m && !items.value.some((x) => x.id === m.id)) items.value = [m, ...items.value];
}, { immediate: true });
const titleOf = (m: PickedMedication) => [m.name, m.strength].filter(Boolean).join(' ');
const subtitle = (m: PickedMedication) => [m.genericName, m.strength, m.form, m.itemType === 'consumable' ? t('pharmacy.itemType.consumable') : null].filter(Boolean).join(' · ');
</script>

<template>
  <VAutocomplete
    v-model="model"
    :items="items"
    :loading="loading"
    :item-title="titleOf"
    return-object
    no-filter
    clearable
    :density="density ?? 'default'"
    :autofocus="autofocus"
    :label="label ?? t('pharmacy.pickItem')"
    :no-data-text="t('pharmacy.pickItemNoData')"
    prepend-inner-icon="mdi-magnify"
    :data-testid="testid"
    @update:search="onSearch"
  >
    <template #item="{ props: p, item }">
      <VListItem v-bind="p" :subtitle="subtitle(item)" />
    </template>
  </VAutocomplete>
</template>
