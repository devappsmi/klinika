<script setup lang="ts">
import { COVERAGE_CATEGORIES, PAYER_KINDS, type CoverageCategory, type Payer, type PayerContract, type PayerKind } from '~/composables/useBilling';

/**
 * Payers and guarantors (FR-BIL-013): insurers, TPAs, corporate clients and other payers, the
 * price list they are billed from (FR-BIL-002), and their contracts — from when to when, which
 * kinds of charges they cover. Nothing is deleted: a payer is made inactive, a contract ended.
 */
const { t } = useI18n();
useHead({ title: t('nav.payers') });
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useBillingErrors();
const listLabel = usePriceListLabel();
const canManage = computed(() => auth.can('config.manage'));
const showInactive = ref(false);
const { data, refresh, error: loadError } = useApi<{ today: string; payers: Payer[] }>('/v1/billing/payers', { query: computed(() => ({ all: String(showInactive.value) })) });
const { data: lists, refresh: refreshLists } = useApi<{ key: string; payers: { id: string; name: string }[] }[]>('/v1/billing/price-lists');
const snackbar = ref<string | null>(null);
const day = (d: string | null) => (d ? fmt.value.date(`${d}T12:00:00Z`) : t('billing.payer.openEnded'));
const coveredLabel = (c: string) => (c === 'medication' ? t('billing.invoice.kindMedication') : t(`billing.service.categories.${c}`));

// ---- payer dialog ----
const dialog = ref(false);
const editing = ref<Payer | null>(null);
const form = reactive({ code: '', name: '', kind: 'insurer' as PayerKind, priceList: 'self_pay', contactName: '', phone: '', email: '', address: '', note: '', active: true });
const busy = ref(false);
const error = ref<string | null>(null);
function openPayer(p: Payer | null) {
  editing.value = p;
  Object.assign(form, { code: p?.code ?? '', name: p?.name ?? '', kind: p?.kind ?? 'insurer', priceList: p?.priceList ?? 'self_pay', contactName: p?.contactName ?? '', phone: p?.phone ?? '', email: p?.email ?? '', address: p?.address ?? '', note: p?.note ?? '', active: p?.active ?? true });
  error.value = null;
  dialog.value = true;
}
const listItems = computed(() => (lists.value ?? []).map((l) => ({ value: l.key, title: listLabel(l.key) })));
const listValid = computed(() => /^[a-z][a-z0-9_]{1,30}$/.test(form.priceList));
async function savePayer() {
  busy.value = true;
  error.value = null;
  const body = { name: form.name.trim(), kind: form.kind, priceList: form.priceList, contactName: form.contactName, phone: form.phone, email: form.email, address: form.address, note: form.note };
  try {
    if (editing.value) await apiCall(`/v1/billing/payers/${editing.value.id}`, { method: 'PATCH', body: { ...body, active: form.active } });
    else await apiCall('/v1/billing/payers', { method: 'POST', body: { ...body, code: form.code.trim() } });
    dialog.value = false;
    snackbar.value = t('billing.payer.saved');
    await Promise.all([refresh(), refreshLists()]);
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}

// ---- contracts ----
const contractsFor = ref<(Payer & { contracts: PayerContract[] }) | null>(null);
const contractError = ref<string | null>(null);
const contract = reactive({ contractNumber: '', validFrom: '', validTo: '', covered: ['consultation'] as CoverageCategory[], note: '' });
const ending = reactive<Record<string, string>>({});
async function openContracts(p: Payer) {
  contractError.value = null;
  try {
    contractsFor.value = await apiCall(`/v1/billing/payers/${p.id}`);
    Object.assign(contract, { contractNumber: '', validFrom: data.value?.today ?? '', validTo: '', covered: ['consultation'], note: '' });
    for (const k of Object.keys(ending)) delete ending[k];
    for (const c of contractsFor.value!.contracts) ending[c.id] = c.validTo ?? '';
  } catch (e) {
    snackbar.value = describe(e);
  }
}
async function addContract() {
  if (!contractsFor.value) return;
  busy.value = true;
  contractError.value = null;
  try {
    const r = await apiCall<{ endedContractId: string | null }>(`/v1/billing/payers/${contractsFor.value.id}/contracts`, { method: 'POST', body: { contractNumber: contract.contractNumber, validFrom: contract.validFrom, validTo: contract.validTo || null, covered: contract.covered, note: contract.note } });
    snackbar.value = r.endedContractId ? t('billing.payer.contractAddedEnded') : t('billing.payer.contractAdded');
    await openContracts(contractsFor.value);
    await refresh();
  } catch (e) {
    contractError.value = describe(e);
  } finally {
    busy.value = false;
  }
}
async function endContract(c: PayerContract) {
  busy.value = true;
  contractError.value = null;
  try {
    await apiCall(`/v1/billing/payer-contracts/${c.id}`, { method: 'PATCH', body: { validTo: ending[c.id] || null } });
    snackbar.value = t('billing.payer.contractEnded');
    await openContracts(contractsFor.value!);
    await refresh();
  } catch (e) {
    contractError.value = describe(e);
  } finally {
    busy.value = false;
  }
}
const headers = computed(() => [
  { title: t('billing.service.code'), key: 'code' },
  { title: t('billing.payer.name'), key: 'name' },
  { title: t('billing.payer.kind'), key: 'kind' },
  { title: t('billing.payer.priceList'), key: 'priceList' },
  { title: t('billing.payer.contract'), key: 'currentContract', sortable: false },
  { title: t('billing.payer.enrolled'), key: 'enrolled', align: 'end' as const },
  { title: '', key: 'actions', sortable: false, align: 'end' as const },
]);
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-2">
    <h1 class="text-h5">{{ t('nav.payers') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage" color="primary" prepend-icon="mdi-plus" data-testid="payer-add" @click="openPayer(null)">{{ t('billing.payer.add') }}</VBtn>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('billing.payer.intro') }}</p>
  <VAlert v-if="loadError" type="error" variant="tonal" class="mb-4" :text="describe(loadError)" />
  <VCard>
    <VCardText class="pb-0"><VSwitch v-model="showInactive" :label="t('clinical.med.showInactive')" color="primary" hide-details density="compact" /></VCardText>
    <VDataTable :headers="headers" :items="data?.payers ?? []" item-value="id" density="comfortable" :no-data-text="t('billing.payer.empty')" data-testid="payers-table">
      <template #item.code="{ item }"><span class="font-weight-medium" :class="{ 'text-disabled': !item.active }">{{ item.code }}</span></template>
      <template #item.name="{ item }">
        <span :class="{ 'text-disabled': !item.active }">{{ item.name }}</span>
        <VChip v-if="!item.active" size="x-small" variant="tonal" class="ml-1">{{ t('clinical.med.inactive') }}</VChip>
        <div v-if="item.contactName || item.phone" class="text-caption text-medium-emphasis">{{ [item.contactName, item.phone].filter(Boolean).join(' · ') }}</div>
      </template>
      <template #item.kind="{ item }">{{ t(`billing.payer.kinds.${item.kind}`) }}</template>
      <template #item.priceList="{ item }"><VChip size="small" variant="outlined">{{ listLabel(item.priceList) }}</VChip></template>
      <template #item.currentContract="{ item }">
        <template v-if="item.currentContract">
          <div>{{ item.currentContract.contractNumber ?? t('billing.payer.contractNoNumber') }} · {{ t('billing.payer.until', { date: day(item.currentContract.validTo) }) }}</div>
          <div class="text-caption text-medium-emphasis">{{ item.currentContract.covered.map(coveredLabel).join(', ') }}</div>
        </template>
        <VChip v-else size="x-small" color="warning" variant="tonal">{{ t('billing.payer.noContract') }}</VChip>
      </template>
      <template #item.actions="{ item }">
        <span class="text-no-wrap">
          <VBtn size="small" variant="tonal" :data-testid="`payer-contracts-${item.code}`" @click="openContracts(item)">{{ t('billing.payer.contracts') }}</VBtn>
          <VBtn v-if="canManage" icon="mdi-pencil" size="small" variant="text" :title="t('actions.edit')" @click="openPayer(item)" />
        </span>
      </template>
    </VDataTable>
  </VCard>

  <VDialog v-model="dialog" max-width="640" scrollable>
    <VCard>
      <VCardTitle>{{ editing ? t('billing.payer.edit') : t('billing.payer.add') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VRow dense>
          <VCol cols="12" sm="4"><VTextField v-model="form.code" :label="t('billing.service.code')" :disabled="Boolean(editing)" :hint="t('billing.service.codeHint')" persistent-hint data-testid="payer-code" /></VCol>
          <VCol cols="12" sm="8"><VTextField v-model="form.name" :label="t('billing.payer.name')" data-testid="payer-name" /></VCol>
          <VCol cols="12" sm="6"><VSelect v-model="form.kind" :items="PAYER_KINDS.map((k) => ({ value: k, title: t(`billing.payer.kinds.${k}`) }))" :label="t('billing.payer.kind')" variant="outlined" density="comfortable" /></VCol>
          <VCol cols="12" sm="6">
            <VCombobox v-model="form.priceList" :items="listItems" item-title="title" item-value="value" :return-object="false" :label="t('billing.payer.priceList')" :hint="t('billing.payer.priceListHint')" persistent-hint :error="!listValid" variant="outlined" density="comfortable" data-testid="payer-price-list" />
          </VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.contactName" :label="t('billing.payer.contactName')" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.phone" :label="t('clinical.patient.fields.phone')" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.email" :label="t('clinical.patient.fields.email')" type="email" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.address" :label="t('clinical.patient.fields.address')" /></VCol>
          <VCol cols="12"><VTextarea v-model="form.note" :label="t('billing.price.note')" rows="2" auto-grow /></VCol>
        </VRow>
        <VSwitch v-if="editing" v-model="form.active" :label="t('billing.service.active')" color="primary" density="compact" hide-details />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!form.code.trim() || !form.name.trim() || !listValid" :loading="busy" data-testid="payer-save" @click="savePayer">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="Boolean(contractsFor)" max-width="760" scrollable @update:model-value="(v) => { if (!v) contractsFor = null; }">
    <VCard v-if="contractsFor" data-testid="contracts-dialog">
      <VCardTitle class="text-wrap">{{ t('billing.payer.contractsOf', { payer: contractsFor.name }) }}</VCardTitle>
      <VCardText>
        <VAlert v-if="contractError" type="error" variant="tonal" class="mb-4" :text="contractError" />
        <VTable density="compact" class="mb-4">
          <thead><tr><th>{{ t('billing.payer.contractNumber') }}</th><th>{{ t('billing.price.from') }}</th><th>{{ t('billing.price.to') }}</th><th>{{ t('billing.payer.covers') }}</th></tr></thead>
          <tbody>
            <tr v-for="c in contractsFor.contracts" :key="c.id">
              <td>{{ c.contractNumber ?? '—' }}</td>
              <td class="text-no-wrap">{{ day(c.validFrom) }}</td>
              <td style="min-width: 210px">
                <div v-if="canManage" class="d-flex align-center ga-1">
                  <VTextField v-model="ending[c.id]" type="date" density="compact" hide-details :min="c.validFrom" />
                  <VBtn size="small" variant="text" :disabled="(ending[c.id] || null) === c.validTo" :loading="busy" @click="endContract(c)">{{ t('actions.save') }}</VBtn>
                </div>
                <span v-else>{{ day(c.validTo) }}</span>
              </td>
              <td class="text-caption">{{ c.covered.map(coveredLabel).join(', ') }}</td>
            </tr>
            <tr v-if="!contractsFor.contracts.length"><td colspan="4" class="text-medium-emphasis">{{ t('billing.payer.noContracts') }}</td></tr>
          </tbody>
        </VTable>
        <template v-if="canManage">
          <div class="text-subtitle-2 mb-1">{{ t('billing.payer.newContract') }}</div>
          <p class="text-caption text-medium-emphasis mb-2">{{ t('billing.payer.newContractHint') }}</p>
          <VRow dense>
            <VCol cols="12" sm="4"><VTextField v-model="contract.contractNumber" :label="t('billing.payer.contractNumber')" density="compact" /></VCol>
            <VCol cols="6" sm="4"><VTextField v-model="contract.validFrom" type="date" :label="t('billing.price.from')" density="compact" data-testid="contract-from" /></VCol>
            <VCol cols="6" sm="4"><VTextField v-model="contract.validTo" type="date" :min="contract.validFrom" :label="t('billing.payer.toOptional')" density="compact" /></VCol>
          </VRow>
          <div class="text-body-2 mt-1">{{ t('billing.payer.covers') }}</div>
          <div class="d-flex flex-wrap">
            <VCheckbox v-for="c in COVERAGE_CATEGORIES" :key="c" v-model="contract.covered" :value="c" :label="coveredLabel(c)" density="compact" hide-details class="mr-4" :data-testid="`contract-covers-${c}`" />
          </div>
          <VTextField v-model="contract.note" :label="t('billing.price.note')" density="compact" class="mt-2" />
        </template>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="contractsFor = null">{{ t('actions.done') }}</VBtn>
        <VBtn v-if="canManage" color="primary" variant="flat" :disabled="!contract.validFrom || !contract.covered.length" :loading="busy" data-testid="contract-add" @click="addContract">{{ t('billing.payer.addContract') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
