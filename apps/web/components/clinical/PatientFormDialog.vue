<script setup lang="ts">
import type { DuplicateCandidate, IdentifierTypeRule, PatientDetail, Sex } from '~/composables/useClinical';

/**
 * Register a patient (FR-PAT-001, 011, 012; BR-004) or edit demographics.
 *  · Required fields and identifier types come from the clinic's configuration.
 *  · "Unidentified / urgent" registers with no required fields; the record stays flagged.
 *  · A likely duplicate is shown before a second record is created — the user opens the
 *    existing one or confirms this is someone else.
 */
const props = defineProps<{ patient?: PatientDetail | null }>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ saved: [patient: { id: string }] }>();
const { t } = useI18n();
const { fmt } = useLocalization();
const describe = useClinicalErrors();

const rules = ref<{ identifierTypes: IdentifierTypeRule[]; requiredFields: string[] } | null>(null);
const form = reactive({
  givenName: '',
  familyName: '',
  sex: 'unknown' as Sex,
  dateOfBirth: '',
  birthDateEstimated: false,
  phone: '',
  email: '',
  line1: '',
  city: '',
  identityIncomplete: false,
  identifiers: {} as Record<string, string>,
});
const busy = ref(false);
const error = ref<string | null>(null);
const fieldErrors = ref<string[]>([]);
const candidates = ref<DuplicateCandidate[] | null>(null);
const editing = computed(() => Boolean(props.patient));

watch(open, async (v) => {
  if (!v) return;
  error.value = null;
  fieldErrors.value = [];
  candidates.value = null;
  const p = props.patient;
  Object.assign(form, {
    givenName: p?.givenName ?? '',
    familyName: p?.familyName ?? '',
    sex: p?.sex ?? 'unknown',
    dateOfBirth: p?.dateOfBirth ?? '',
    birthDateEstimated: p?.birthDateEstimated ?? false,
    phone: p?.phone ?? '',
    email: p?.email ?? '',
    line1: p?.address?.line1 ?? '',
    city: p?.address?.city ?? '',
    identityIncomplete: p?.identityIncomplete ?? false,
    identifiers: Object.fromEntries((p?.identifiers ?? []).map((i) => [i.type, i.value])),
  });
  if (!rules.value) {
    try {
      rules.value = await apiCall('/v1/patients/rules');
    } catch (e) {
      error.value = describe(e);
    }
  }
}, { immediate: true });

const required = (f: string) => !form.identityIncomplete && (rules.value?.requiredFields ?? []).includes(f);
const SEXES: Sex[] = ['female', 'male', 'other', 'unknown'];

function payload() {
  const identifiers = Object.entries(form.identifiers).filter(([, v]) => v && v.trim()).map(([type, value]) => ({ type, value: value.trim() }));
  return {
    givenName: form.givenName || null,
    familyName: form.familyName || null,
    sex: form.sex,
    dateOfBirth: form.dateOfBirth || null,
    birthDateEstimated: form.birthDateEstimated,
    phone: form.phone || null,
    email: form.email || null,
    address: { ...(props.patient?.address ?? {}), line1: form.line1 || null, city: form.city || null },
    identityIncomplete: form.identityIncomplete,
    identifiers,
  };
}

function problemsOf(e: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const m of (e.missing as string[] | undefined) ?? []) out.push(t('clinical.patient.fieldRequired', { field: t(`clinical.patient.fields.${m}`) }));
  for (const p of (e.problems as { field: string; code: string }[] | undefined) ?? []) {
    const type = p.field.replace(/^identifiers\./, '');
    const label = rules.value?.identifierTypes.find((x) => x.key === type)?.label ?? type;
    out.push(t(`clinical.patient.identifierProblem.${p.code}`, { label }));
  }
  return out;
}

async function save(duplicatesReviewed = false) {
  busy.value = true;
  error.value = null;
  fieldErrors.value = [];
  try {
    const body = payload();
    if (props.patient) {
      const { identifiers, ...demo } = body;
      let rv = props.patient.rowVersion;
      const r = await apiCall<{ rowVersion: number }>(`/v1/patients/${props.patient.id}`, { method: 'PATCH', body: { ...demo, rowVersion: rv } });
      rv = r.rowVersion;
      const before = JSON.stringify([...props.patient.identifiers].sort((a, b) => a.type.localeCompare(b.type)));
      const after = JSON.stringify([...identifiers].sort((a, b) => a.type.localeCompare(b.type)));
      if (before !== after) await apiCall(`/v1/patients/${props.patient.id}/identifiers`, { method: 'PUT', body: { identifiers, rowVersion: rv } });
      emit('saved', { id: props.patient.id });
    } else {
      const r = await apiCall<{ id: string }>('/v1/patients', { method: 'POST', body: { ...body, duplicatesReviewed } });
      emit('saved', r);
    }
    open.value = false;
  } catch (e) {
    const err = e as Record<string, unknown>;
    if (err.code === 'POSSIBLE_DUPLICATE') candidates.value = err.candidates as DuplicateCandidate[];
    else if (err.code === 'PATIENT_INVALID') fieldErrors.value = problemsOf(err);
    else error.value = describe(e);
  } finally {
    busy.value = false;
  }
}

const reasonLabel = (r: string) => t(`clinical.patient.duplicateReason.${r.startsWith('identifier:') ? 'identifier' : r}`);

function openExisting(id: string) {
  open.value = false;
  void navigateTo(`/patients/${id}`);
}
</script>

<template>
  <VDialog v-model="open" max-width="720" scrollable>
    <VCard>
      <VCardTitle>{{ editing ? t('clinical.patient.editTitle') : t('clinical.patient.registerTitle') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VAlert v-if="fieldErrors.length" type="error" variant="tonal" class="mb-4">
          <div v-for="f in fieldErrors" :key="f">{{ f }}</div>
        </VAlert>

        <template v-if="candidates">
          <VAlert type="warning" variant="tonal" class="mb-3" :title="t('clinical.patient.duplicateTitle')" :text="t('clinical.patient.duplicateBody')" />
          <VList lines="two" density="comfortable" border rounded class="mb-3">
            <VListItem v-for="c in candidates" :key="c.id" :title="c.displayName" :subtitle="[c.mrn, t(`clinical.sex.${c.sex}`), c.dateOfBirth ? fmt.date(`${c.dateOfBirth}T12:00:00Z`) : null, c.phone, c.reasons.map(reasonLabel).join(', ')].filter(Boolean).join(' · ')">
              <template #append><VBtn size="small" variant="tonal" color="primary" @click="openExisting(c.id)">{{ t('clinical.patient.openExisting') }}</VBtn></template>
            </VListItem>
          </VList>
        </template>

        <VCheckbox v-if="!editing || patient?.identityIncomplete" v-model="form.identityIncomplete" :label="t('clinical.patient.unidentified')" :hint="t('clinical.patient.unidentifiedHint')" persistent-hint density="compact" class="mb-3" />
        <VRow dense>
          <VCol cols="12" sm="6"><VTextField v-model="form.givenName" :label="t('clinical.patient.fields.given_name') + (required('given_name') ? ' *' : '')" autofocus /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.familyName" :label="t('clinical.patient.fields.family_name') + (required('family_name') ? ' *' : '')" /></VCol>
          <VCol cols="12" sm="4">
            <VSelect v-model="form.sex" :items="SEXES.map((s) => ({ value: s, title: t(`clinical.sex.${s}`) }))" :label="t('clinical.patient.fields.sex') + (required('sex') ? ' *' : '')" variant="outlined" density="comfortable" />
          </VCol>
          <VCol cols="12" sm="4"><VTextField v-model="form.dateOfBirth" type="date" :label="t('clinical.patient.fields.date_of_birth') + (required('date_of_birth') ? ' *' : '')" /></VCol>
          <VCol cols="12" sm="4"><VCheckbox v-model="form.birthDateEstimated" :label="t('clinical.patient.estimated')" density="compact" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.phone" type="tel" :label="t('clinical.patient.fields.phone') + (required('phone') ? ' *' : '')" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.email" type="email" :label="t('clinical.patient.fields.email')" /></VCol>
          <VCol cols="12" sm="8"><VTextField v-model="form.line1" :label="t('clinical.patient.fields.address') + (required('address') ? ' *' : '')" /></VCol>
          <VCol cols="12" sm="4"><VTextField v-model="form.city" :label="t('clinical.patient.fields.city')" /></VCol>
        </VRow>
        <template v-if="rules?.identifierTypes.length">
          <div class="text-subtitle-2 mt-2 mb-2">{{ t('clinical.patient.identifiers') }}</div>
          <VRow dense>
            <VCol v-for="it in rules.identifierTypes" :key="it.key" cols="12" sm="6">
              <VTextField v-model="form.identifiers[it.key]" :label="it.label + (it.required && !form.identityIncomplete ? ' *' : '')" />
            </VCol>
          </VRow>
        </template>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="open = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn v-if="candidates" color="warning" variant="flat" :loading="busy" @click="save(true)">{{ t('clinical.patient.registerAnyway') }}</VBtn>
        <VBtn v-else color="primary" variant="flat" :loading="busy" data-testid="patient-save" @click="save(false)">{{ editing ? t('actions.save') : t('clinical.patient.register') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
