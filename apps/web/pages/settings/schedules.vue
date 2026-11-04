<script setup lang="ts">
import type { Practitioner } from '~/composables/useClinical';
import { hhmm, weekdayName, type ScheduleBlock, type ScheduleSession, type ScheduleView } from '~/composables/useAppointments';

/**
 * Doctor schedules (FR-APT-001): weekly sessions, one-off sessions, leave — and the clinic's
 * booking rules (FR-APT-013). The days and hours of a session never change once created (its
 * appointments hang on them): to change hours, end the session and add a new one.
 */
const { t } = useI18n();
useHead({ title: t('nav.schedules') });
const auth = useAuth();
const { fmt, bundle } = useLocalization();
const describe = useAppointmentErrors();
const canManageAll = computed(() => auth.can('config.manage'));
const canLeave = computed(() => canManageAll.value || auth.can('appointments.manage') || auth.can('appointments.own_schedule'));

// Who can be scheduled: everyone for a configuration manager, oneself for a practitioner.
const practitioners = ref<{ id: string; name: string }[]>([]);
const practitionerUserId = ref<string | null>(null);
onMounted(async () => {
  try {
    if (auth.can('users.read') || auth.can('clinical.read') || auth.can('queue.manage')) {
      const rows = await apiCall<Practitioner[]>('/v1/practitioners');
      practitioners.value = rows.filter((p) => p.status === 'active' && p.canSign).map((p) => ({ id: p.userId, name: p.displayName }));
    }
    if (!canManageAll.value && auth.can('appointments.own_schedule') && auth.me.value) {
      practitioners.value = practitioners.value.filter((p) => p.id === auth.me.value!.userId);
      if (!practitioners.value.length) practitioners.value = [{ id: auth.me.value.userId, name: auth.me.value.displayName }];
    }
    practitionerUserId.value = practitioners.value[0]?.id ?? null;
  } catch (e) {
    error.value = describe(e);
  }
});
const mayEdit = computed(() => canManageAll.value || (auth.can('appointments.own_schedule') && practitionerUserId.value === auth.me.value?.userId));

const view = ref<ScheduleView | null>(null);
const error = ref<string | null>(null);
const snackbar = ref<string | null>(null);
async function load() {
  if (!practitionerUserId.value) return;
  try {
    view.value = await apiCall<ScheduleView>('/v1/schedules', { query: { practitionerUserId: practitionerUserId.value } });
    error.value = null;
  } catch (e) {
    error.value = describe(e);
  }
}
watch(practitionerUserId, load);
const weekly = computed(() => (view.value?.sessions ?? []).filter((s) => s.weekday !== null).sort((a, b) => a.weekday! - b.weekday! || a.startTime.localeCompare(b.startTime)));
const oneOff = computed(() => (view.value?.sessions ?? []).filter((s) => s.onDate !== null && s.onDate >= (view.value?.today ?? '')).sort((a, b) => a.onDate!.localeCompare(b.onDate!)));
const live = (s: ScheduleSession) => s.active && !s.ended;
const day = (d: string) => fmt.value.date(`${d}T12:00:00Z`);

// ---- add session ----
const addOpen = ref(false);
const form = reactive({ kind: 'weekly' as 'weekly' | 'once', weekdays: [] as number[], onDate: '', startTime: '08:00', endTime: '12:00', slotMinutes: 15, capacity: 1, validFrom: '', validTo: '', note: '' });
const formError = ref<string | null>(null);
const busy = ref<string | null>(null);
function openAdd() {
  Object.assign(form, { kind: 'weekly', weekdays: [], onDate: view.value?.today ?? '', startTime: '08:00', endTime: '12:00', slotMinutes: 15, capacity: 1, validFrom: view.value?.today ?? '', validTo: '', note: '' });
  formError.value = null;
  addOpen.value = true;
}
const weekdayItems = computed(() => [1, 2, 3, 4, 5, 6, 7].map((d) => ({ value: d, title: weekdayName(bundle.value.locale, d) })));
const formValid = computed(() => form.startTime < form.endTime && form.slotMinutes >= 5 && form.capacity >= 1 && (form.kind === 'once' ? Boolean(form.onDate) : form.weekdays.length > 0));
async function saveSession() {
  if (!practitionerUserId.value) return;
  busy.value = 'add';
  formError.value = null;
  try {
    const base = { practitionerUserId: practitionerUserId.value, startTime: form.startTime, endTime: form.endTime, slotMinutes: Number(form.slotMinutes), capacity: Number(form.capacity), note: form.note.trim() || null };
    if (form.kind === 'once') await apiCall('/v1/schedules/sessions', { method: 'POST', body: { ...base, onDate: form.onDate } });
    else for (const weekday of form.weekdays) await apiCall('/v1/schedules/sessions', { method: 'POST', body: { ...base, weekday, validFrom: form.validFrom || undefined, validTo: form.validTo || null } });
    addOpen.value = false;
    snackbar.value = t('schedules.saved');
  } catch (e) {
    formError.value = describe(e);
  } finally {
    busy.value = null;
    await load();
  }
}

// ---- change session ----
const editing = ref<ScheduleSession | null>(null);
const edit = reactive({ capacity: 1, validTo: '', note: '' });
const editError = ref<string | null>(null);
function openEdit(s: ScheduleSession) {
  editing.value = s;
  Object.assign(edit, { capacity: s.capacity, validTo: s.validTo ?? '', note: s.note ?? '' });
  editError.value = null;
}
const affected = ref<{ id: string; startsAt: string }[]>([]);
async function patch(s: ScheduleSession, body: Record<string, unknown>) {
  busy.value = s.id;
  editError.value = null;
  try {
    const r = await apiCall<{ affectedAppointments: { id: string; startsAt: string }[] }>(`/v1/schedules/sessions/${s.id}`, { method: 'PATCH', body });
    affected.value = r.affectedAppointments;
    editing.value = null;
    snackbar.value = t('schedules.saved');
  } catch (e) {
    editError.value = describe(e);
    if (!editing.value) snackbar.value = editError.value;
  } finally {
    busy.value = null;
    await load();
  }
}
const saveEdit = () => editing.value && patch(editing.value, { capacity: Number(edit.capacity), validTo: editing.value.weekday ? edit.validTo || null : undefined, note: edit.note.trim() || null });

// ---- leave ----
const leaveOpen = ref(false);
const leave = reactive({ fromDate: '', toDate: '', kind: 'leave' as 'leave' | 'other', reason: '' });
const leaveError = ref<string | null>(null);
function openLeave() {
  Object.assign(leave, { fromDate: view.value?.today ?? '', toDate: view.value?.today ?? '', kind: 'leave', reason: '' });
  leaveError.value = null;
  leaveOpen.value = true;
}
async function saveLeave() {
  if (!practitionerUserId.value) return;
  busy.value = 'leave';
  leaveError.value = null;
  try {
    const r = await apiCall<{ affectedAppointments: { id: string; startsAt: string }[] }>('/v1/schedules/blocks', { method: 'POST', body: { practitionerUserId: practitionerUserId.value, fromDate: leave.fromDate, toDate: leave.toDate, kind: leave.kind, reason: leave.reason.trim() } });
    affected.value = r.affectedAppointments;
    leaveOpen.value = false;
    snackbar.value = t('schedules.leaveSaved');
  } catch (e) {
    leaveError.value = describe(e);
  } finally {
    busy.value = null;
    await load();
  }
}
async function cancelLeave(b: ScheduleBlock) {
  busy.value = b.id;
  try {
    await apiCall(`/v1/schedules/blocks/${b.id}/cancel`, { method: 'POST' });
    await load();
  } catch (e) {
    snackbar.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const blockLabel = (b: ScheduleBlock) => {
  const end = new Date(new Date(b.endsAt).getTime() - 1);
  const a = fmt.value.date(b.startsAt);
  const z = fmt.value.date(end);
  return a === z ? a : `${a} – ${z}`;
};

// ---- booking rules (FR-APT-013) ----
const siteId = ref<string | null>(null);
const cfg = useConfig(siteId);
const rules = reactive({ horizon: 90, noShow: 15 });
watch(() => cfg.byKey.value, (k) => {
  if (k['appointments.booking_horizon_days']) rules.horizon = k['appointments.booking_horizon_days'].value as number;
  if (k['appointments.no_show_after_minutes']) rules.noShow = k['appointments.no_show_after_minutes'].value as number;
}, { immediate: true });
const rulesError = ref<string | null>(null);
async function saveRules() {
  busy.value = 'rules';
  rulesError.value = null;
  try {
    const k = cfg.byKey.value;
    if (k['appointments.booking_horizon_days']?.value !== Number(rules.horizon)) await cfg.set('appointments.booking_horizon_days', Number(rules.horizon));
    if (k['appointments.no_show_after_minutes']?.value !== Number(rules.noShow)) await cfg.set('appointments.no_show_after_minutes', Number(rules.noShow));
    snackbar.value = t('schedules.saved');
  } catch (e) {
    rulesError.value = cfg.describeError(e as never, t);
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-2">
    <h1 class="text-h5">{{ t('nav.schedules') }}</h1>
    <VSpacer />
    <VSelect v-model="practitionerUserId" :items="practitioners" item-title="name" item-value="id" :label="t('appointments.practitioner')" density="compact" hide-details variant="outlined" style="max-width: 300px" data-testid="schedule-practitioner" />
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('schedules.intro') }}</p>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
  <VAlert v-if="affected.length" type="warning" variant="tonal" class="mb-4" closable :title="t('schedules.affectedTitle', { n: affected.length }, affected.length)" @click:close="affected = []">
    {{ affected.map((a) => fmt.dateTime(a.startsAt)).join(' · ') }}
    <div class="mt-1"><NuxtLink :to="`/appointments?practitioner=${practitionerUserId}`">{{ t('schedules.affectedLink') }}</NuxtLink></div>
  </VAlert>

  <VRow v-if="practitionerUserId">
    <VCol cols="12" lg="8">
      <VCard class="mb-4">
        <VCardTitle class="d-flex align-center text-subtitle-1">
          {{ t('schedules.weekly') }}
          <VSpacer />
          <VBtn v-if="mayEdit" size="small" color="primary" variant="tonal" prepend-icon="mdi-plus" data-testid="session-add" @click="openAdd">{{ t('schedules.addSession') }}</VBtn>
        </VCardTitle>
        <VTable density="comfortable">
          <thead>
            <tr>
              <th>{{ t('schedules.day') }}</th>
              <th>{{ t('schedules.hours') }}</th>
              <th>{{ t('schedules.slot') }}</th>
              <th>{{ t('schedules.capacity') }}</th>
              <th>{{ t('schedules.valid') }}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in weekly" :key="s.id" :class="{ 'text-disabled': !live(s) }" :data-testid="`session-${s.weekday}-${hhmm(s.startTime)}`">
              <td class="font-weight-medium">{{ weekdayName(bundle.locale, s.weekday!) }}</td>
              <td class="text-no-wrap">{{ hhmm(s.startTime) }}–{{ hhmm(s.endTime) }}</td>
              <td class="text-no-wrap">{{ t('schedules.minutes', { n: s.slotMinutes }) }}</td>
              <td>{{ s.capacity }}</td>
              <td class="text-caption">
                <span class="text-no-wrap">{{ day(s.validFrom) }}</span> – <span class="text-no-wrap">{{ s.validTo ? day(s.validTo) : t('schedules.open') }}</span>
                <VChip v-if="!s.active" size="x-small" variant="tonal" class="ml-1">{{ t('schedules.inactive') }}</VChip>
                <VChip v-else-if="s.ended" size="x-small" variant="tonal" class="ml-1">{{ t('schedules.ended') }}</VChip>
                <div v-if="s.note">{{ s.note }}</div>
              </td>
              <td class="text-right text-no-wrap">
                <template v-if="mayEdit && live(s)">
                  <VBtn icon="mdi-pencil" size="small" variant="text" :title="t('actions.edit')" @click="openEdit(s)" />
                  <VBtn icon="mdi-pause-circle-outline" size="small" variant="text" :title="t('schedules.deactivate')" :loading="busy === s.id" @click="patch(s, { active: false })" />
                </template>
              </td>
            </tr>
            <tr v-if="!weekly.length"><td colspan="6" class="text-medium-emphasis">{{ t('schedules.noWeekly') }}</td></tr>
          </tbody>
        </VTable>
      </VCard>

      <VCard>
        <VCardTitle class="text-subtitle-1">{{ t('schedules.oneOff') }}</VCardTitle>
        <VList v-if="oneOff.length" density="compact">
          <VListItem v-for="s in oneOff" :key="s.id" :class="{ 'text-disabled': !s.active }">
            <VListItemTitle>{{ day(s.onDate!) }} · {{ hhmm(s.startTime) }}–{{ hhmm(s.endTime) }} · {{ t('schedules.minutes', { n: s.slotMinutes }) }}<template v-if="s.capacity > 1"> · {{ t('schedules.capacityN', { n: s.capacity }) }}</template></VListItemTitle>
            <VListItemSubtitle v-if="s.note">{{ s.note }}</VListItemSubtitle>
            <template #append>
              <VBtn v-if="mayEdit && s.active" size="small" variant="text" :loading="busy === s.id" @click="patch(s, { active: false })">{{ t('schedules.deactivate') }}</VBtn>
            </template>
          </VListItem>
        </VList>
        <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('schedules.noOneOff') }}</VCardText>
      </VCard>
    </VCol>

    <VCol cols="12" lg="4">
      <VCard class="mb-4">
        <VCardTitle class="d-flex align-center text-subtitle-1">
          {{ t('schedules.leave') }}
          <VSpacer />
          <VBtn v-if="canLeave" size="small" variant="tonal" prepend-icon="mdi-calendar-remove" data-testid="leave-add" @click="openLeave">{{ t('schedules.addLeave') }}</VBtn>
        </VCardTitle>
        <VList v-if="view?.blocks.length" density="compact" lines="two">
          <VListItem v-for="b in view.blocks" :key="b.id">
            <VListItemTitle>{{ blockLabel(b) }}</VListItemTitle>
            <VListItemSubtitle>{{ t(`schedules.blockKind.${b.kind}`) }} · {{ b.reason }}</VListItemSubtitle>
            <template #append>
              <VBtn v-if="canLeave" size="small" variant="text" :loading="busy === b.id" @click="cancelLeave(b)">{{ t('schedules.cancelLeave') }}</VBtn>
            </template>
          </VListItem>
        </VList>
        <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('schedules.noLeave') }}</VCardText>
      </VCard>

      <VCard v-if="canManageAll">
        <VCardTitle class="text-subtitle-1">{{ t('schedules.rules') }}</VCardTitle>
        <VCardText>
          <VAlert v-if="rulesError" type="error" variant="tonal" density="compact" class="mb-3" :text="rulesError" />
          <VTextField v-model.number="rules.horizon" type="number" min="1" max="366" :label="t('schedules.horizon')" :suffix="t('schedules.days')" :hint="t('schedules.horizonHint')" persistent-hint class="mb-3" />
          <VTextField v-model.number="rules.noShow" type="number" min="0" max="240" :label="t('schedules.noShowAfter')" :suffix="t('schedules.minutesShort')" :hint="t('schedules.noShowHint')" persistent-hint />
        </VCardText>
        <VCardActions><VSpacer /><VBtn color="primary" variant="flat" :loading="busy === 'rules'" @click="saveRules">{{ t('actions.save') }}</VBtn></VCardActions>
      </VCard>
    </VCol>
  </VRow>
  <VCard v-else><VCardText class="text-body-2 text-medium-emphasis">{{ t('schedules.noPractitioners') }}</VCardText></VCard>

  <VDialog v-model="addOpen" max-width="600" scrollable>
    <VCard data-testid="session-dialog">
      <VCardTitle>{{ t('schedules.addSession') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="formError" type="error" variant="tonal" class="mb-3" :text="formError" />
        <VBtnToggle v-model="form.kind" mandatory density="compact" color="primary" variant="outlined" class="mb-3">
          <VBtn value="weekly">{{ t('schedules.everyWeek') }}</VBtn>
          <VBtn value="once">{{ t('schedules.once') }}</VBtn>
        </VBtnToggle>
        <VSelect v-if="form.kind === 'weekly'" v-model="form.weekdays" :items="weekdayItems" multiple chips closable-chips :label="t('schedules.days')" variant="outlined" density="comfortable" data-testid="session-weekdays" />
        <VTextField v-else v-model="form.onDate" type="date" :label="t('appointments.date')" />
        <VRow dense>
          <VCol cols="6" sm="3"><VTextField v-model="form.startTime" type="time" :label="t('schedules.from')" data-testid="session-start" /></VCol>
          <VCol cols="6" sm="3"><VTextField v-model="form.endTime" type="time" :label="t('schedules.to')" data-testid="session-end" /></VCol>
          <VCol cols="6" sm="3"><VTextField v-model.number="form.slotMinutes" type="number" min="5" max="720" :label="t('schedules.slot')" :suffix="t('schedules.minutesShort')" data-testid="session-slot" /></VCol>
          <VCol cols="6" sm="3"><VTextField v-model.number="form.capacity" type="number" min="1" max="200" :label="t('schedules.capacity')" :hint="t('schedules.capacityHint')" data-testid="session-capacity" /></VCol>
        </VRow>
        <VRow v-if="form.kind === 'weekly'" dense>
          <VCol cols="6"><VTextField v-model="form.validFrom" type="date" :label="t('schedules.validFrom')" /></VCol>
          <VCol cols="6"><VTextField v-model="form.validTo" type="date" :label="t('schedules.validTo')" :hint="t('schedules.validToHint')" persistent-hint /></VCol>
        </VRow>
        <VTextField v-model="form.note" :label="t('schedules.note')" :counter="200" maxlength="200" />
        <p class="text-caption text-medium-emphasis">{{ t('schedules.fixedHint') }}</p>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="addOpen = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!formValid" :loading="busy === 'add'" data-testid="session-save" @click="saveSession">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="Boolean(editing)" max-width="460" @update:model-value="(v) => { if (!v) editing = null; }">
    <VCard v-if="editing">
      <VCardTitle class="text-wrap">{{ editing.weekday ? weekdayName(bundle.locale, editing.weekday) : day(editing.onDate!) }} {{ hhmm(editing.startTime) }}–{{ hhmm(editing.endTime) }}</VCardTitle>
      <VCardText>
        <VAlert v-if="editError" type="error" variant="tonal" class="mb-3" :text="editError" />
        <VTextField v-model.number="edit.capacity" type="number" min="1" max="200" :label="t('schedules.capacity')" />
        <VTextField v-if="editing.weekday" v-model="edit.validTo" type="date" :label="t('schedules.validTo')" :hint="t('schedules.endHint')" persistent-hint class="mb-2" />
        <VTextField v-model="edit.note" :label="t('schedules.note')" :counter="200" maxlength="200" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="editing = null">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :loading="busy === editing.id" @click="saveEdit">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog v-model="leaveOpen" max-width="480">
    <VCard data-testid="leave-dialog">
      <VCardTitle>{{ t('schedules.addLeave') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="leaveError" type="error" variant="tonal" class="mb-3" :text="leaveError" />
        <VRow dense>
          <VCol cols="6"><VTextField v-model="leave.fromDate" type="date" :label="t('schedules.firstDay')" data-testid="leave-from" /></VCol>
          <VCol cols="6"><VTextField v-model="leave.toDate" type="date" :label="t('schedules.lastDay')" data-testid="leave-to" /></VCol>
        </VRow>
        <VSelect v-model="leave.kind" :items="(['leave', 'other'] as const).map((k) => ({ value: k, title: t(`schedules.blockKind.${k}`) }))" :label="t('schedules.kind')" variant="outlined" density="comfortable" />
        <VTextField v-model="leave.reason" :label="t('clinical.reason')" data-testid="leave-reason" />
        <p class="text-caption text-medium-emphasis">{{ t('schedules.leaveHint') }}</p>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="leaveOpen = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!leave.fromDate || !leave.toDate || !leave.reason.trim()" :loading="busy === 'leave'" data-testid="leave-save" @click="saveLeave">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
