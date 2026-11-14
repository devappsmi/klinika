<script setup lang="ts">
import { ageOf, type PatientSummary } from '~/composables/useClinical';

/** Patient register: one search box (FR-PAT-002) and registration (FR-PAT-001). */
const { t } = useI18n();
useHead({ title: t('nav.patients') });
const auth = useAuth();
const { fmt } = useLocalization();
const route = useRoute();

const q = ref(typeof route.query.q === 'string' ? route.query.q : '');
const rows = ref<PatientSummary[]>([]);
const loading = ref(false);
const searched = ref(false);
const register = ref(false);
// Home's "New patient" shortcut arrives as /patients?new=1: open the dialog and drop the parameter at once, so that
// a later close of the dialog has no navigation of its own that could cancel the one to the new chart after saving.
onMounted(() => {
  if (route.query.new !== '1') return;
  if (auth.can('patients.write')) register.value = true;
  void navigateTo({ query: { ...route.query, new: undefined } }, { replace: true });
});
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

async function run() {
  const term = q.value.trim();
  const mine = ++seq;
  loading.value = true;
  try {
    const r = await apiCall<PatientSummary[]>('/v1/patients', { query: term ? { q: term, limit: 50 } : { limit: 50 } });
    if (mine === seq) {
      rows.value = r;
      searched.value = Boolean(term);
    }
  } catch {
    if (mine === seq) rows.value = [];
  } finally {
    if (mine === seq) loading.value = false;
  }
}
// The URL follows this page's own box (replace, so Back is not flooded), and the box follows
// the URL when the top-bar search lands here with ?q=…. `written` is what this page last put
// in the address: a route change equal to it is our own echo and must not overwrite newer typing.
let written: string | undefined;
watch(q, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    void run();
    written = q.value;
    void navigateTo({ path: route.path, query: q.value ? { q: q.value } : {} }, { replace: true });
  }, 300);
});
watch(() => route.query.q, (v) => {
  const next = typeof v === 'string' ? v : '';
  if (next !== written) q.value = next;
});
onMounted(run);

const headers = computed(() => [
  { title: t('clinical.patient.mrn'), key: 'mrn', width: 130 },
  { title: t('clinical.patient.name'), key: 'displayName' },
  { title: t('clinical.patient.fields.sex'), key: 'sex', width: 110 },
  { title: t('clinical.patient.fields.date_of_birth'), key: 'dateOfBirth', width: 170 },
  { title: t('clinical.patient.fields.phone'), key: 'phone', width: 170 },
]);
function open(_e: unknown, row: { item: PatientSummary }) {
  void navigateTo(`/patients/${row.item.id}`);
}
async function registered(p: { id: string }) {
  await navigateTo(`/patients/${p.id}`);
}
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.patients') }}</h1>
    <VSpacer />
    <VBtn v-if="auth.can('patients.write')" color="primary" prepend-icon="mdi-account-plus" data-testid="patient-register" @click="register = true">{{ t('clinical.patient.register') }}</VBtn>
  </div>
  <VCard>
    <VCardText>
      <VTextField v-model="q" :label="t('clinical.patient.searchLabel')" :hint="t('clinical.patient.searchHint')" persistent-hint prepend-inner-icon="mdi-magnify" clearable autofocus :loading="loading" data-testid="patient-search" />
    </VCardText>
    <VDataTable :headers="headers" :items="rows" item-value="id" density="comfortable" hover :loading="loading" :no-data-text="searched ? t('clinical.patient.noMatches') : t('clinical.patient.noPatients')" @click:row="open">
      <template #item.displayName="{ item }">
        <span class="font-weight-medium">{{ item.displayName }}</span>
        <VChip v-if="item.identityIncomplete" size="x-small" color="clinical-alert" variant="tonal" class="ml-2">{{ t('clinical.patient.identityIncomplete') }}</VChip>
        <VChip v-if="item.status !== 'active'" size="x-small" variant="tonal" class="ml-2">{{ t(`clinical.patient.statuses.${item.status}`) }}</VChip>
      </template>
      <template #item.sex="{ item }">{{ t(`clinical.sex.${item.sex}`) }}</template>
      <template #item.dateOfBirth="{ item }">
        <template v-if="item.dateOfBirth">{{ fmt.date(`${item.dateOfBirth}T12:00:00Z`) }} · {{ t('clinical.patient.age', { n: ageOf(item.dateOfBirth) }) }}</template>
      </template>
    </VDataTable>
  </VCard>
  <ClinicalPatientFormDialog v-model="register" @saved="registered" />
</template>
