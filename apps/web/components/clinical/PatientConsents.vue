<script setup lang="ts">
import { CONSENT_CHANNELS, CONSENT_METHODS, CONSENT_STATUS_COLOR, type ConsentDecision, type ConsentFormFull, type ConsentKind, type ConsentState } from '~/composables/useConsents';

/**
 * A patient's consents (FR-PAT-008): where they stand on each kind — treatment, use of their
 * data, being contacted — on which version of the clinic's form, how and by whom it was signed.
 * Registration records a decision on the current form, or a withdrawal; the form can be printed
 * for a signature on paper. Missing required consents are flagged; care is never blocked.
 */
const props = defineProps<{ patientId: string }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
const canRecord = computed(() => auth.can('patients.write'));
const { data, refresh, error: loadError } = useApi<{ states: ConsentState[]; history: ConsentDecision[] }>(() => `/v1/patients/${props.patientId}/consents`);
const showHistory = ref(false);

const dialog = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const current = ref<ConsentState | null>(null);
const formText = ref<ConsentFormFull | null>(null);
const form = reactive({ decision: 'granted' as 'granted' | 'refused' | 'withdrawn', method: 'signed_paper' as (typeof CONSENT_METHODS)[number], signedBy: 'patient' as 'patient' | 'representative', representativeName: '', representativeRelationship: '', channels: [] as string[], note: '' });

async function open(s: ConsentState, decision: 'granted' | 'withdrawn') {
  current.value = s;
  Object.assign(form, { decision, method: decision === 'withdrawn' ? 'verbal' : 'signed_paper', signedBy: 'patient', representativeName: '', representativeRelationship: '', channels: [], note: '' }); // no channel ticked for the patient: they say which
  error.value = null;
  formText.value = null;
  dialog.value = true;
  if (decision !== 'withdrawn' && s.currentForm) {
    try {
      formText.value = await apiCall<ConsentFormFull>(`/v1/consent-forms/${s.currentForm.id}`);
    } catch (e) {
      error.value = describe(e);
    }
  }
}
const valid = computed(() => {
  if (form.signedBy === 'representative' && (!form.representativeName.trim() || !form.representativeRelationship.trim())) return false;
  if (current.value?.kind === 'communication' && form.decision === 'granted' && !form.channels.length) return false;
  return form.decision === 'withdrawn' || !!formText.value;
});
async function save() {
  if (!current.value) return;
  busy.value = true;
  error.value = null;
  try {
    await apiCall(`/v1/patients/${props.patientId}/consents`, {
      method: 'POST',
      body: {
        kind: current.value.kind,
        decision: form.decision,
        ...(form.decision !== 'withdrawn' ? { formId: formText.value!.id } : {}),
        method: form.method,
        signedBy: form.signedBy,
        representativeName: form.signedBy === 'representative' ? form.representativeName : null,
        representativeRelationship: form.signedBy === 'representative' ? form.representativeRelationship : null,
        channels: form.decision === 'granted' && current.value.kind === 'communication' ? form.channels : [],
        note: form.note,
      },
    });
    dialog.value = false;
    await refresh();
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
const statusLabel = (s: ConsentState) => (s.outdated ? t('consent.outdated') : t(`consent.statuses.${s.status}`));
const describeDecision = (d: ConsentDecision) => [
  t('consent.formVersion', { version: d.formVersion }),
  t(`consent.methods.${d.method}`),
  d.signedBy === 'representative' ? t('consent.byRepresentative', { name: d.representativeName ?? '', relationship: d.representativeRelationship ?? '' }) : null,
  d.channels.length ? d.channels.map((c) => t(`consent.channels.${c}`)).join(', ') : null,
].filter(Boolean).join(' · ');
</script>

<template>
  <VCard id="consents" data-testid="patient-consents">
    <VCardTitle class="d-flex align-center text-subtitle-1">
      {{ t('consent.title') }}
      <VSpacer />
      <VBtn v-if="data?.history.length" size="small" variant="text" :prepend-icon="showHistory ? 'mdi-chevron-up' : 'mdi-history'" @click="showHistory = !showHistory">{{ t('consent.history') }}</VBtn>
    </VCardTitle>
    <VCardText>
      <VAlert v-if="loadError" type="error" variant="tonal" density="compact" :text="describe(loadError)" />
      <VList v-else-if="data" density="compact" lines="two">
        <VListItem v-for="s in data.states" :key="s.kind" :data-testid="`consent-${s.kind}`">
          <VListItemTitle class="d-flex align-center flex-wrap ga-1">
            {{ t(`consent.kinds.${s.kind}`) }}
            <VChip size="x-small" variant="tonal" :color="s.outdated ? 'warning' : CONSENT_STATUS_COLOR[s.status]">{{ statusLabel(s) }}</VChip>
            <VChip v-if="s.attention" size="x-small" color="clinical-alert" variant="flat" prepend-icon="mdi-alert-outline">{{ t('consent.required') }}</VChip>
          </VListItemTitle>
          <VListItemSubtitle v-if="s.last">{{ fmt.dateTime(s.last.recordedAt) }} · {{ describeDecision(s.last) }}<template v-if="s.last.recordedByName"> · {{ s.last.recordedByName }}</template></VListItemSubtitle>
          <VListItemSubtitle v-else-if="!s.currentForm">{{ t('consent.noForm') }}</VListItemSubtitle>
          <VListItemSubtitle v-else>{{ t('consent.notAsked') }}</VListItemSubtitle>
          <template v-if="canRecord" #append>
            <div class="d-flex ga-1">
              <VBtn v-if="s.currentForm" size="small" variant="text" icon="mdi-printer-outline" :title="t('consent.print')" :to="`/print/consent/${patientId}?kind=${s.kind}`" :data-testid="`consent-print-${s.kind}`" />
              <VBtn v-if="s.status === 'granted'" size="small" variant="text" :data-testid="`consent-withdraw-${s.kind}`" @click="open(s, 'withdrawn')">{{ t('consent.withdraw') }}</VBtn>
              <VBtn v-if="s.currentForm" size="small" variant="tonal" color="primary" :data-testid="`consent-record-${s.kind}`" @click="open(s, 'granted')">{{ t('consent.record') }}</VBtn>
            </div>
          </template>
        </VListItem>
      </VList>
      <VTable v-if="showHistory && data?.history.length" density="compact" class="mt-2" data-testid="consent-history">
        <tbody>
          <tr v-for="h in data.history" :key="h.id">
            <td class="text-no-wrap">{{ fmt.dateTime(h.recordedAt) }}</td>
            <td>{{ t(`consent.kinds.${h.kind}`) }}</td>
            <td>{{ t(`consent.statuses.${h.decision}`) }}</td>
            <td class="text-medium-emphasis">{{ describeDecision(h) }}<template v-if="h.note"> · {{ h.note }}</template></td>
            <td class="text-medium-emphasis">{{ h.recordedByName }}</td>
          </tr>
        </tbody>
      </VTable>
    </VCardText>
  </VCard>

  <VDialog v-model="dialog" max-width="640" scrollable>
    <VCard v-if="current" data-testid="consent-dialog">
      <VCardTitle>{{ t(form.decision === 'withdrawn' ? 'consent.withdrawTitle' : 'consent.recordTitle', { kind: t(`consent.kinds.${current.kind}`) }) }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <template v-if="form.decision !== 'withdrawn'">
          <div v-if="formText" class="consent-text mb-4" data-testid="consent-form-text">
            <div class="text-subtitle-2 mb-1">{{ formText.title }} <span class="text-medium-emphasis">· {{ t('consent.formVersion', { version: formText.version }) }}</span></div>
            <div class="text-body-2">{{ formText.body }}</div>
          </div>
          <VRadioGroup v-model="form.decision" inline hide-details class="mb-2" data-testid="consent-decision">
            <VRadio :label="t('consent.statuses.granted')" value="granted" />
            <VRadio :label="t('consent.statuses.refused')" value="refused" />
          </VRadioGroup>
          <div v-if="current.kind === 'communication' && form.decision === 'granted'" class="mb-2">
            <div class="text-caption text-medium-emphasis">{{ t('consent.channelsLabel') }}</div>
            <div class="d-flex flex-wrap ga-3">
              <VCheckbox v-for="c in CONSENT_CHANNELS" :key="c" v-model="form.channels" :value="c" :label="t(`consent.channels.${c}`)" density="compact" hide-details :data-testid="`consent-channel-${c}`" />
            </div>
          </div>
        </template>
        <p v-else class="text-body-2 mb-4">{{ t('consent.withdrawExplain') }}</p>
        <VSelect v-model="form.method" :items="CONSENT_METHODS.map((m) => ({ value: m, title: t(`consent.methods.${m}`) }))" :label="t('consent.method')" variant="outlined" density="comfortable" data-testid="consent-method" />
        <VRadioGroup v-model="form.signedBy" inline hide-details class="mb-2">
          <VRadio :label="t('consent.signedBy.patient')" value="patient" />
          <VRadio :label="t('consent.signedBy.representative')" value="representative" data-testid="consent-representative" />
        </VRadioGroup>
        <VRow v-if="form.signedBy === 'representative'" dense>
          <VCol cols="12" sm="7"><VTextField v-model="form.representativeName" :label="t('consent.representativeName')" data-testid="consent-rep-name" /></VCol>
          <VCol cols="12" sm="5"><VTextField v-model="form.representativeRelationship" :label="t('consent.relationship')" data-testid="consent-rep-relationship" /></VCol>
        </VRow>
        <VTextField v-model="form.note" :label="t('consent.note')" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!valid" :loading="busy" data-testid="consent-save" @click="save">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>

<style scoped>
.consent-text {
  max-height: 260px;
  overflow-y: auto;
  white-space: pre-wrap;
  padding: 12px;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.12);
  border-radius: 8px;
}
</style>
