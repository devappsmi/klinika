<script setup lang="ts">
/** Past medical, medication, surgical, family and social history (FR-CLN-014). */
const props = defineProps<{ patientId: string }>();
const { t } = useI18n();
const auth = useAuth();
const describe = useClinicalErrors();
const canWrite = computed(() => auth.can('clinical.write') || auth.can('clinical.write_authorized_sections'));

interface Entry { id: string; kind: string; description: string; onset: string | null; status: 'active' | 'resolved' | 'entered_in_error'; recordedAt: string }
const KINDS = ['condition', 'medication', 'surgery', 'family', 'social', 'other'] as const;
const rows = ref<Entry[]>([]);
const error = ref<string | null>(null);
async function load() {
  try {
    rows.value = await apiCall<Entry[]>(`/v1/patients/${props.patientId}/history`);
  } catch (e) {
    error.value = describe(e);
  }
}
watch(() => props.patientId, load, { immediate: true });
const grouped = computed(() => KINDS.map((k) => ({ kind: k, items: rows.value.filter((r) => r.kind === k) })).filter((g) => g.items.length));

const dialog = ref(false);
const busy = ref(false);
const form = reactive({ kind: 'condition' as (typeof KINDS)[number], description: '', onset: '' });
async function add() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall(`/v1/patients/${props.patientId}/history`, { method: 'POST', body: { kind: form.kind, description: form.description, onset: form.onset || null } });
    dialog.value = false;
    Object.assign(form, { kind: 'condition', description: '', onset: '' });
    await load();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
async function setStatus(e: Entry, status: Entry['status']) {
  try {
    await apiCall(`/v1/patients/${props.patientId}/history/${e.id}`, { method: 'PATCH', body: { status } });
    await load();
  } catch (err) {
    error.value = describe(err);
  }
}
</script>

<template>
  <div>
    <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-3" :text="error" />
    <div class="d-flex mb-2">
      <VSpacer />
      <VBtn v-if="canWrite" size="small" color="primary" variant="tonal" prepend-icon="mdi-plus" @click="dialog = true">{{ t('clinical.history.add') }}</VBtn>
    </div>
    <p v-if="!rows.length" class="text-body-2 text-medium-emphasis">{{ t('clinical.history.empty') }}</p>
    <div v-for="g in grouped" :key="g.kind" class="mb-3">
      <div class="text-subtitle-2 mb-1">{{ t(`clinical.history.kinds.${g.kind}`) }}</div>
      <VList density="compact" border rounded>
        <VListItem v-for="e in g.items" :key="e.id" :title="e.description" :subtitle="[e.onset, e.status === 'resolved' ? t('clinical.history.resolved') : null].filter(Boolean).join(' · ')">
          <template v-if="canWrite" #append>
            <VMenu>
              <template #activator="{ props: p }"><VBtn v-bind="p" icon="mdi-dots-vertical" size="small" variant="text" /></template>
              <VList density="compact">
                <VListItem v-if="e.status === 'active'" :title="t('clinical.history.markResolved')" @click="setStatus(e, 'resolved')" />
                <VListItem v-else :title="t('clinical.history.markActive')" @click="setStatus(e, 'active')" />
                <VListItem :title="t('clinical.allergy.markError')" @click="setStatus(e, 'entered_in_error')" />
              </VList>
            </VMenu>
          </template>
        </VListItem>
      </VList>
    </div>

    <VDialog v-model="dialog" max-width="520">
      <VCard>
        <VCardTitle>{{ t('clinical.history.add') }}</VCardTitle>
        <VCardText>
          <VSelect v-model="form.kind" :items="KINDS.map((k) => ({ value: k, title: t(`clinical.history.kinds.${k}`) }))" :label="t('clinical.history.kind')" variant="outlined" density="comfortable" class="mb-2" />
          <VTextarea v-model="form.description" :label="t('clinical.history.description')" rows="2" auto-grow class="mb-2" />
          <VTextField v-model="form.onset" :label="t('clinical.history.onset')" :hint="t('clinical.history.onsetHint')" persistent-hint />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="primary" variant="flat" :disabled="!form.description.trim()" :loading="busy" @click="add">{{ t('actions.save') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>
  </div>
</template>
