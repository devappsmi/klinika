<script setup lang="ts">
import { addDays, type Slot, type SlotsResponse } from '~/composables/useAppointments';

/**
 * The free slots of one practitioner on one day (FR-APT-002). Full, past and on-leave slots
 * are shown but cannot be chosen; a slot with a quota shows how many places are left.
 */
const props = defineProps<{ practitionerUserId: string | null }>();
const date = defineModel<string>('date', { required: true });
const selected = defineModel<string | null>({ default: null });
const emit = defineEmits<{ pick: [slot: Slot] }>();
const { t } = useI18n();
const { fmt } = useLocalization();
const describe = useAppointmentErrors();

const data = ref<SlotsResponse | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
async function load() {
  if (!props.practitionerUserId || !date.value) {
    data.value = null;
    return;
  }
  loading.value = true;
  error.value = null;
  try {
    data.value = await apiCall<SlotsResponse>('/v1/appointments/slots', { query: { practitionerUserId: props.practitionerUserId, date: date.value } });
  } catch (e) {
    error.value = describe(e);
  } finally {
    loading.value = false;
  }
}
watch(() => [props.practitionerUserId, date.value], load, { immediate: true });
defineExpose({ reload: load });

const usable = (s: Slot) => s.bookable;
function choose(s: Slot) {
  if (!usable(s)) return;
  selected.value = s.startsAt;
  emit('pick', s);
}
const onLeave = computed(() => (data.value?.slots.length ?? 0) > 0 && data.value!.slots.every((s) => s.blocked));
const freeCount = computed(() => data.value?.slots.filter(usable).length ?? 0);
</script>

<template>
  <div data-testid="slot-picker">
    <div class="d-flex align-center ga-1 mb-2">
      <VBtn icon="mdi-chevron-left" size="small" variant="text" :title="t('appointments.prevDay')" @click="date = addDays(date, -1)" />
      <VTextField v-model="date" type="date" density="compact" hide-details style="max-width: 190px" :label="t('appointments.date')" />
      <VBtn icon="mdi-chevron-right" size="small" variant="text" :title="t('appointments.nextDay')" @click="date = addDays(date, 1)" />
      <VSpacer />
      <span v-if="data" class="text-caption text-medium-emphasis">{{ t('appointments.slots.free', { n: freeCount }, freeCount) }}</span>
    </div>
    <VAlert v-if="error" type="error" variant="tonal" density="compact" :text="error" />
    <VProgressLinear v-if="loading" indeterminate color="primary" class="mb-2" />
    <p v-if="!practitionerUserId" class="text-body-2 text-medium-emphasis">{{ t('appointments.slots.choosePractitioner') }}</p>
    <VAlert v-else-if="onLeave" type="warning" variant="tonal" density="compact" :text="t('appointments.slots.onLeave')" />
    <p v-else-if="data && !data.slots.length" class="text-body-2 text-medium-emphasis">{{ t('appointments.slots.none') }}</p>
    <div v-else-if="data" class="d-flex flex-wrap ga-2">
      <VChip
        v-for="s in data.slots"
        :key="s.startsAt"
        :disabled="!usable(s)"
        :color="selected === s.startsAt ? 'primary' : usable(s) ? 'success' : undefined"
        :variant="selected === s.startsAt ? 'flat' : 'tonal'"
        :data-testid="`slot-${fmt.time(s.startsAt)}`"
        label
        @click="choose(s)"
      >
        {{ fmt.time(s.startsAt) }}
        <span v-if="s.capacity > 1" class="ml-1 text-caption">{{ s.available }}/{{ s.capacity }}</span>
        <VIcon v-else-if="!usable(s) && !s.past && !s.blocked && !s.beyondHorizon" icon="mdi-account" size="x-small" class="ml-1" />
      </VChip>
    </div>
  </div>
</template>
