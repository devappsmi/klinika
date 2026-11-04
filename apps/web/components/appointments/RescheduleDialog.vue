<script setup lang="ts">
import type { Appointment } from '~/composables/useAppointments';

/** FR-APT-004: move an appointment — another slot, possibly another practitioner — with the reason. */
const props = defineProps<{ appointment: Appointment | null; practitioners: { id: string; name: string }[] }>();
const emit = defineEmits<{ close: []; done: [a: Appointment] }>();
const { t } = useI18n();
const { fmt, bundle } = useLocalization();
const describe = useAppointmentErrors();

const practitionerUserId = ref<string | null>(null);
const day = ref('');
const startsAt = ref<string | null>(null);
const reason = ref('');
const error = ref<string | null>(null);
const busy = ref(false);
const picker = ref<{ reload: () => Promise<void> } | null>(null);
let resetting = false;
watch(() => props.appointment, async (a) => {
  if (!a) return;
  resetting = true;
  practitionerUserId.value = a.practitionerUserId;
  day.value = new Intl.DateTimeFormat('en-CA', { timeZone: bundle.value.timezone }).format(new Date(a.startsAt));
  startsAt.value = null;
  reason.value = '';
  error.value = null;
  await nextTick();
  resetting = false;
}, { immediate: true });
watch(practitionerUserId, () => { if (!resetting) startsAt.value = null; });

async function submit() {
  const a = props.appointment;
  if (!a || !startsAt.value) return;
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<Appointment>(`/v1/appointments/${a.id}/reschedule`, { method: 'POST', body: { startsAt: startsAt.value, practitionerUserId: practitionerUserId.value, reason: reason.value.trim(), rowVersion: a.rowVersion } });
    emit('done', r);
  } catch (e) {
    error.value = describe(e);
    startsAt.value = null;
    await picker.value?.reload();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VDialog :model-value="Boolean(appointment)" max-width="640" scrollable @update:model-value="(v) => { if (!v) emit('close'); }">
    <VCard v-if="appointment" data-testid="reschedule-dialog">
      <VCardTitle class="text-wrap">{{ t('appointments.rescheduleTitle', { name: appointment.patient?.displayName ?? '', time: fmt.dateTime(appointment.startsAt) }) }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-3" :text="error" />
        <VSelect v-model="practitionerUserId" :items="practitioners" item-title="name" item-value="id" :label="t('appointments.practitioner')" variant="outlined" density="comfortable" />
        <AppointmentsSlotPicker ref="picker" v-model="startsAt" v-model:date="day" :practitioner-user-id="practitionerUserId" />
        <VTextField v-model="reason" class="mt-3" :label="t('appointments.rescheduleReason')" :hint="t('appointments.rescheduleHint')" persistent-hint data-testid="reschedule-reason" />
      </VCardText>
      <VCardActions>
        <span v-if="startsAt" class="text-body-2 ml-2">{{ fmt.dateTime(startsAt) }}</span>
        <VSpacer />
        <VBtn variant="text" @click="emit('close')">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!startsAt || reason.trim().length < 3" :loading="busy" data-testid="reschedule-save" @click="submit">{{ t('appointments.reschedule') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
