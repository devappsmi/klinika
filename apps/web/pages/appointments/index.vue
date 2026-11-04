<script setup lang="ts">
import { addDays, APPOINTMENT_STATUS_COLOR, type Appointment, type AppointmentEvent, type AppointmentList, type ScheduleView, type Slot } from '~/composables/useAppointments';

/**
 * Appointments of a day (UC-02): the day's bookings with their state, and the free slots of a
 * practitioner to book into. Check-in sends the patient to today's queue; the consultation
 * then starts from the queue as for a walk-in (BR-006).
 */
const { t } = useI18n();
useHead({ title: t('nav.appointments') });
const route = useRoute();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useAppointmentErrors();

const date = ref(typeof route.query.date === 'string' ? route.query.date : '');
const practitionerUserId = ref<string | null>(typeof route.query.practitioner === 'string' ? route.query.practitioner : null);
const list = ref<AppointmentList | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
const snackbar = ref<string | null>(null);
const canManage = computed(() => auth.can('appointments.manage'));
const canCheckIn = computed(() => auth.can('appointments.manage') || auth.can('queue.manage'));

// Practitioners with a schedule are the bookable ones.
const { data: schedule } = useApi<ScheduleView>('/v1/schedules');
const practitioners = computed(() => {
  const seen = new Map<string, string>();
  for (const s of schedule.value?.sessions ?? []) if (s.active && !s.ended) seen.set(s.practitionerUserId, s.practitionerName);
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
});

async function load() {
  loading.value = true;
  try {
    list.value = await apiCall<AppointmentList>('/v1/appointments', { query: { date: date.value || undefined, practitionerUserId: practitionerUserId.value || undefined } });
    if (!date.value && list.value.date) date.value = list.value.date;
    error.value = null;
  } catch (e) {
    error.value = describe(e);
  } finally {
    loading.value = false;
  }
}
watch([date, practitionerUserId], () => {
  void navigateTo({ query: { ...route.query, date: date.value || undefined, practitioner: practitionerUserId.value || undefined } }, { replace: true });
  void load();
});
onMounted(load);
const isToday = computed(() => Boolean(list.value && date.value === list.value.today));

// ---- booking ----
const bookOpen = ref(false);
const bookAt = ref<string | null>(null);
const bookPatient = ref<{ id: string; displayName: string; mrn: string } | null>(null);
function openBook(slot?: Slot) {
  bookAt.value = slot?.startsAt ?? null;
  bookOpen.value = true;
}
onMounted(async () => {
  // From the patient record: /appointments?book=<patientId>
  if (typeof route.query.book === 'string') {
    try {
      const p = await apiCall<{ id: string; displayName: string; mrn: string }>(`/v1/patients/${route.query.book}`);
      bookPatient.value = { id: p.id, displayName: p.displayName, mrn: p.mrn };
      openBook();
    } catch (e) {
      error.value = describe(e);
    }
  }
});
const slotPicker = ref<{ reload: () => Promise<void> } | null>(null);
async function booked(a: Appointment) {
  snackbar.value = t('appointments.booked', { time: fmt.value.dateTime(a.startsAt) });
  bookPatient.value = null;
  await load();
  await slotPicker.value?.reload();
}

// ---- actions ----
const busy = ref<string | null>(null);
async function act(a: Appointment, kind: 'confirm' | 'no-show' | 'check-in') {
  busy.value = `${kind}-${a.id}`;
  try {
    const r = await apiCall<{ ticket?: { label: string } }>(`/v1/appointments/${a.id}/${kind}`, { method: 'POST', body: { rowVersion: a.rowVersion } });
    if (kind === 'check-in' && r.ticket) snackbar.value = t('clinical.queue.checkedIn', { label: r.ticket.label });
    await load();
    await slotPicker.value?.reload();
  } catch (e) {
    snackbar.value = describe(e);
    if ((e as { code?: string }).code === 'STALE_RECORD') await load();
  } finally {
    busy.value = null;
  }
}
const rescheduling = ref<Appointment | null>(null);
async function rescheduled(a: Appointment) {
  rescheduling.value = null;
  snackbar.value = t('appointments.rescheduled', { time: fmt.value.dateTime(a.startsAt) });
  await load();
  await slotPicker.value?.reload();
}
const cancelling = ref<Appointment | null>(null);
const cancelError = ref<string | null>(null);
async function cancel(reason: string) {
  const a = cancelling.value;
  if (!a) return;
  busy.value = 'cancel';
  cancelError.value = null;
  try {
    await apiCall(`/v1/appointments/${a.id}/cancel`, { method: 'POST', body: { reason, rowVersion: a.rowVersion } });
    cancelling.value = null;
    await load();
    await slotPicker.value?.reload();
  } catch (e) {
    cancelError.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const history = ref<{ a: Appointment; events: AppointmentEvent[] } | null>(null);
async function openHistory(a: Appointment) {
  try {
    const r = await apiCall<{ events: AppointmentEvent[] }>(`/v1/appointments/${a.id}`);
    history.value = { a, events: r.events };
  } catch (e) {
    snackbar.value = describe(e);
  }
}
const started = (a: Appointment) => new Date(a.startsAt).getTime() <= Date.now();
const open = (a: Appointment) => a.status === 'booked' || a.status === 'confirmed';
const counts = computed(() => {
  const xs = list.value?.appointments ?? [];
  return { total: xs.filter((a) => a.status !== 'cancelled').length, arrived: xs.filter((a) => a.status === 'checked_in').length };
});
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.appointments') }}</h1>
    <span v-if="list" class="text-body-2 text-medium-emphasis">{{ t('appointments.counts', counts) }}</span>
    <VSpacer />
    <div class="d-flex align-center ga-1">
      <VBtn icon="mdi-chevron-left" variant="text" :title="t('appointments.prevDay')" @click="date = addDays(date, -1)" />
      <VTextField v-model="date" type="date" density="compact" hide-details style="width: 180px" :label="t('appointments.date')" data-testid="appointments-date" />
      <VBtn icon="mdi-chevron-right" variant="text" :title="t('appointments.nextDay')" @click="date = addDays(date, 1)" />
      <VBtn v-if="list && !isToday" variant="text" @click="date = list.today">{{ t('appointments.today') }}</VBtn>
    </div>
    <VSelect v-model="practitionerUserId" :items="[{ id: null, name: t('appointments.allPractitioners') }, ...practitioners]" item-title="name" item-value="id" density="compact" hide-details variant="outlined" style="max-width: 260px" :label="t('appointments.practitioner')" data-testid="appointments-practitioner" />
    <VBtn icon="mdi-refresh" variant="text" :loading="loading" :title="t('actions.refresh')" @click="load" />
    <VBtn v-if="canManage" color="primary" prepend-icon="mdi-calendar-plus" data-testid="appointment-book" @click="openBook()">{{ t('appointments.book') }}</VBtn>
  </div>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />

  <VRow>
    <VCol cols="12" lg="7">
      <VCard>
        <VList v-if="list?.appointments.length" lines="two">
          <template v-for="(a, i) in list.appointments" :key="a.id">
            <VDivider v-if="i" />
            <VListItem :data-testid="`appointment-${a.patient?.mrn ?? a.id}`" :class="{ 'text-disabled': a.status === 'cancelled' }">
              <template #prepend>
                <div class="text-center mr-3" style="min-width: 64px">
                  <div class="text-subtitle-1 font-weight-bold">{{ fmt.time(a.startsAt) }}</div>
                  <div v-if="a.ticket" class="text-caption">#{{ a.ticket.label }}</div>
                </div>
              </template>
              <VListItemTitle class="d-flex align-center flex-wrap ga-2">
                <NuxtLink v-if="a.patient" :to="`/patients/${a.patient.id}`" class="text-decoration-none text-high-emphasis font-weight-medium">{{ a.patient.displayName }}</NuxtLink>
                <span v-else class="text-medium-emphasis">{{ t('appointments.patientHidden') }}</span>
                <span v-if="a.patient" class="text-body-2 text-medium-emphasis">{{ a.patient.mrn }}</span>
                <VChip size="x-small" :color="APPOINTMENT_STATUS_COLOR[a.displayStatus]" variant="tonal" :data-testid="`appointment-status-${a.patient?.mrn ?? a.id}`">{{ t(`appointments.status.${a.displayStatus}`) }}</VChip>
                <VChip v-if="a.onLeave" size="x-small" color="warning" variant="flat" prepend-icon="mdi-alert">{{ t('appointments.onLeave') }}</VChip>
                <VChip v-if="a.rescheduleCount" size="x-small" variant="outlined">{{ t('appointments.rescheduledCount', { n: a.rescheduleCount }, a.rescheduleCount) }}</VChip>
              </VListItemTitle>
              <VListItemSubtitle>
                {{ a.practitionerName }}<template v-if="a.reason"> · {{ a.reason }}</template><template v-if="a.status === 'cancelled' && a.cancelReason"> · {{ a.cancelReason }}</template>
              </VListItemSubtitle>
              <template #append>
                <div class="d-flex flex-wrap ga-1 justify-end align-center">
                  <VBtn v-if="a.ticket?.encounterId && auth.can('clinical.read')" size="small" variant="tonal" color="primary" :to="`/encounters/${a.ticket.encounterId}`">{{ t('clinical.queue.openEncounter') }}</VBtn>
                  <template v-if="open(a)">
                    <VBtn v-if="canCheckIn && isToday" size="small" color="primary" variant="flat" :loading="busy === `check-in-${a.id}`" :data-testid="`appointment-checkin-${a.patient?.mrn ?? a.id}`" @click="act(a, 'check-in')">{{ t('appointments.checkIn') }}</VBtn>
                    <VBtn v-if="canManage && a.status === 'booked'" size="small" variant="text" :loading="busy === `confirm-${a.id}`" @click="act(a, 'confirm')">{{ t('appointments.confirm') }}</VBtn>
                  </template>
                  <VMenu>
                    <template #activator="{ props: p }"><VBtn v-bind="p" icon="mdi-dots-vertical" size="small" variant="text" :data-testid="`appointment-menu-${a.patient?.mrn ?? a.id}`" /></template>
                    <VList density="compact">
                      <template v-if="canManage && open(a)">
                        <VListItem :title="t('appointments.reschedule')" prepend-icon="mdi-calendar-arrow-right" @click="rescheduling = a" />
                        <VListItem :title="t('appointments.cancel')" prepend-icon="mdi-calendar-remove" @click="cancelling = a" />
                        <VListItem v-if="started(a)" :title="t('appointments.noShow')" prepend-icon="mdi-account-off" @click="act(a, 'no-show')" />
                      </template>
                      <VListItem :title="t('appointments.history')" prepend-icon="mdi-history" @click="openHistory(a)" />
                    </VList>
                  </VMenu>
                </div>
              </template>
            </VListItem>
          </template>
        </VList>
        <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('appointments.none') }}</VCardText>
      </VCard>
    </VCol>
    <VCol cols="12" lg="5">
      <VCard>
        <VCardTitle class="text-subtitle-1">{{ t('appointments.freeSlots') }}</VCardTitle>
        <VCardText>
          <AppointmentsSlotPicker v-if="date" ref="slotPicker" v-model:date="date" :practitioner-user-id="practitionerUserId" @pick="(s) => canManage && openBook(s)" />
          <p v-if="practitionerUserId && canManage" class="text-caption text-medium-emphasis mt-2">{{ t('appointments.slotsHint') }}</p>
        </VCardText>
      </VCard>
    </VCol>
  </VRow>

  <AppointmentsBookDialog v-if="date" v-model="bookOpen" :practitioners="practitioners" :patient="bookPatient" :practitioner-user-id="practitionerUserId" :date="date" :starts-at="bookAt" @booked="booked" />
  <AppointmentsRescheduleDialog :appointment="rescheduling" :practitioners="practitioners" @close="rescheduling = null" @done="rescheduled" />
  <ClinicalReasonDialog
    :model-value="Boolean(cancelling)"
    :title="t('appointments.cancelTitle', { name: cancelling?.patient?.displayName ?? '', time: cancelling ? fmt.dateTime(cancelling.startsAt) : '' })"
    :label="t('clinical.reason')"
    :confirm="t('appointments.cancel')"
    color="error"
    :min-length="3"
    :busy="busy === 'cancel'"
    :error="cancelError"
    @update:model-value="(v: boolean) => { if (!v) { cancelling = null; cancelError = null; } }"
    @confirm="cancel"
  />
  <VDialog :model-value="Boolean(history)" max-width="560" @update:model-value="(v) => { if (!v) history = null; }">
    <VCard v-if="history">
      <VCardTitle class="text-wrap">{{ t('appointments.historyTitle', { name: history.a.patient?.displayName ?? '' }) }}</VCardTitle>
      <VList density="compact" lines="two">
        <VListItem v-for="e in history.events" :key="e.id">
          <VListItemTitle>{{ t(`appointments.event.${e.kind}`) }}<template v-if="e.kind === 'rescheduled' && e.fromStartsAt && e.toStartsAt">: {{ fmt.dateTime(e.fromStartsAt) }} → {{ fmt.dateTime(e.toStartsAt) }}</template></VListItemTitle>
          <VListItemSubtitle>{{ fmt.dateTime(e.at) }}<template v-if="e.actorName"> · {{ e.actorName }}</template><template v-if="e.reason"> · {{ e.reason }}</template></VListItemSubtitle>
        </VListItem>
      </VList>
      <VCardActions><VSpacer /><VBtn variant="text" @click="history = null">{{ t('actions.close') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
