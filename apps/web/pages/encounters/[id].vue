<script setup lang="ts">
import { ENCOUNTER_STATUS_COLOR, isOpenEncounter, type EncounterView } from '~/composables/useClinical';

/**
 * Encounter workspace (UC-03, FR-CLN-001…018) on the Patient Shell.
 *  · Allergy gate: the practitioner acknowledges allergies before the consultation unlocks.
 *  · Note autosaves (FR-CLN-018): only changed fields are sent, with the row version read; the
 *    unsaved text is also kept in this tab so a reload does not lose it.
 *  · Sign-off names what is missing (FR-CLN-016); signed = read-only, then correction
 *    (within the clinic's window) or addendum.
 */
const { t } = useI18n();
const route = useRoute();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
const id = computed(() => String(route.params.id));

const view = ref<EncounterView | null>(null);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const notice = ref<string | null>(null);

const practitioner = computed(() => auth.can('clinical.write'));
const nurse = computed(() => !practitioner.value && auth.can('clinical.write_authorized_sections'));
const status = computed(() => view.value?.encounter.status);
const open = computed(() => Boolean(status.value && isOpenEncounter(status.value)));
const gate = computed(() => open.value && practitioner.value && !view.value?.encounter.allergiesReviewedAt);
const editable = computed(() => open.value && (practitioner.value || nurse.value) && !gate.value);
const practitionerEdits = computed(() => editable.value && practitioner.value && status.value === 'in_progress');
/** A signed (not yet closed) visit takes a supplementary prescription from a prescriber who may amend signed records. */
const supplementable = computed(() => ['finalized', 'amended'].includes(status.value ?? '') && auth.can('prescriptions.create') && auth.can('clinical.amend'));
/** A visit in progress or signed (not yet closed) takes test orders from a practitioner who may write the record. */
const orderable = computed(() => practitioner.value && ['in_progress', 'finalized', 'amended'].includes(status.value ?? ''));
useHead({ title: () => (view.value?.patient ? `${view.value.patient.displayName} · ${t('clinical.encounter.title')}` : t('clinical.encounter.title')) });

// ---- note state ---------------------------------------------------------------------------
type Field = 'chiefComplaint' | 'reasonForVisit' | 'subjective' | 'objective' | 'assessment' | 'plan' | 'education' | 'followUpWhen' | 'followUpInstructions';
const FIELDS: Field[] = ['chiefComplaint', 'reasonForVisit', 'subjective', 'objective', 'assessment', 'plan', 'education', 'followUpWhen', 'followUpInstructions'];
const NURSE_FIELDS: Field[] = ['chiefComplaint', 'reasonForVisit', 'subjective'];
const SECTIONS: Field[] = ['subjective', 'objective', 'assessment', 'plan', 'education'];
type Values = Record<Field, string>;
const empty = (): Values => Object.fromEntries(FIELDS.map((f) => [f, ''])) as Values;
const form = reactive<Values>(empty());
const base = ref<Values>(empty());
const conflict = ref<Field[]>([]);
const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle');
const savedAt = ref<Date | null>(null);

function serverValues(v: EncounterView): Values {
  const e = v.encounter;
  return {
    chiefComplaint: e.chiefComplaint ?? '',
    reasonForVisit: e.reasonForVisit ?? '',
    subjective: e.note.subjective ?? '',
    objective: e.note.objective ?? '',
    assessment: e.note.assessment ?? '',
    plan: e.note.plan ?? '',
    education: e.note.education ?? '',
    followUpWhen: e.note.followUp?.when ?? '',
    followUpInstructions: e.note.followUp?.instructions ?? '',
  };
}
const dirtyFields = () => FIELDS.filter((f) => form[f] !== base.value[f]);
const canWriteField = (f: Field) => editable.value && (practitioner.value || NURSE_FIELDS.includes(f));

/** Take the server's copy, keeping local edits whose server value did not move underneath them. */
function sync(v: EncounterView, initial = false) {
  const server = serverValues(v);
  const dirty = initial ? [] : dirtyFields();
  const clash: Field[] = [];
  for (const f of FIELDS) {
    if (!dirty.includes(f)) form[f] = server[f];
    else if (server[f] !== base.value[f] && server[f] !== form[f]) clash.push(f);
  }
  base.value = { ...server, ...Object.fromEntries(clash.map((f) => [f, base.value[f]])) };
  conflict.value = clash;
}

async function load(initial = false) {
  try {
    const v = await apiCall<EncounterView>(`/v1/encounters/${id.value}`);
    view.value = v;
    sync(v, initial);
    if (initial) restoreLocal(v);
    loadError.value = null;
  } catch (e) {
    loadError.value = describe(e);
  }
}
onMounted(() => load(true));
watch(id, () => load(true));

// Unsaved text survives a reload of this tab (sessionStorage, cleared on save and sign-out).
interface LocalDraft { values: Partial<Values>; base: Partial<Values> }
function restoreLocal(v: EncounterView) {
  const d = draftStore.read<LocalDraft>(id.value);
  if (!d || !isOpenEncounter(v.encounter.status)) return draftStore.clear(id.value);
  const server = serverValues(v);
  const usable = (Object.keys(d.values) as Field[]).filter((f) => FIELDS.includes(f) && d.base[f] === server[f]);
  for (const f of usable) form[f] = d.values[f] ?? '';
  if (usable.length) {
    notice.value = t('clinical.encounter.restored');
    scheduleSave();
  } else draftStore.clear(id.value);
}
function keepLocal() {
  const dirty = dirtyFields();
  if (!dirty.length) return draftStore.clear(id.value);
  draftStore.write(id.value, { values: Object.fromEntries(dirty.map((f) => [f, form[f]])), base: Object.fromEntries(dirty.map((f) => [f, base.value[f]])) } satisfies LocalDraft);
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSave() {
  keepLocal();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void save(), 1500);
}
watch(form, () => { if (editable.value) scheduleSave(); }, { deep: true });

function patchBody(fields: Field[]) {
  const body: Record<string, unknown> = {};
  const note: Record<string, unknown> = {};
  const val = (f: Field) => (form[f].trim() ? form[f] : null);
  for (const f of fields) {
    if (f === 'chiefComplaint' || f === 'reasonForVisit') body[f] = val(f);
    else if (f === 'followUpWhen' || f === 'followUpInstructions') note.followUp = { when: form.followUpWhen.trim() || null, instructions: form.followUpInstructions.trim() || null };
    else note[f] = val(f);
  }
  if (Object.keys(note).length) body.note = note;
  return body;
}

let saving: Promise<boolean> | null = null;
async function save(retry = true): Promise<boolean> {
  if (saving) return saving;
  const fields = dirtyFields().filter((f) => !conflict.value.includes(f) && canWriteField(f));
  if (!fields.length || !view.value) return true;
  saving = (async () => {
    saveState.value = 'saving';
    const sent = Object.fromEntries(fields.map((f) => [f, form[f]])) as Partial<Values>;
    try {
      const r = await apiCall<{ rowVersion: number }>(`/v1/encounters/${id.value}`, { method: 'PATCH', body: { ...patchBody(fields), rowVersion: view.value!.encounter.rowVersion } });
      view.value!.encounter.rowVersion = r.rowVersion;
      base.value = { ...base.value, ...sent };
      keepLocal();
      saveState.value = 'saved';
      savedAt.value = new Date();
      return true;
    } catch (e) {
      const err = e as { code?: string };
      if (err.code === 'STALE_RECORD' && retry) {
        // Someone changed the encounter (often a vital sign or a diagnosis): reload, keep our text.
        await load();
        saving = null;
        return save(false);
      }
      saveState.value = 'error';
      actionError.value = describe(e);
      return false;
    } finally {
      saving = null;
    }
  })();
  return saving;
}
function resolveConflict(useMine: boolean) {
  if (!view.value) return;
  const server = serverValues(view.value);
  for (const f of conflict.value) {
    if (!useMine) form[f] = server[f];
    base.value[f] = server[f];
  }
  conflict.value = [];
  if (useMine) void save();
}
onBeforeUnmount(() => {
  clearTimeout(saveTimer);
  keepLocal();
});

// ---- actions --------------------------------------------------------------------------------
const busy = ref<string | null>(null);
async function run(key: string, fn: () => Promise<unknown>, then: () => unknown = () => load()) {
  busy.value = key;
  actionError.value = null;
  try {
    await fn();
    await then();
  } catch (e) {
    actionError.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const takeOver = () => run('takeover', () => apiCall(`/v1/encounters/${id.value}/take-over`, { method: 'POST' }));
async function sign() {
  clearTimeout(saveTimer);
  if (!(await save())) return;
  await run('sign', async () => {
    try {
      await apiCall(`/v1/encounters/${id.value}/finalize`, { method: 'POST', body: { rowVersion: view.value!.encounter.rowVersion } });
      draftStore.clear(id.value);
    } catch (e) {
      if ((e as { code?: string }).code === 'STALE_RECORD') {
        await load();
        throw { code: 'ENCOUNTER_CHANGED' };
      }
      throw e;
    }
  });
}
const closeEncounter = () => run('close', () => apiCall(`/v1/encounters/${id.value}/close`, { method: 'POST' }));

const cancelOpen = ref(false);
const cancelError = ref<string | null>(null);
async function cancelEncounter(reason: string) {
  cancelError.value = null;
  busy.value = 'cancel';
  try {
    await apiCall(`/v1/encounters/${id.value}/cancel`, { method: 'POST', body: { reason } });
    draftStore.clear(id.value);
    cancelOpen.value = false;
    await load();
  } catch (e) {
    cancelError.value = describe(e);
  } finally {
    busy.value = null;
  }
}

const addendumOpen = ref(false);
const addendumText = ref('');
async function addAddendum() {
  await run('addendum', () => apiCall(`/v1/encounters/${id.value}/addenda`, { method: 'POST', body: { text: addendumText.value.trim() } }), async () => {
    addendumOpen.value = false;
    addendumText.value = '';
    await load();
  });
}

const correcting = ref(false);
const correction = reactive({ reason: '', values: empty() });
function openCorrection() {
  if (!view.value) return;
  correction.reason = '';
  correction.values = serverValues(view.value);
  correcting.value = true;
}
async function submitCorrection() {
  if (!view.value) return;
  const server = serverValues(view.value);
  const changed = FIELDS.filter((f) => correction.values[f] !== server[f]);
  const v = correction.values;
  const note: Record<string, unknown> = {};
  for (const f of changed.filter((x) => SECTIONS.includes(x))) note[f] = v[f].trim() || null;
  if (changed.some((f) => f.startsWith('followUp'))) note.followUp = { when: v.followUpWhen.trim() || null, instructions: v.followUpInstructions.trim() || null };
  const changes: Record<string, unknown> = {};
  if (changed.includes('chiefComplaint')) changes.chiefComplaint = v.chiefComplaint.trim() || null;
  if (changed.includes('reasonForVisit')) changes.reasonForVisit = v.reasonForVisit.trim() || null;
  if (Object.keys(note).length) changes.note = note;
  await run('correct', () => apiCall(`/v1/encounters/${id.value}/corrections`, { method: 'POST', body: { reason: correction.reason.trim(), rowVersion: view.value!.encounter.rowVersion, changes } }), async () => {
    correcting.value = false;
    await load(true);
  });
}

/** The server's list, minus what the person has typed since (the server re-checks on signing). */
const missingLabels = computed(() => {
  const filled = (v: string) => v.trim().length > 0;
  return (view.value?.missing ?? [])
    .filter((m) => !(m === 'plan' && filled(form.plan)) && !(m === 'chief_complaint' && filled(form.chiefComplaint)) && !(m === 'findings' && filled(form.objective)))
    .map((m) => t(`clinical.missing.${m}`));
});
const fieldLabel = (f: Field) => t(`clinical.encounter.fields.${f}`);
</script>

<template>
  <VAlert v-if="loadError" type="error" variant="tonal" :text="loadError" />
  <template v-else-if="view && view.patient">
    <ClinicalPatientHeader :patient="view.patient" :allergies="view.allergies" :allergy-status="view.patient.allergyStatus">
      <template #actions>
        <div class="text-right">
          <VChip :color="ENCOUNTER_STATUS_COLOR[view.encounter.status]" variant="flat" data-testid="encounter-status">{{ t(`clinical.encounter.status.${view.encounter.status}`) }}<template v-if="view.encounter.version > 1"> · v{{ view.encounter.version }}</template></VChip>
          <div class="text-caption text-medium-emphasis mt-1">{{ fmt.dateTime(view.encounter.startedAt) }} · {{ view.encounter.practitionerName }}</div>
        </div>
      </template>
    </ClinicalPatientHeader>

    <VAlert v-if="actionError" type="error" variant="tonal" density="compact" class="mb-4" closable :text="actionError" @click:close="actionError = null" />
    <VAlert v-if="notice" type="info" variant="tonal" density="compact" class="mb-4" closable :text="notice" @click:close="notice = null" />
    <VAlert v-if="conflict.length" type="warning" variant="tonal" class="mb-4" :title="t('clinical.encounter.conflictTitle')">
      {{ t('clinical.encounter.conflictBody', { fields: conflict.map(fieldLabel).join(', ') }) }}
      <template #append>
        <VBtn size="small" variant="text" @click="resolveConflict(false)">{{ t('clinical.encounter.useTheirs') }}</VBtn>
        <VBtn size="small" variant="tonal" @click="resolveConflict(true)">{{ t('clinical.encounter.keepMine') }}</VBtn>
      </template>
    </VAlert>
    <VAlert v-if="view.encounter.status === 'draft' && practitioner" type="info" variant="tonal" class="mb-4" :text="t('clinical.encounter.triageDraft')">
      <template #append><VBtn color="primary" variant="flat" :loading="busy === 'takeover'" data-testid="encounter-take-over" @click="takeOver">{{ t('clinical.encounter.takeOver') }}</VBtn></template>
    </VAlert>
    <VAlert v-if="view.encounter.status === 'cancelled'" type="info" variant="tonal" class="mb-4" :text="t('clinical.encounter.cancelledBecause', { reason: view.encounter.cancelReason ?? '' })" />

    <ClinicalAllergyGate v-if="gate" :encounter-id="id" :patient-id="view.patient.id" :status="view.patient.allergyStatus" :allergies="view.allergies" @acknowledged="load()" @changed="load()" />

    <div :class="{ 'gate-locked': gate }" :inert="gate || undefined">
      <VRow>
        <VCol cols="12">
          <ClinicalVitalsPanel :encounter-id="id" :vitals="view.vitals" :editable="editable && auth.can('vitals.write')" @changed="load()" />
        </VCol>
        <VCol cols="12" lg="7">
          <VCard>
            <VCardTitle class="d-flex align-center text-subtitle-1">
              {{ t('clinical.encounter.note') }}
              <VSpacer />
              <span v-if="editable" class="text-caption text-medium-emphasis" data-testid="save-state">
                <template v-if="saveState === 'saving'">{{ t('clinical.encounter.saving') }}</template>
                <template v-else-if="saveState === 'saved' && savedAt">{{ t('clinical.encounter.savedAt', { time: fmt.time(savedAt) }) }}</template>
                <template v-else-if="saveState === 'error'">{{ t('clinical.encounter.saveFailed') }}</template>
              </span>
            </VCardTitle>
            <VCardText>
              <template v-if="open">
                <VTextField v-model="form.chiefComplaint" :label="fieldLabel('chiefComplaint')" :disabled="!canWriteField('chiefComplaint')" class="mb-2" data-testid="field-chiefComplaint" />
                <VTextField v-model="form.reasonForVisit" :label="fieldLabel('reasonForVisit')" :disabled="!canWriteField('reasonForVisit')" class="mb-2" />
                <VTextarea v-for="f in SECTIONS" :key="f" v-model="form[f]" :label="fieldLabel(f)" :disabled="!canWriteField(f)" rows="2" auto-grow class="mb-2" :data-testid="`field-${f}`" />
                <VRow dense>
                  <VCol cols="12" sm="4"><VTextField v-model="form.followUpWhen" :label="fieldLabel('followUpWhen')" :disabled="!canWriteField('followUpWhen')" /></VCol>
                  <VCol cols="12" sm="8"><VTextField v-model="form.followUpInstructions" :label="fieldLabel('followUpInstructions')" :disabled="!canWriteField('followUpInstructions')" /></VCol>
                </VRow>
                <p v-if="nurse" class="text-caption text-medium-emphasis">{{ t('clinical.encounter.nurseSections') }}</p>
              </template>
              <template v-else>
                <div v-for="f in FIELDS" :key="f">
                  <template v-if="serverValues(view)[f]">
                    <div class="text-caption text-medium-emphasis font-weight-medium text-uppercase">{{ fieldLabel(f) }}</div>
                    <p class="text-body-1 mb-3 pre-wrap">{{ serverValues(view)[f] }}</p>
                  </template>
                </div>
              </template>
            </VCardText>
          </VCard>
        </VCol>
        <VCol cols="12" lg="5">
          <ClinicalCodedListPanel kind="diagnosis" :encounter-id="id" :rows="view.diagnoses" :editable="practitionerEdits" class="mb-4" @changed="load()" />
          <ClinicalCodedListPanel kind="procedure" :encounter-id="id" :rows="view.procedures" :editable="practitionerEdits" @changed="load()" />
        </VCol>
        <VCol v-if="practitioner || auth.can('prescriptions.read')" cols="12">
          <ClinicalPrescriptionPanel :encounter-id="id" :prescriptions="view.prescriptions" :editable="practitionerEdits" :supplementable="supplementable" :allergies="view.allergies" :allergy-status="view.patient.allergyStatus" @changed="load()" />
        </VCol>

        <VCol v-if="auth.can('clinical.read')" cols="12">
          <ClinicalOrdersPanel :encounter-id="id" :orderable="orderable" />
        </VCol>

        <!-- Signed: history of versions and addenda -->
        <VCol v-if="!open && view.encounter.status !== 'cancelled'" cols="12">
          <VCard>
            <VCardTitle class="d-flex align-center flex-wrap ga-2 text-subtitle-1">
              {{ t('clinical.encounter.signedRecord') }}
              <VSpacer />
              <VBtn size="small" variant="text" prepend-icon="mdi-printer" :href="`/print/summary/${id}`" target="_blank" data-testid="encounter-summary">{{ t('clinical.encounter.summary') }}</VBtn>
              <VBtn v-if="auth.can('clinical.amend') || auth.can('clinical.write')" size="small" variant="tonal" prepend-icon="mdi-note-plus-outline" @click="addendumOpen = true">{{ t('clinical.encounter.addAddendum') }}</VBtn>
              <VBtn v-if="view.correction.allowed && auth.can('clinical.amend')" size="small" variant="tonal" color="clinical-amended" prepend-icon="mdi-file-document-edit-outline" @click="openCorrection">{{ t('clinical.encounter.correct') }}</VBtn>
              <VBtn v-if="['finalized', 'amended'].includes(view.encounter.status) && auth.can('clinical.finalize')" size="small" variant="text" :loading="busy === 'close'" @click="closeEncounter">{{ t('clinical.encounter.close') }}</VBtn>
            </VCardTitle>
            <VCardText>
              <p v-if="!view.correction.allowed" class="text-caption text-medium-emphasis mb-2">{{ view.correction.windowHours ? t('clinical.encounter.correctionClosed', { n: view.correction.windowHours }) : t('clinical.encounter.correctionNever') }}</p>
              <p v-else-if="view.correction.correctableUntil" class="text-caption text-medium-emphasis mb-2">{{ t('clinical.encounter.correctableUntil', { time: fmt.dateTime(view.correction.correctableUntil) }) }}</p>
              <VTimeline density="compact" side="end" align="start">
                <VTimelineItem v-for="v in view.versions" :key="v.version" size="small" :dot-color="v.kind === 'final' ? 'clinical-signed' : 'clinical-amended'">
                  <div class="text-body-2"><span class="font-weight-medium">v{{ v.version }}</span> · {{ t(`clinical.encounter.versionKind.${v.kind}`) }} · {{ fmt.dateTime(v.signedAt) }}</div>
                  <div v-if="v.reason" class="text-caption">{{ v.reason }}</div>
                </VTimelineItem>
                <VTimelineItem v-for="a in view.addenda" :key="a.id" size="small" dot-color="secondary">
                  <div class="text-body-2"><span class="font-weight-medium">{{ t('clinical.encounter.addendum') }}</span> · {{ fmt.dateTime(a.createdAt) }}</div>
                  <div class="text-body-2 pre-wrap">{{ a.text }}</div>
                </VTimelineItem>
              </VTimeline>
            </VCardText>
          </VCard>
        </VCol>
      </VRow>
    </div>

    <!-- Sign-off bar -->
    <VCard v-if="open && (practitioner || nurse)" class="signoff mt-4" elevation="4">
      <VCardText class="d-flex align-center flex-wrap ga-2">
        <template v-if="practitioner && view.encounter.status === 'in_progress'">
          <span v-if="missingLabels.length" class="text-body-2">{{ t('clinical.encounter.missingIntro') }}</span>
          <VChip v-for="m in missingLabels" :key="m" size="small" color="clinical-alert" variant="tonal" data-testid="missing-chip">{{ m }}</VChip>
          <span v-if="!missingLabels.length" class="text-body-2 text-success">{{ t('clinical.encounter.readyToSign') }}</span>
        </template>
        <span v-else-if="nurse" class="text-body-2 text-medium-emphasis">{{ t('clinical.encounter.nurseHandover', { name: view.encounter.practitionerName ?? '' }) }}</span>
        <VSpacer />
        <VBtn v-if="auth.can('clinical.write')" variant="text" color="error" @click="cancelOpen = true">{{ t('clinical.encounter.cancel') }}</VBtn>
        <VBtn v-if="practitioner && view.encounter.status === 'in_progress'" color="primary" variant="flat" prepend-icon="mdi-draw-pen" :disabled="missingLabels.length > 0 || gate" :loading="busy === 'sign'" data-testid="encounter-sign" @click="sign">{{ t('clinical.encounter.sign') }}</VBtn>
      </VCardText>
    </VCard>

    <ClinicalReasonDialog v-model="cancelOpen" :title="t('clinical.encounter.cancelTitle')" :body="t('clinical.encounter.cancelBody')" :label="t('clinical.reason')" :confirm="t('clinical.encounter.cancel')" color="error" :busy="busy === 'cancel'" :error="cancelError" @confirm="cancelEncounter" />

    <VDialog v-model="addendumOpen" max-width="560">
      <VCard>
        <VCardTitle>{{ t('clinical.encounter.addAddendum') }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 mb-3">{{ t('clinical.encounter.addendumBody') }}</p>
          <VTextarea v-model="addendumText" :label="t('clinical.encounter.addendum')" rows="3" auto-grow counter="4000" maxlength="4000" autofocus />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="addendumOpen = false">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="primary" variant="flat" :disabled="!addendumText.trim()" :loading="busy === 'addendum'" @click="addAddendum">{{ t('actions.save') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>

    <VDialog v-model="correcting" max-width="760" scrollable>
      <VCard>
        <VCardTitle>{{ t('clinical.encounter.correctTitle') }}</VCardTitle>
        <VCardText>
          <VAlert type="info" variant="tonal" density="compact" class="mb-4" :text="t('clinical.encounter.correctBody')" />
          <VTextField v-model="correction.reason" :label="t('clinical.encounter.correctReason')" class="mb-3" autofocus />
          <VTextField v-model="correction.values.chiefComplaint" :label="fieldLabel('chiefComplaint')" class="mb-2" />
          <VTextField v-model="correction.values.reasonForVisit" :label="fieldLabel('reasonForVisit')" class="mb-2" />
          <VTextarea v-for="f in SECTIONS" :key="f" v-model="correction.values[f]" :label="fieldLabel(f)" rows="2" auto-grow class="mb-2" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="correcting = false">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="clinical-amended" variant="flat" :disabled="correction.reason.trim().length < 3" :loading="busy === 'correct'" @click="submitCorrection">{{ t('clinical.encounter.signCorrection') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>
  </template>
  <VSkeletonLoader v-else type="card, article, article" />
</template>

<style scoped>
.gate-locked {
  opacity: 0.35;
  pointer-events: none;
  user-select: none;
}
.signoff {
  position: sticky;
  bottom: 12px;
  z-index: 5;
}
.pre-wrap {
  white-space: pre-wrap;
}
</style>
