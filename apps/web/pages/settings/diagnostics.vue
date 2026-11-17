<script setup lang="ts">
import { CATEGORY_ICON, ORDER_CATEGORIES, rangeText, useResultNumber, type DiagnosticTest, type OrderCategory, type PartnerLab } from '~/composables/useOrders';

/**
 * Tests and partner labs (FR-ORD-002, 003, 005): the laboratory and radiology tests this clinic orders, each with its LOINC
 * code and the measures it reports — unit and reference range, against which a result is flagged — and the outside
 * laboratories an order can be sent to. LOINC codes are searched in the LOINC Universal Lab Orders list bundled with UCMS, or typed. An entry is
 * switched off, never deleted: an order keeps what it was ordered as.
 */
const { t } = useI18n();
useHead({ title: t('nav.diagnostics') });
const auth = useAuth();
const num = useResultNumber();
const describe = useClinicalErrors();
const canManage = computed(() => auth.can('config.manage'));
const tab = ref<'tests' | 'labs'>('tests');
const showInactive = ref(false);
const category = ref<OrderCategory | ''>('');
const snackbar = ref<string | null>(null);

const { data: tests, refresh: refreshTests, error: testsError } = useApi<DiagnosticTest[]>('/v1/diagnostic-tests', { query: computed(() => ({ all: String(showInactive.value), ...(category.value ? { category: category.value } : {}) })) });
const { data: loinc } = useApi<{ set: { name: string; version: string; publisher: string; licence: string } | null }>('/v1/loinc/lab-orders');
const { data: labs, refresh: refreshLabs, error: labsError } = useApi<PartnerLab[]>('/v1/partner-labs', { query: computed(() => ({ all: String(showInactive.value) })) });

// ---- test dialog -----------------------------------------------------------------------------
interface AnalyteForm { id?: string; key: number; name: string; loincCode: string; unit: string; refLow: number | string | null; refHigh: number | string | null; refText: string }
const dialog = ref(false);
const editing = ref<DiagnosticTest | null>(null);
const form = reactive({ code: '', name: '', category: 'laboratory' as OrderCategory, loincCode: '', active: true, analytes: [] as AnalyteForm[] });
const busy = ref(false);
const error = ref<string | null>(null);
let rowKey = 0; // a row keeps its own state (suggestions of its LOINC field) whatever is removed above it
const blank = (): AnalyteForm => ({ key: ++rowKey, name: '', loincCode: '', unit: '', refLow: null, refHigh: null, refText: '' });

function openTest(test: DiagnosticTest | null) {
  editing.value = test;
  Object.assign(form, {
    code: test?.code ?? '',
    name: test?.name ?? '',
    category: test?.category ?? 'laboratory',
    loincCode: test?.loincCode ?? '',
    active: test?.active ?? true,
    analytes: (test?.analytes ?? []).filter((a) => a.active !== false).map((a) => ({ id: a.id, key: ++rowKey, name: a.name, loincCode: a.loincCode ?? '', unit: a.unit ?? '', refLow: a.refLow, refHigh: a.refHigh, refText: a.refText ?? '' })),
  });
  error.value = null;
  dialog.value = true;
}
const toNumber = (v: number | string | null) => (v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const loincOk = (v: string) => v.trim() === '' || /^[0-9]{1,7}-[0-9]$/.test(v.trim());
const rangeBad = (a: AnalyteForm) => toNumber(a.refLow) !== null && toNumber(a.refHigh) !== null && toNumber(a.refLow)! > toNumber(a.refHigh)!;
const valid = computed(() => form.name.trim() !== '' && (editing.value || form.code.trim() !== '') && loincOk(form.loincCode) && form.analytes.every((a) => a.name.trim() !== '' && loincOk(a.loincCode) && !rangeBad(a)));

async function saveTest() {
  if (busy.value || !valid.value) return;
  busy.value = true;
  error.value = null;
  const analytes = form.analytes.map((a) => ({ ...(a.id ? { id: a.id } : {}), name: a.name.trim(), loincCode: a.loincCode.trim() || null, unit: a.unit.trim() || null, refLow: toNumber(a.refLow), refHigh: toNumber(a.refHigh), refText: a.refText.trim() || null }));
  const body = { name: form.name.trim(), category: form.category, loincCode: form.loincCode.trim() || null, analytes };
  try {
    if (editing.value) await apiCall(`/v1/diagnostic-tests/${editing.value.id}`, { method: 'PATCH', body: { ...body, active: form.active } });
    else await apiCall('/v1/diagnostic-tests', { method: 'POST', body: { ...body, code: form.code.trim() } });
    dialog.value = false;
    snackbar.value = t('orders.catalog.saved');
    await refreshTests();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
async function setTestActive(test: DiagnosticTest, active: boolean) {
  try {
    await apiCall(`/v1/diagnostic-tests/${test.id}`, { method: 'PATCH', body: { active } });
    await refreshTests();
  } catch (e) {
    snackbar.value = describe(e);
  }
}

// ---- sample tests ----------------------------------------------------------------------------
interface SamplePlan { dryRun: boolean; tests: { created: number; existing: number }; labs: { created: number; existing: number } }
const sampleOpen = ref(false);
const sampleLabs = ref(false); // invented lab names are opt-in
const samplePlan = ref<SamplePlan | null>(null);
const sampleError = ref<string | null>(null);
const sampleBusy = ref(false);
const sampleLoading = ref(false);
let planSeq = 0;
/** What loading would add, counted by the server: nothing is written. */
async function planSamples() {
  const mine = ++planSeq;
  sampleLoading.value = true;
  sampleError.value = null;
  try {
    const plan = await apiCall<SamplePlan>('/v1/diagnostic-tests/samples', { method: 'POST', query: { dryRun: 'true' }, body: { labs: sampleLabs.value } });
    if (mine === planSeq) samplePlan.value = plan;
  } catch (e) {
    if (mine === planSeq) {
      samplePlan.value = null;
      sampleError.value = describe(e);
    }
  } finally {
    if (mine === planSeq) sampleLoading.value = false;
  }
}
function openSamples() {
  samplePlan.value = null;
  sampleOpen.value = true;
  void planSamples();
}
watch(sampleLabs, () => { if (sampleOpen.value) void planSamples(); });
const sampleNothing = computed(() => samplePlan.value !== null && samplePlan.value.tests.created === 0 && samplePlan.value.labs.created === 0);
async function loadSamples() {
  if (sampleBusy.value || sampleLoading.value || !samplePlan.value || sampleNothing.value) return;
  sampleBusy.value = true;
  sampleError.value = null;
  try {
    const r = await apiCall<SamplePlan>('/v1/diagnostic-tests/samples', { method: 'POST', body: { labs: sampleLabs.value } });
    sampleOpen.value = false;
    snackbar.value = t('orders.catalog.samplesDone', { tests: r.tests.created, labs: r.labs.created });
    await Promise.all([refreshTests(), refreshLabs()]);
  } catch (e) {
    sampleError.value = describe(e);
  } finally {
    sampleBusy.value = false;
  }
}

// ---- lab dialog ------------------------------------------------------------------------------
const labDialog = ref(false);
const labEditing = ref<PartnerLab | null>(null);
const labForm = reactive({ name: '', contact: '', active: true });
const labError = ref<string | null>(null);
function openLab(lab: PartnerLab | null) {
  labEditing.value = lab;
  Object.assign(labForm, { name: lab?.name ?? '', contact: lab?.contact ?? '', active: lab?.active ?? true });
  labError.value = null;
  labDialog.value = true;
}
async function saveLab() {
  if (busy.value || labForm.name.trim() === '') return;
  busy.value = true;
  labError.value = null;
  try {
    const body = { name: labForm.name.trim(), contact: labForm.contact.trim() || null };
    if (labEditing.value) await apiCall(`/v1/partner-labs/${labEditing.value.id}`, { method: 'PATCH', body: { ...body, active: labForm.active } });
    else await apiCall('/v1/partner-labs', { method: 'POST', body });
    labDialog.value = false;
    snackbar.value = t('orders.catalog.saved');
    await refreshLabs();
  } catch (e) {
    labError.value = describe(e);
  } finally {
    busy.value = false;
  }
}
const loadError = computed(() => (testsError.value || labsError.value ? describe(testsError.value || labsError.value) : null));
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-2">
    <h1 class="text-headline-small">{{ t('nav.diagnostics') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage && tab === 'tests'" variant="outlined" prepend-icon="mdi-flask-plus-outline" data-testid="samples-open" @click="openSamples">{{ t('orders.catalog.loadSamples') }}</VBtn>
    <VBtn v-if="canManage && tab === 'tests'" color="primary" prepend-icon="mdi-plus" data-testid="test-add" @click="openTest(null)">{{ t('orders.catalog.addTest') }}</VBtn>
    <VBtn v-if="canManage && tab === 'labs'" color="primary" prepend-icon="mdi-plus" data-testid="lab-add" @click="openLab(null)">{{ t('orders.catalog.addLab') }}</VBtn>
  </div>
  <p class="text-body-medium text-medium-emphasis mb-1">{{ t('orders.catalog.intro') }}</p>
  <!-- LOINC asks that its notice is shown where its content is used: the text is the set's own (manifest), not ours. -->
  <p v-if="loinc?.set" class="text-body-small text-medium-emphasis mb-4" data-testid="loinc-notice">{{ loinc.set.licence }}</p>
  <VAlert v-if="loadError" type="error" variant="tonal" density="compact" class="mb-3" :text="loadError" />

  <div class="d-flex flex-wrap align-center ga-3 mb-3">
    <VTabs v-model="tab" color="primary">
      <VTab value="tests" data-testid="tab-tests">{{ t('orders.catalog.tabTests') }}</VTab>
      <VTab value="labs" data-testid="tab-labs">{{ t('orders.catalog.tabLabs') }}</VTab>
    </VTabs>
    <VSpacer />
    <VBtnToggle v-if="tab === 'tests'" v-model="category" density="comfortable" variant="outlined" divided color="primary" :aria-label="t('orders.categoryLabel')">
      <VBtn v-for="c in ORDER_CATEGORIES" :key="c" :value="c" size="small" :prepend-icon="CATEGORY_ICON[c]">{{ t(`orders.category.${c}`) }}</VBtn>
    </VBtnToggle>
    <VSwitch v-if="canManage" v-model="showInactive" :label="t('orders.catalog.showInactive')" color="primary" hide-details density="compact" />
  </div>

  <VCard v-if="tab === 'tests'">
    <VTable>
      <thead>
        <tr>
          <th>{{ t('orders.catalog.code') }}</th>
          <th>{{ t('orders.catalog.name') }}</th>
          <th>{{ t('orders.catalog.category') }}</th>
          <th>{{ t('orders.catalog.loinc') }}</th>
          <th>{{ t('orders.catalog.measures') }}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="x in tests ?? []" :key="x.id" :class="{ 'text-disabled': !x.active }" :data-testid="`test-${x.code}`">
          <td class="font-weight-medium">{{ x.code }}</td>
          <td>
            {{ x.name }}
            <VChip v-if="!x.active" size="x-small" variant="tonal" class="ml-1">{{ t('orders.catalog.inactive') }}</VChip>
          </td>
          <td><VIcon :icon="CATEGORY_ICON[x.category]" size="small" class="mr-1" />{{ t(`orders.category.${x.category}`) }}</td>
          <td>{{ x.loincCode ?? '—' }}</td>
          <td class="text-body-small">
            <div v-for="a in x.analytes.filter((m) => m.active !== false)" :key="a.id">{{ a.name }}<span class="text-medium-emphasis"> {{ rangeText(a, num) }}</span></div>
            <span v-if="!x.analytes.length" class="text-medium-emphasis">—</span>
          </td>
          <td class="text-right text-no-wrap">
            <VBtn v-if="canManage" size="small" variant="text" :data-testid="`test-edit-${x.code}`" @click="openTest(x)">{{ t('actions.edit') }}</VBtn>
            <VBtn v-if="canManage" size="small" variant="text" :color="x.active ? 'error' : 'primary'" @click="setTestActive(x, !x.active)">{{ x.active ? t('orders.catalog.switchOff') : t('orders.catalog.switchOn') }}</VBtn>
          </td>
        </tr>
        <tr v-if="!(tests ?? []).length">
          <td colspan="6" class="text-center text-medium-emphasis pa-6">
            {{ t('orders.catalog.noTests') }}
            <div v-if="canManage" class="mt-3"><VBtn variant="tonal" color="primary" prepend-icon="mdi-flask-plus-outline" data-testid="samples-open-empty" @click="openSamples">{{ t('orders.catalog.loadSamples') }}</VBtn></div>
          </td>
        </tr>
      </tbody>
    </VTable>
  </VCard>

  <VCard v-else>
    <VTable>
      <thead>
        <tr>
          <th>{{ t('orders.catalog.name') }}</th>
          <th>{{ t('orders.catalog.contact') }}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="l in labs ?? []" :key="l.id" :class="{ 'text-disabled': !l.active }" :data-testid="`lab-${l.name}`">
          <td class="font-weight-medium">{{ l.name }} <VChip v-if="!l.active" size="x-small" variant="tonal" class="ml-1">{{ t('orders.catalog.inactive') }}</VChip></td>
          <td>{{ l.contact ?? '—' }}</td>
          <td class="text-right text-no-wrap">
            <VBtn v-if="canManage" size="small" variant="text" @click="openLab(l)">{{ t('actions.edit') }}</VBtn>
          </td>
        </tr>
        <tr v-if="!(labs ?? []).length"><td colspan="3" class="text-center text-medium-emphasis pa-6">{{ t('orders.catalog.noLabs') }}</td></tr>
      </tbody>
    </VTable>
  </VCard>

  <VDialog v-model="dialog" max-width="860" scrollable>
    <VCard>
      <VCardTitle>{{ editing ? t('orders.catalog.editTest') : t('orders.catalog.addTest') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-3" :text="error" />
        <VRow dense>
          <VCol cols="12" sm="3"><VTextField v-model="form.code" :label="t('orders.catalog.code')" :disabled="Boolean(editing)" maxlength="40" data-testid="test-code" /></VCol>
          <VCol cols="12" sm="9"><VTextField v-model="form.name" :label="t('orders.catalog.name')" maxlength="200" data-testid="test-name" /></VCol>
          <VCol cols="12" sm="4"><VSelect v-model="form.category" :items="ORDER_CATEGORIES.map((c) => ({ value: c, title: t(`orders.category.${c}`) }))" :label="t('orders.catalog.category')" /></VCol>
          <VCol cols="12" sm="8"><ClinicalLoincField v-model="form.loincCode" :label="t('orders.catalog.loinc')" :category="form.category" data-testid="test-loinc" @pick="(h) => { if (!form.name.trim()) form.name = h.display; }" /></VCol>
          <VCol v-if="editing" cols="12"><VSwitch v-model="form.active" :label="t('orders.catalog.active')" color="primary" hide-details /></VCol>
        </VRow>

        <h3 class="text-title-small mt-2 mb-1">{{ t('orders.catalog.measures') }}</h3>
        <p class="text-body-small text-medium-emphasis mb-3">{{ t('orders.catalog.measuresHint') }}</p>
        <div v-for="(a, n) in form.analytes" :key="a.key" class="mb-2" :data-testid="`analyte-${n}`">
          <VRow dense align="start">
            <VCol cols="12" sm="3"><VTextField v-model="a.name" :label="t('orders.catalog.measure')" density="compact" maxlength="200" :data-testid="`analyte-name-${n}`" /></VCol>
            <VCol cols="6" sm="2"><ClinicalLoincField v-model="a.loincCode" :label="t('orders.catalog.loinc')" :category="form.category" density="compact" measure :data-testid="`analyte-loinc-${n}`" @pick="(h) => { if (!a.name.trim()) a.name = h.display; }" /></VCol>
            <VCol cols="6" sm="1"><VTextField v-model="a.unit" :label="t('orders.catalog.unit')" density="compact" maxlength="30" /></VCol>
            <VCol cols="6" sm="2"><VTextField v-model="a.refLow" type="number" step="any" :label="t('orders.catalog.refLow')" density="compact" :error="rangeBad(a)" :data-testid="`analyte-low-${n}`" /></VCol>
            <VCol cols="6" sm="2"><VTextField v-model="a.refHigh" type="number" step="any" :label="t('orders.catalog.refHigh')" density="compact" :error="rangeBad(a)" :error-messages="rangeBad(a) ? t('orders.catalog.rangeUpsideDown') : undefined" :data-testid="`analyte-high-${n}`" /></VCol>
            <VCol cols="10" sm="1"><VTextField v-model="a.refText" :label="t('orders.catalog.refText')" density="compact" maxlength="200" /></VCol>
            <VCol cols="2" sm="1"><VBtn icon="mdi-close" variant="text" size="small" :title="t('actions.remove')" :aria-label="t('actions.remove')" @click="form.analytes.splice(n, 1)" /></VCol>
          </VRow>
        </div>
        <VBtn size="small" variant="text" prepend-icon="mdi-plus" data-testid="analyte-add" @click="form.analytes.push(blank())">{{ t('orders.catalog.addMeasure') }}</VBtn>
        <p v-if="loinc?.set" class="text-body-small text-medium-emphasis mt-4 mb-0" data-testid="loinc-notice-dialog">{{ loinc.set.licence }}</p>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!valid" :loading="busy" data-testid="test-save" @click="saveTest">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog v-model="sampleOpen" max-width="520" :persistent="sampleBusy">
    <VCard data-testid="samples-dialog">
      <VCardTitle>{{ t('orders.catalog.loadSamples') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="sampleError" type="error" variant="tonal" density="compact" class="mb-3" :text="sampleError">
          <template #append><VBtn size="small" variant="text" :loading="sampleLoading" data-testid="samples-retry" @click="planSamples">{{ t('actions.refresh') }}</VBtn></template>
        </VAlert>
        <p class="text-body-medium mb-3">{{ t('orders.catalog.samplesBody') }}</p>
        <VAlert type="warning" variant="tonal" density="compact" class="mb-3" :text="t('orders.catalog.samplesWarning')" data-testid="samples-warning" />
        <VProgressLinear v-if="sampleLoading" indeterminate class="mb-3" />
        <div aria-live="polite"><template v-if="samplePlan">
          <p v-if="sampleNothing" class="text-body-medium font-weight-medium mb-2" data-testid="samples-nothing">{{ t('orders.catalog.samplesNothing') }}</p>
          <template v-else>
            <p class="text-body-medium font-weight-medium mb-1" data-testid="samples-plan">{{ t('orders.catalog.samplesPlanTests', { n: samplePlan.tests.created, existing: samplePlan.tests.existing }) }}</p>
            <p v-if="sampleLabs" class="text-body-medium font-weight-medium mb-1">{{ t('orders.catalog.samplesPlanLabs', { n: samplePlan.labs.created, existing: samplePlan.labs.existing }) }}</p>
          </template>
        </template></div>
        <VCheckbox v-model="sampleLabs" :label="t('orders.catalog.samplesLabs')" density="compact" hide-details color="primary" data-testid="samples-labs" />
        <p class="text-body-small text-medium-emphasis mt-2">{{ t('orders.catalog.samplesNote') }}</p>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" :disabled="sampleBusy" @click="sampleOpen = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!samplePlan || sampleNothing || sampleLoading" :loading="sampleBusy" data-testid="samples-load" @click="loadSamples">{{ t('orders.catalog.samplesDo') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog v-model="labDialog" max-width="480">
    <VCard>
      <VCardTitle>{{ labEditing ? t('orders.catalog.editLab') : t('orders.catalog.addLab') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="labError" type="error" variant="tonal" density="compact" class="mb-3" :text="labError" />
        <VTextField v-model="labForm.name" :label="t('orders.catalog.name')" maxlength="200" class="mb-2" data-testid="lab-name" />
        <VTextarea v-model="labForm.contact" :label="t('orders.catalog.contact')" rows="2" auto-grow maxlength="500" :counter="500" class="mb-2" />
        <VSwitch v-if="labEditing" v-model="labForm.active" :label="t('orders.catalog.active')" color="primary" hide-details />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="labDialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="labForm.name.trim() === ''" :loading="busy" data-testid="lab-save" @click="saveLab">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VSnackbar :model-value="Boolean(snackbar)" :timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
