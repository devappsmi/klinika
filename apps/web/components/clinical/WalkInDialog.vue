<script setup lang="ts">
import type { PatientSummary, Practitioner } from '~/composables/useClinical';

/** Walk-in check-in (FR-APT-005): the ticket is the check-in, numbered per site per day. */
const props = defineProps<{ patient?: PatientSummary | null }>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ saved: [ticket: { id: string; label: string }] }>();
const { t } = useI18n();
const describe = useClinicalErrors();

const chosen = ref<PatientSummary | null>(null);
const practitioners = ref<Practitioner[]>([]);
const form = reactive({ practitionerUserId: null as string | null, priority: 'normal' as 'normal' | 'urgent', reason: '' });
const busy = ref(false);
const error = ref<string | null>(null);

watch(open, async (v) => {
  if (!v) return;
  error.value = null;
  chosen.value = props.patient ?? null;
  Object.assign(form, { practitionerUserId: null, priority: 'normal', reason: '' });
  try {
    practitioners.value = (await apiCall<Practitioner[]>('/v1/practitioners')).filter((p) => p.status === 'active' && p.canSign);
  } catch {
    practitioners.value = [];
  }
}, { immediate: true });

async function save() {
  if (!chosen.value) return;
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<{ id: string; label: string }>('/v1/queue', { method: 'POST', body: { patientId: chosen.value.id, practitionerUserId: form.practitionerUserId, priority: form.priority, reason: form.reason || null } });
    emit('saved', r);
    open.value = false;
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VDialog v-model="open" max-width="560">
    <VCard>
      <VCardTitle>{{ t('clinical.queue.checkInTitle') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <ClinicalPatientSearchField v-if="!patient" v-model="chosen" autofocus class="mb-2" />
        <div v-else class="mb-4 text-body-1 font-weight-medium">{{ patient.displayName }} · {{ patient.mrn }}</div>
        <VSelect v-model="form.practitionerUserId" :items="practitioners" item-title="displayName" item-value="userId" :label="t('clinical.queue.practitioner')" :hint="t('clinical.queue.practitionerHint')" persistent-hint clearable variant="outlined" density="comfortable" class="mb-3" />
        <VBtnToggle v-model="form.priority" mandatory density="comfortable" variant="outlined" color="primary" class="mb-4">
          <VBtn value="normal">{{ t('clinical.queue.priority.normal') }}</VBtn>
          <VBtn value="urgent" color="clinical-allergy">{{ t('clinical.queue.priority.urgent') }}</VBtn>
        </VBtnToggle>
        <VTextField v-model="form.reason" :label="t('clinical.queue.reason')" maxlength="500" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="open = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!chosen" :loading="busy" data-testid="checkin-save" @click="save">{{ t('clinical.queue.checkIn') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
