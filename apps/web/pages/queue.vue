<script setup lang="ts">
import { QUEUE_STATUS_COLOR, type QueueTicket } from '~/composables/useClinical';

/**
 * Today's queue (FR-APT-005…007, 012): walk-in check-in, call, start the consultation.
 * Urgent patients first, then by arrival. The board refreshes itself every 30 seconds.
 */
const { t } = useI18n();
useHead({ title: t('nav.queue') });
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();

const FILTERS = ['active', 'all', 'done'] as const;
const filter = ref<(typeof FILTERS)[number]>('active');
const statusQuery = computed(() => (filter.value === 'active' ? 'waiting,called,in_consultation' : filter.value === 'done' ? 'completed,cancelled,no_show' : undefined));
const board = ref<{ date: string; tickets: QueueTicket[] } | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
async function load() {
  loading.value = true;
  try {
    board.value = await apiCall('/v1/queue', { query: statusQuery.value ? { status: statusQuery.value } : {} });
    error.value = null;
  } catch (e) {
    error.value = describe(e);
  } finally {
    loading.value = false;
  }
}
watch(filter, load);
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void load();
  timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 30_000);
});
onBeforeUnmount(() => clearInterval(timer));

const walkIn = ref(false);
const snackbar = ref<string | null>(null);
const canQueue = computed(() => auth.can('queue.manage'));
const canStart = computed(() => auth.can('clinical.write') || auth.can('clinical.write_authorized_sections'));
const busy = ref<string | null>(null);

async function act(tk: QueueTicket, kind: 'call' | 'no-show') {
  busy.value = tk.id;
  try {
    await apiCall(`/v1/queue/${tk.id}/${kind}`, { method: 'POST' });
    await load();
  } catch (e) {
    snackbar.value = describe(e);
  } finally {
    busy.value = null;
  }
}
async function start(tk: QueueTicket) {
  busy.value = tk.id;
  try {
    const r = await apiCall<{ id: string }>('/v1/encounters', { method: 'POST', body: { patientId: tk.patient.id, queueTicketId: tk.id } });
    await navigateTo(`/encounters/${r.id}`);
  } catch (e) {
    snackbar.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const cancelling = ref<QueueTicket | null>(null);
const cancelBusy = ref(false);
const cancelError = ref<string | null>(null);
async function cancel(reason: string) {
  if (!cancelling.value) return;
  cancelBusy.value = true;
  cancelError.value = null;
  try {
    await apiCall(`/v1/queue/${cancelling.value.id}/cancel`, { method: 'POST', body: { reason } });
    cancelling.value = null;
    await load();
  } catch (e) {
    cancelError.value = describe(e);
  } finally {
    cancelBusy.value = false;
  }
}
const counts = computed(() => {
  const ts = board.value?.tickets ?? [];
  return { waiting: ts.filter((x) => x.status === 'waiting' || x.status === 'called').length, seeing: ts.filter((x) => x.status === 'in_consultation').length };
});
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.queue') }}</h1>
    <span v-if="board" class="text-body-2 text-medium-emphasis">{{ fmt.date(`${board.date}T12:00:00Z`) }} · {{ t('clinical.queue.counts', counts) }}</span>
    <VSpacer />
    <VBtnToggle v-model="filter" mandatory density="compact" variant="outlined" color="primary">
      <VBtn v-for="f in FILTERS" :key="f" :value="f" size="small">{{ t(`clinical.queue.filter.${f}`) }}</VBtn>
    </VBtnToggle>
    <VBtn icon="mdi-refresh" variant="text" :loading="loading" :title="t('actions.refresh')" @click="load" />
    <VBtn v-if="canQueue" color="primary" prepend-icon="mdi-account-arrow-right" data-testid="queue-walkin" @click="walkIn = true">{{ t('clinical.queue.walkIn') }}</VBtn>
  </div>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />

  <VCard>
    <VList v-if="board?.tickets.length" lines="two">
      <template v-for="(tk, i) in board.tickets" :key="tk.id">
        <VDivider v-if="i" />
        <VListItem :data-testid="`ticket-${tk.label}`">
          <template #prepend>
            <VAvatar :color="tk.priority === 'urgent' && ['waiting', 'called'].includes(tk.status) ? 'clinical-allergy' : QUEUE_STATUS_COLOR[tk.status]" variant="flat" rounded="lg" size="48" class="mr-3">
              <span class="text-subtitle-1 font-weight-bold">{{ tk.label }}</span>
            </VAvatar>
          </template>
          <VListItemTitle class="d-flex align-center flex-wrap ga-2">
            <NuxtLink :to="`/patients/${tk.patient.id}`" class="text-decoration-none text-high-emphasis font-weight-medium">{{ tk.patient.displayName }}</NuxtLink>
            <span class="text-body-2 text-medium-emphasis">{{ tk.patient.mrn }}</span>
            <VChip size="x-small" :color="QUEUE_STATUS_COLOR[tk.status]" variant="tonal">{{ t(`clinical.queue.status.${tk.status}`) }}</VChip>
            <VChip v-if="tk.priority === 'urgent'" size="x-small" color="clinical-allergy" variant="flat">{{ t('clinical.queue.priority.urgent') }}</VChip>
            <VChip v-if="tk.appointment" size="x-small" color="primary" variant="outlined" prepend-icon="mdi-calendar-clock">{{ t('appointments.queueChip', { time: fmt.time(tk.appointment.startsAt) }) }}</VChip>
          </VListItemTitle>
          <VListItemSubtitle>
            {{ t('clinical.queue.arrived', { time: fmt.time(tk.arrivedAt) }) }}
            <template v-if="tk.practitionerName"> · {{ tk.practitionerName }}</template>
            <template v-if="tk.reason"> · {{ tk.reason }}</template>
          </VListItemSubtitle>
          <template #append>
            <div class="d-flex flex-wrap ga-1 justify-end">
              <VBtn v-if="tk.encounterId" size="small" variant="tonal" color="primary" :to="`/encounters/${tk.encounterId}`">{{ t('clinical.queue.openEncounter') }}</VBtn>
              <template v-else-if="['waiting', 'called'].includes(tk.status)">
                <VBtn v-if="canQueue || auth.can('clinical.write')" size="small" variant="text" :loading="busy === tk.id" @click="act(tk, 'call')">{{ t('clinical.queue.call') }}</VBtn>
                <VBtn v-if="canStart" size="small" color="primary" variant="flat" :loading="busy === tk.id" :data-testid="`ticket-start-${tk.label}`" @click="start(tk)">{{ t('clinical.encounter.start') }}</VBtn>
                <VMenu v-if="canQueue">
                  <template #activator="{ props: p }"><VBtn v-bind="p" icon="mdi-dots-vertical" size="small" variant="text" /></template>
                  <VList density="compact">
                    <VListItem :title="t('clinical.queue.noShow')" @click="act(tk, 'no-show')" />
                    <VListItem :title="t('clinical.queue.cancel')" @click="cancelling = tk" />
                  </VList>
                </VMenu>
              </template>
            </div>
          </template>
        </VListItem>
      </template>
    </VList>
    <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('clinical.queue.empty') }}</VCardText>
  </VCard>

  <ClinicalWalkInDialog v-model="walkIn" @saved="(r) => { snackbar = t('clinical.queue.checkedIn', { label: r.label }); load(); }" />
  <ClinicalReasonDialog :model-value="Boolean(cancelling)" :title="t('clinical.queue.cancelTitle', { label: cancelling?.label ?? '' })" :label="t('clinical.reason')" :confirm="t('clinical.queue.cancel')" color="error" :busy="cancelBusy" :error="cancelError" @update:model-value="(v) => { if (!v) cancelling = null; }" @confirm="cancel" />
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
