<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import type { HistoryRow } from '~/composables/useConfig';

/**
 * Record-keeping parameters with consequences and loosening warnings (FR-LOC-005, hpg).
 * Used by /settings/regulatory and, `embedded`, by setup wizard step 4 (applies now).
 */
const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false });
const emit = defineEmits<{ saved: [count: number] }>();
const { t } = useI18n();
const auth = useAuth();
const canManage = computed(() => auth.can('config.manage'));
const siteId = ref<string | null>(null); // regulatory keys are organization-wide
const cfg = useConfig(siteId);

interface IdentifierType { key: string; label: string; pattern: string | null; required: boolean; unique: boolean; active: boolean }
const ENC_FIELDS = ['identity', 'chief_complaint', 'findings', 'diagnosis', 'plan', 'practitioner_signoff'];
const PAT_FIELDS = ['given_name', 'family_name', 'date_of_birth', 'sex', 'phone', 'address', 'identifier'];

const draft = reactive({
  correctionWindowHours: 0,
  retentionUnlimited: true,
  retentionYears: 10,
  licenseEnforcement: 'off' as 'off' | 'warn' | 'block',
  encounterFields: [...ENC_FIELDS],
  patientFields: [] as string[],
  patientIds: [] as IdentifierType[],
  practitionerIds: [] as IdentifierType[],
});
const current = computed(() => ({
  cw: cfg.byKey.value['regulatory.correction_window_hours']?.value as number | undefined,
  ret: cfg.byKey.value['regulatory.retention_years']?.value as number | null | undefined,
  lic: cfg.byKey.value['regulatory.practitioner_license_enforcement']?.value as string | undefined,
  enc: cfg.byKey.value['regulatory.required_encounter_fields']?.value as string[] | undefined,
  pat: cfg.byKey.value['regulatory.required_patient_fields']?.value as string[] | undefined,
  pids: cfg.byKey.value['identifiers.patient_types']?.value as IdentifierType[] | undefined,
  prids: cfg.byKey.value['identifiers.practitioner_types']?.value as IdentifierType[] | undefined,
}));
watch(current, (c) => {
  if (c.cw === undefined) return;
  draft.correctionWindowHours = c.cw;
  draft.retentionUnlimited = c.ret === null;
  draft.retentionYears = c.ret ?? 10;
  draft.licenseEnforcement = (c.lic as typeof draft.licenseEnforcement) ?? 'off';
  draft.encounterFields = [...(c.enc ?? [])];
  draft.patientFields = [...(c.pat ?? [])];
  draft.patientIds = JSON.parse(JSON.stringify(c.pids ?? []));
  draft.practitionerIds = JSON.parse(JSON.stringify(c.prids ?? []));
}, { immediate: true });

// Loosening detection mirrors the catalog's loosensWhen (ticket hpg AC-5).
const rank = { off: 0, warn: 1, block: 2 };
const loosens = computed(() => ({
  cw: draft.correctionWindowHours > (current.value.cw ?? 0),
  ret: current.value.ret === null ? !draft.retentionUnlimited : !draft.retentionUnlimited && draft.retentionYears < (current.value.ret ?? Infinity),
  lic: rank[draft.licenseEnforcement] < rank[(current.value.lic as keyof typeof rank) ?? 'off'],
  enc: (current.value.enc ?? []).some((f) => !draft.encounterFields.includes(f)),
  pat: (current.value.pat ?? []).some((f) => !draft.patientFields.includes(f)),
}));

const effectiveFrom = ref<Date | null>(null);
const note = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const savedCount = ref<number | null>(null);

function pending(): { key: string; value: unknown }[] {
  const out: { key: string; value: unknown }[] = [];
  const c = current.value;
  if (draft.correctionWindowHours !== c.cw) out.push({ key: 'regulatory.correction_window_hours', value: Number(draft.correctionWindowHours) });
  const ret = draft.retentionUnlimited ? null : Number(draft.retentionYears);
  if (ret !== c.ret) out.push({ key: 'regulatory.retention_years', value: ret });
  if (draft.licenseEnforcement !== c.lic) out.push({ key: 'regulatory.practitioner_license_enforcement', value: draft.licenseEnforcement });
  if (JSON.stringify([...draft.encounterFields].sort()) !== JSON.stringify([...(c.enc ?? [])].sort())) out.push({ key: 'regulatory.required_encounter_fields', value: ENC_FIELDS.filter((f) => draft.encounterFields.includes(f)) });
  if (JSON.stringify([...draft.patientFields].sort()) !== JSON.stringify([...(c.pat ?? [])].sort())) out.push({ key: 'regulatory.required_patient_fields', value: PAT_FIELDS.filter((f) => draft.patientFields.includes(f)) });
  if (JSON.stringify(draft.patientIds) !== JSON.stringify(c.pids ?? [])) out.push({ key: 'identifiers.patient_types', value: draft.patientIds });
  if (JSON.stringify(draft.practitionerIds) !== JSON.stringify(c.prids ?? [])) out.push({ key: 'identifiers.practitioner_types', value: draft.practitionerIds });
  return out;
}
const anyLoosening = computed(() => Object.values(loosens.value).some(Boolean));
const confirmOpen = ref(false);
let confirmResolve: ((ok: boolean) => void) | null = null;

/** Resolves true once saved (or nothing to save); false on error or when the admin backs out of a loosening. */
async function save(): Promise<boolean> {
  if (anyLoosening.value) {
    confirmOpen.value = true;
    const ok = await new Promise<boolean>((resolve) => (confirmResolve = resolve));
    if (!ok) return false;
  }
  return apply();
}
function answerConfirm(ok: boolean) {
  confirmOpen.value = false;
  confirmResolve?.(ok);
  confirmResolve = null;
}

async function apply(): Promise<boolean> {
  busy.value = true;
  error.value = null;
  savedCount.value = null;
  try {
    const items = pending();
    for (const it of items) await cfg.set(it.key, it.value, { effectiveFrom: effectiveFrom.value, note: note.value });
    savedCount.value = items.length;
    emit('saved', items.length);
    return true;
  } catch (e) {
    error.value = cfg.describeError(e as ApiError, t);
    return false;
  } finally {
    busy.value = false;
  }
}

const pendingCount = computed(() => pending().length);
defineExpose({ save, pendingCount, busy });

function addIdentifier(list: IdentifierType[]) {
  list.push({ key: `id_${list.length + 1}`, label: '', pattern: null, required: false, unique: true, active: true });
}

const historyOpen = ref(false);
const historyKey = ref('');
const historyRows = ref<HistoryRow[] | null>(null);
const historyLoading = ref(false);
async function openHistory(key: string) {
  historyKey.value = key;
  historyOpen.value = true;
  historyLoading.value = true;
  historyRows.value = await cfg.history(key);
  historyLoading.value = false;
}
</script>

<template>
  <div>
  <template v-if="!props.embedded">
    <h1 class="text-h5 mb-1">{{ t('nav.regulatory') }}</h1>
    <p class="text-body-2 text-medium-emphasis mb-4">{{ t('config.reg.intro') }}</p>
  </template>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
  <VAlert v-if="savedCount !== null" type="success" variant="tonal" class="mb-4" :text="savedCount ? t('config.saved', { n: savedCount }, savedCount) : t('config.nothingChanged')" />

  <VRow>
    <VCol cols="12" :md="props.embedded ? 12 : 8">
      <ConfigParamCard :entry="cfg.byKey.value['regulatory.correction_window_hours']" :title="t('config.reg.cw.title')" :consequence="t('config.reg.cw.why')" :loosening="loosens.cw" :loosen-warning="t('config.reg.cw.warn')" :can-manage="canManage" @history="openHistory('regulatory.correction_window_hours')" @cancel-scheduled="cfg.cancelScheduled">
        <VSlider v-model="draft.correctionWindowHours" :min="0" :max="168" :step="1" thumb-label :disabled="!canManage" :label="t('config.reg.cw.label')">
          <template #append><VTextField v-model.number="draft.correctionWindowHours" type="number" density="compact" style="width: 90px" hide-details :disabled="!canManage" /></template>
        </VSlider>
        <p class="text-caption text-medium-emphasis">{{ draft.correctionWindowHours === 0 ? t('config.reg.cw.zero') : t('config.reg.cw.nonzero', { h: draft.correctionWindowHours }) }}</p>
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['regulatory.retention_years']" :title="t('config.reg.ret.title')" :consequence="t('config.reg.ret.why')" :loosening="loosens.ret" :loosen-warning="t('config.reg.ret.warn')" :can-manage="canManage" @history="openHistory('regulatory.retention_years')" @cancel-scheduled="cfg.cancelScheduled">
        <VSwitch v-model="draft.retentionUnlimited" :label="t('config.reg.ret.unlimited')" color="primary" hide-details :disabled="!canManage" />
        <VTextField v-if="!draft.retentionUnlimited" v-model.number="draft.retentionYears" type="number" :min="1" :max="100" :label="t('config.reg.ret.years')" density="compact" class="mt-2" style="max-width: 200px" :disabled="!canManage" />
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['regulatory.practitioner_license_enforcement']" :title="t('config.reg.lic.title')" :consequence="t('config.reg.lic.why')" :loosening="loosens.lic" :loosen-warning="t('config.reg.lic.warn')" :can-manage="canManage" @history="openHistory('regulatory.practitioner_license_enforcement')" @cancel-scheduled="cfg.cancelScheduled">
        <VRadioGroup v-model="draft.licenseEnforcement" hide-details :disabled="!canManage">
          <VRadio value="off" :label="t('config.reg.lic.off')" />
          <VRadio value="warn" :label="t('config.reg.lic.warnMode')" />
          <VRadio value="block" :label="t('config.reg.lic.block')" />
        </VRadioGroup>
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['regulatory.required_encounter_fields']" :title="t('config.reg.enc.title')" :consequence="t('config.reg.enc.why')" :loosening="loosens.enc" :loosen-warning="t('config.reg.enc.warn')" :can-manage="canManage" @history="openHistory('regulatory.required_encounter_fields')" @cancel-scheduled="cfg.cancelScheduled">
        <div class="d-flex flex-wrap">
          <VCheckbox v-for="f in ENC_FIELDS" :key="f" v-model="draft.encounterFields" :value="f" :label="t(`config.reg.enc.fields.${f}`)" density="compact" hide-details class="mr-4" :disabled="!canManage || f === 'practitioner_signoff'" />
        </div>
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['regulatory.required_patient_fields']" :title="t('config.reg.pat.title')" :consequence="t('config.reg.pat.why')" :loosening="loosens.pat" :loosen-warning="t('config.reg.pat.warn')" :can-manage="canManage" @history="openHistory('regulatory.required_patient_fields')" @cancel-scheduled="cfg.cancelScheduled">
        <div class="d-flex flex-wrap">
          <VCheckbox v-for="f in PAT_FIELDS" :key="f" v-model="draft.patientFields" :value="f" :label="t(`config.reg.pat.fields.${f}`)" density="compact" hide-details class="mr-4" :disabled="!canManage" />
        </div>
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['identifiers.patient_types']" :title="t('config.ids.patient.title')" :consequence="t('config.ids.why')" :can-manage="canManage" @history="openHistory('identifiers.patient_types')" @cancel-scheduled="cfg.cancelScheduled">
        <ConfigIdentifierTypesEditor v-model="draft.patientIds" :disabled="!canManage" />
        <VBtn v-if="canManage" variant="text" size="small" prepend-icon="mdi-plus" class="mt-2" @click="addIdentifier(draft.patientIds)">{{ t('config.ids.add') }}</VBtn>
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['identifiers.practitioner_types']" :title="t('config.ids.practitioner.title')" :consequence="t('config.ids.why')" :can-manage="canManage" @history="openHistory('identifiers.practitioner_types')" @cancel-scheduled="cfg.cancelScheduled">
        <ConfigIdentifierTypesEditor v-model="draft.practitionerIds" :disabled="!canManage" />
        <VBtn v-if="canManage" variant="text" size="small" prepend-icon="mdi-plus" class="mt-2" @click="addIdentifier(draft.practitionerIds)">{{ t('config.ids.add') }}</VBtn>
      </ConfigParamCard>
    </VCol>

    <VCol v-if="!props.embedded" cols="12" md="4">
      <VCard v-if="canManage" variant="tonal" class="position-sticky" style="top: calc(var(--ucms-bar-h) + 16px)">
        <VCardTitle>{{ t('config.applyTitle') }}</VCardTitle>
        <VCardText>
          <ConfigEffectiveFromField v-model="effectiveFrom" />
          <VTextField v-model="note" :label="t('config.note')" :hint="t('config.noteHint')" persistent-hint density="compact" class="mt-3" />
          <VAlert v-if="anyLoosening" type="warning" variant="tonal" density="compact" class="mt-3" :text="t('config.reg.loosenSummary')" />
          <p class="text-caption text-medium-emphasis mt-3">{{ t('config.pendingCount', { n: pending().length }) }}</p>
        </VCardText>
        <VCardActions><VSpacer /><VBtn color="primary" :loading="busy" :disabled="pending().length === 0" @click="save">{{ effectiveFrom ? t('config.scheduleBtn') : t('actions.save') }}</VBtn></VCardActions>
      </VCard>
    </VCol>
  </VRow>

  <VDialog :model-value="confirmOpen" max-width="520" persistent>
    <VCard :title="t('config.reg.confirmTitle')">
      <VCardText>{{ t('config.reg.confirmBody') }}</VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="answerConfirm(false)">{{ t('actions.cancel') }}</VBtn><VBtn color="warning" @click="answerConfirm(true)">{{ t('config.reg.confirmBtn') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>

  <ConfigHistoryDialog v-model="historyOpen" :config-key="historyKey" :rows="historyRows" :loading="historyLoading" />
  </div>
</template>
