<script setup lang="ts">
import { defaultEntryUnit, UNIT_LABEL, VITAL_UNITS, type Vital, type VitalKind } from '~/composables/useClinical';

/**
 * Vital signs (FR-CLN-002): entered in the clinic's units, stored canonically, shown back in
 * the clinic's units. The API refuses implausible values (°F typed as °C, one half of a
 * blood pressure) and says which reading is wrong.
 */
const props = defineProps<{ encounterId: string; vitals: Vital[]; editable: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const { fmt, bundle } = useLocalization();
const describe = useClinicalErrors();

const ENTRY: VitalKind[] = ['bp_systolic', 'bp_diastolic', 'heart_rate', 'respiratory_rate', 'temperature', 'spo2', 'weight', 'height', 'pain_score', 'blood_glucose'];
const values = reactive<Record<VitalKind, string>>(Object.fromEntries(ENTRY.map((k) => [k, ''])) as Record<VitalKind, string>);
const units = reactive<Record<VitalKind, string>>({} as Record<VitalKind, string>);
watch(bundle, (b) => { for (const k of ENTRY) units[k] = defaultEntryUnit(k, b); }, { immediate: true });
const busy = ref(false);
const error = ref<string | null>(null);
const problems = ref<Record<string, string>>({});

async function save() {
  error.value = null;
  problems.value = {};
  const readings = ENTRY.filter((k) => values[k].trim() !== '').map((k) => ({ kind: k, value: Number(values[k].replace(',', '.')), unit: units[k] }));
  if (!readings.length) return;
  if (readings.some((r) => !Number.isFinite(r.value))) {
    error.value = t('clinical.vitals.notANumber');
    return;
  }
  busy.value = true;
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/vitals`, { method: 'POST', body: { readings } });
    for (const k of ENTRY) values[k] = '';
    emit('changed');
  } catch (e) {
    const err = e as Record<string, unknown>;
    if (err.code === 'VITALS_INVALID' && Array.isArray(err.problems)) {
      for (const p of err.problems as { kind: string; code: string }[]) problems.value[p.kind] = t(`clinical.vitals.problem.${p.code}`);
      error.value = t('clinical.errors.VITALS_INVALID');
    } else error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
const fieldError = (k: VitalKind) => problems.value[k] ?? (k.startsWith('bp_') ? problems.value.blood_pressure : undefined);

/** Readings grouped by panel, newest first. */
const panels = computed(() => {
  const map = new Map<string, { panelId: string; measuredAt: string; byKind: Partial<Record<VitalKind, Vital>> }>();
  for (const v of props.vitals) {
    const p = map.get(v.panelId) ?? { panelId: v.panelId, measuredAt: v.measuredAt, byKind: {} };
    p.byKind[v.kind] = v;
    map.set(v.panelId, p);
  }
  return [...map.values()].sort((a, b) => b.measuredAt.localeCompare(a.measuredAt));
});
function show(v: Vital | undefined): string {
  if (!v) return '';
  if (v.kind === 'temperature') return fmt.value.temperature(v.value);
  if (v.kind === 'weight') return fmt.value.weight(v.value);
  if (v.kind === 'height') return fmt.value.height(v.value);
  return `${fmt.value.number(v.value)} ${UNIT_LABEL[v.unit] ?? v.unit}`;
}
function bp(p: { byKind: Partial<Record<VitalKind, Vital>> }) {
  const s = p.byKind.bp_systolic;
  const d = p.byKind.bp_diastolic;
  return s && d ? `${fmt.value.number(s.value)}/${fmt.value.number(d.value)} mmHg` : '';
}
async function voidPanel(panelId: string) {
  error.value = null;
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/vitals/${panelId}/entered-in-error`, { method: 'POST' });
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  }
}
const unitItems = (k: VitalKind) => VITAL_UNITS[k].entry.map((u) => ({ value: u, title: UNIT_LABEL[u] ?? u }));
const SHOWN: VitalKind[] = ['heart_rate', 'respiratory_rate', 'temperature', 'spo2', 'weight', 'height', 'pain_score', 'blood_glucose'];
</script>

<template>
  <VCard>
    <VCardTitle class="text-subtitle-1">{{ t('clinical.vitals.title') }}</VCardTitle>
    <VCardText>
      <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-3" :text="error" />
      <VTable v-if="panels.length" density="compact" class="mb-3 vitals-table">
        <thead>
          <tr>
            <th>{{ t('clinical.vitals.time') }}</th>
            <th>{{ t('clinical.vitals.kinds.blood_pressure') }}</th>
            <th v-for="k in SHOWN" :key="k">{{ t(`clinical.vitals.short.${k}`) }}</th>
            <th v-if="editable" />
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in panels" :key="p.panelId">
            <td class="text-no-wrap">{{ fmt.time(p.measuredAt) }}</td>
            <td class="text-no-wrap">{{ bp(p) }}</td>
            <td v-for="k in SHOWN" :key="k" class="text-no-wrap">{{ show(p.byKind[k]) }}</td>
            <td v-if="editable"><VBtn icon="mdi-close-circle-outline" size="x-small" variant="text" :title="t('clinical.vitals.enteredInError')" @click="voidPanel(p.panelId)" /></td>
          </tr>
        </tbody>
      </VTable>
      <p v-else class="text-body-2 text-medium-emphasis mb-3">{{ t('clinical.vitals.none') }}</p>

      <template v-if="editable">
        <VRow dense>
          <VCol v-for="k in ENTRY" :key="k" cols="6" sm="4" md="3" lg="2">
            <VTextField
              v-model="values[k]"
              inputmode="decimal"
              density="compact"
              :label="t(`clinical.vitals.kinds.${k}`)"
              :error-messages="fieldError(k)"
              :data-testid="`vital-${k}`"
              hide-details="auto"
            >
              <template #append-inner>
                <VSelect v-if="VITAL_UNITS[k].entry.length > 1" v-model="units[k]" :items="unitItems(k)" density="compact" variant="plain" hide-details class="unit-select" />
                <span v-else class="text-caption text-medium-emphasis">{{ UNIT_LABEL[VITAL_UNITS[k].canonical] }}</span>
              </template>
            </VTextField>
          </VCol>
        </VRow>
        <div class="d-flex mt-2">
          <VSpacer />
          <VBtn color="primary" variant="tonal" :loading="busy" prepend-icon="mdi-content-save-outline" data-testid="vitals-save" @click="save">{{ t('clinical.vitals.record') }}</VBtn>
        </div>
      </template>
    </VCardText>
  </VCard>
</template>

<style scoped>
.unit-select {
  min-width: 64px;
  max-width: 76px;
}
.vitals-table {
  overflow-x: auto;
}
</style>
