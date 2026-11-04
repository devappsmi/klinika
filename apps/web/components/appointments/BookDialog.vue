<script setup lang="ts">
import type { PatientSummary } from '~/composables/useClinical';
import { APPOINTMENT_CHANNELS, type Appointment, type AppointmentChannel } from '~/composables/useAppointments';

/**
 * Book an appointment (UC-02 steps 1–3): patient, practitioner, a free slot, the reason. The
 * server revalidates the slot; if someone else took it meanwhile, its alternatives are offered.
 */
const open = defineModel<boolean>({ required: true });
const props = defineProps<{
  practitioners: { id: string; name: string }[];
  patient?: { id: string; displayName: string; mrn: string } | null;
  practitionerUserId?: string | null;
  date: string;
  startsAt?: string | null;
}>();
const emit = defineEmits<{ booked: [a: Appointment] }>();
const { t } = useI18n();
const { fmt, bundle } = useLocalization();
const describe = useAppointmentErrors();

const patient = ref<PatientSummary | null>(null);
const practitionerUserId = ref<string | null>(null);
const day = ref('');
const startsAt = ref<string | null>(null);
const reason = ref('');
const channel = ref<AppointmentChannel>('desk');
const error = ref<string | null>(null);
const alternatives = ref<{ startsAt: string; practitionerUserId: string }[]>([]);
const busy = ref(false);
const picker = ref<{ reload: () => Promise<void> } | null>(null);

let resetting = false;
watch(open, async (v) => {
  if (!v) return;
  resetting = true;
  patient.value = null;
  practitionerUserId.value = props.practitionerUserId ?? (props.practitioners.length === 1 ? props.practitioners[0]!.id : null);
  day.value = props.date;
  startsAt.value = props.startsAt ?? null;
  reason.value = '';
  channel.value = 'desk';
  error.value = null;
  alternatives.value = [];
  await nextTick();
  resetting = false;
}, { immediate: true });
// Another practitioner: the chosen time was theirs no more.
watch(practitionerUserId, () => { if (!resetting) startsAt.value = null; });

const patientId = computed(() => props.patient?.id ?? patient.value?.id ?? null);
const valid = computed(() => Boolean(patientId.value && practitionerUserId.value && startsAt.value));

async function submit() {
  if (!valid.value) return;
  busy.value = true;
  error.value = null;
  alternatives.value = [];
  try {
    const a = await apiCall<Appointment>('/v1/appointments', { method: 'POST', body: { patientId: patientId.value, practitionerUserId: practitionerUserId.value, startsAt: startsAt.value, reason: reason.value.trim() || null, channel: channel.value } });
    open.value = false;
    emit('booked', a);
  } catch (e) {
    error.value = describe(e);
    alternatives.value = ((e as { alternatives?: { startsAt: string; practitionerUserId: string }[] }).alternatives ?? []);
    startsAt.value = null;
    await picker.value?.reload();
  } finally {
    busy.value = false;
  }
}
function takeAlternative(a: { startsAt: string }) {
  startsAt.value = a.startsAt;
  day.value = new Intl.DateTimeFormat('en-CA', { timeZone: bundle.value.timezone }).format(new Date(a.startsAt));
  error.value = null;
  alternatives.value = [];
}
</script>

<template>
  <VDialog v-model="open" max-width="640" scrollable>
    <VCard data-testid="book-dialog">
      <VCardTitle>{{ t('appointments.book') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-3" :text="error">
          <div v-if="alternatives.length" class="mt-2">
            <div class="text-body-2 mb-1">{{ t('appointments.alternatives') }}</div>
            <div class="d-flex flex-wrap ga-2">
              <VChip v-for="a in alternatives" :key="a.startsAt" size="small" color="primary" variant="tonal" label @click="takeAlternative(a)">{{ fmt.dateTime(a.startsAt) }}</VChip>
            </div>
          </div>
        </VAlert>
        <div v-if="props.patient" class="mb-3">
          <div class="text-caption text-medium-emphasis">{{ t('clinical.print.patient') }}</div>
          <div class="text-subtitle-1">{{ props.patient.displayName }} <span class="text-body-2 text-medium-emphasis">{{ props.patient.mrn }}</span></div>
        </div>
        <ClinicalPatientSearchField v-else v-model="patient" :label="t('clinical.print.patient')" autofocus />
        <VSelect v-model="practitionerUserId" :items="practitioners" item-title="name" item-value="id" :label="t('appointments.practitioner')" variant="outlined" density="comfortable" data-testid="book-practitioner" />
        <AppointmentsSlotPicker ref="picker" v-model="startsAt" v-model:date="day" :practitioner-user-id="practitionerUserId" />
        <VRow dense class="mt-3">
          <VCol cols="12" sm="8"><VTextField v-model="reason" :label="t('appointments.reason')" :counter="500" maxlength="500" data-testid="book-reason" /></VCol>
          <VCol cols="12" sm="4"><VSelect v-model="channel" :items="APPOINTMENT_CHANNELS.map((c) => ({ value: c, title: t(`appointments.channel.${c}`) }))" :label="t('appointments.channelLabel')" variant="outlined" density="comfortable" /></VCol>
        </VRow>
      </VCardText>
      <VCardActions>
        <span v-if="startsAt" class="text-body-2 ml-2">{{ fmt.dateTime(startsAt) }}</span>
        <VSpacer />
        <VBtn variant="text" @click="open = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!valid" :loading="busy" data-testid="book-save" @click="submit">{{ t('appointments.book') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
