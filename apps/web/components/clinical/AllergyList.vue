<script setup lang="ts">
import type { Allergy, AllergyStatus } from '~/composables/useClinical';

/**
 * Allergies (FR-PAT-006). "No known allergies" is recorded as an answer; entries are never
 * deleted — they become inactive or "entered in error", and the audit keeps the old value.
 */
const props = defineProps<{ patientId: string; compact?: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const auth = useAuth();
const describe = useClinicalErrors();
const canWrite = computed(() => auth.can('clinical.write') || auth.can('clinical.write_authorized_sections'));

const showAll = ref(false);
const data = ref<{ allergyStatus: AllergyStatus; allergies: Allergy[] } | null>(null);
const error = ref<string | null>(null);
async function load() {
  try {
    data.value = await apiCall(`/v1/patients/${props.patientId}/allergies`, { query: { all: String(showAll.value) } });
  } catch (e) {
    error.value = describe(e);
  }
}
watch([() => props.patientId, showAll], load, { immediate: true });

const CATEGORIES = ['medication', 'food', 'environment', 'other'] as const;
const SEVERITIES = ['mild', 'moderate', 'severe', 'unknown'] as const;
const dialog = ref(false);
const form = reactive({ category: 'medication' as Allergy['category'], substance: '', reaction: '', severity: 'unknown' as Allergy['severity'] });
const busy = ref(false);
function openAdd() {
  Object.assign(form, { category: 'medication', substance: '', reaction: '', severity: 'unknown' });
  error.value = null;
  dialog.value = true;
}
async function add() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall(`/v1/patients/${props.patientId}/allergies`, { method: 'POST', body: { ...form, reaction: form.reaction || null } });
    dialog.value = false;
    await load();
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
async function setStatus(a: Allergy, status: 'active' | 'inactive' | 'entered_in_error') {
  error.value = null;
  try {
    await apiCall(`/v1/patients/${props.patientId}/allergies/${a.id}`, { method: 'PATCH', body: { status } });
    await load();
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  }
}
async function noneKnown() {
  error.value = null;
  try {
    await apiCall(`/v1/patients/${props.patientId}/allergy-status`, { method: 'POST', body: { status: 'no_known' } });
    await load();
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  }
}
const severityColor = (s: Allergy['severity']) => (s === 'severe' ? 'clinical-allergy' : s === 'moderate' ? 'clinical-alert' : 'secondary');
defineExpose({ reload: load });
</script>

<template>
  <div>
    <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-3" :text="error" />
    <div class="d-flex align-center flex-wrap ga-2 mb-2">
      <span v-if="data" class="text-body-2 text-medium-emphasis">{{ t(`clinical.allergy.status.${data.allergyStatus}`) }}</span>
      <VSpacer />
      <VSwitch v-if="!compact" v-model="showAll" :label="t('clinical.allergy.showAll')" density="compact" hide-details color="primary" />
      <VBtn v-if="canWrite && data && data.allergyStatus !== 'recorded' && data.allergyStatus !== 'no_known'" size="small" variant="tonal" data-testid="allergy-none-known" @click="noneKnown">{{ t('clinical.allergy.markNoneKnown') }}</VBtn>
      <VBtn v-if="canWrite" size="small" color="primary" variant="tonal" prepend-icon="mdi-plus" data-testid="allergy-add" @click="openAdd">{{ t('clinical.allergy.add') }}</VBtn>
    </div>
    <VList v-if="data?.allergies.length" density="compact" border rounded>
      <VListItem v-for="a in data.allergies" :key="a.id" :class="{ 'text-disabled': a.status && a.status !== 'active' }">
        <template #prepend><VIcon icon="mdi-alert-octagon" :color="a.status === 'active' || !a.status ? severityColor(a.severity) : undefined" /></template>
        <VListItemTitle>
          <span :class="{ 'text-decoration-line-through': a.status === 'entered_in_error' }">{{ a.substance }}</span>
          <VChip size="x-small" class="ml-2" :color="severityColor(a.severity)" variant="tonal">{{ t(`clinical.allergy.severity.${a.severity}`) }}</VChip>
          <VChip size="x-small" class="ml-1" variant="outlined">{{ t(`clinical.allergy.category.${a.category}`) }}</VChip>
          <VChip v-if="a.status && a.status !== 'active'" size="x-small" class="ml-1" variant="tonal">{{ t(`clinical.allergy.statuses.${a.status}`) }}</VChip>
        </VListItemTitle>
        <VListItemSubtitle v-if="a.reaction">{{ a.reaction }}</VListItemSubtitle>
        <template v-if="canWrite && a.status !== 'entered_in_error'" #append>
          <VMenu>
            <template #activator="{ props: p }"><VBtn v-bind="p" icon="mdi-dots-vertical" size="small" variant="text" /></template>
            <VList density="compact">
              <VListItem v-if="a.status !== 'inactive'" :title="t('clinical.allergy.markInactive')" @click="setStatus(a, 'inactive')" />
              <VListItem v-else :title="t('clinical.allergy.markActive')" @click="setStatus(a, 'active')" />
              <VListItem :title="t('clinical.allergy.markError')" @click="setStatus(a, 'entered_in_error')" />
            </VList>
          </VMenu>
        </template>
      </VListItem>
    </VList>

    <VDialog v-model="dialog" max-width="520">
      <VCard>
        <VCardTitle>{{ t('clinical.allergy.add') }}</VCardTitle>
        <VCardText>
          <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
          <VTextField v-model="form.substance" :label="t('clinical.allergy.substance')" autofocus class="mb-2" />
          <VSelect v-model="form.category" :items="CATEGORIES.map((c) => ({ value: c, title: t(`clinical.allergy.category.${c}`) }))" :label="t('clinical.allergy.categoryLabel')" variant="outlined" density="comfortable" class="mb-2" />
          <VSelect v-model="form.severity" :items="SEVERITIES.map((c) => ({ value: c, title: t(`clinical.allergy.severity.${c}`) }))" :label="t('clinical.allergy.severityLabel')" variant="outlined" density="comfortable" class="mb-2" />
          <VTextField v-model="form.reaction" :label="t('clinical.allergy.reaction')" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="primary" variant="flat" :disabled="!form.substance.trim()" :loading="busy" data-testid="allergy-save" @click="add">{{ t('actions.save') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>
  </div>
</template>
