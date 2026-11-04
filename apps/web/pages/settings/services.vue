<script setup lang="ts">
import { SERVICE_CATEGORIES, usePriceListLabel, type BillingOptions, type BillingService } from '~/composables/useBilling';

/**
 * Services & prices (FR-BIL-001/002, FR-ADM-007). A price is never edited: a new price starts
 * at a date and the old one ends there, so every invoice can say which price applied. Prices are
 * kept per price list: self-pay, and each payer's list — where a payer's list has no price for
 * an item, the self-pay price applies.
 */
const { t } = useI18n();
useHead({ title: t('nav.services') });
const auth = useAuth();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
const canManage = computed(() => auth.can('config.manage'));
const tab = ref<'services' | 'medications'>('services');
const showInactive = ref(false);

const { data: options } = useApi<BillingOptions>('/v1/billing/options');
const priceList = ref('self_pay');
const listLabel = usePriceListLabel();
const { data: lists } = useApi<{ key: string; payers: { id: string; name: string }[] }[]>('/v1/billing/price-lists');
const listItems = computed(() => (lists.value ?? [{ key: 'self_pay', payers: [] }]).map((l) => ({ value: l.key, title: listLabel(l.key), subtitle: l.payers.map((p) => p.name).join(', ') })));
const onPayerList = computed(() => priceList.value !== 'self_pay');
const { data: services, refresh: refreshServices } = useApi<BillingService[]>('/v1/billing/services', { query: computed(() => ({ all: String(showInactive.value), priceList: priceList.value })) });
interface MedPrice { id: string; name: string; strength: string | null; form: string | null; dispenseUnit: string | null; taxKey: string | null; priceMinor: number | null; selfPayMinor: number | null; nextPrice: { priceMinor: number; effectiveFrom: string } | null }
const { data: meds, refresh: refreshMeds } = useApi<MedPrice[]>('/v1/billing/medication-prices', { query: computed(() => ({ priceList: priceList.value })) });
const cur = computed(() => options.value?.currency ?? 'USD');
const dec = computed(() => options.value?.currencyDecimals ?? 2);
const taxItems = computed(() => [{ value: null, title: t('billing.service.noTax') }, ...(options.value?.taxes ?? []).map((x) => ({ value: x.key, title: `${x.label} (${x.ratePercent}%${x.inclusive ? ` ${t('billing.tax.inclusiveShort')}` : ''})` }))]);
const taxLabel = (k: string | null) => (k ? (options.value?.taxes.find((x) => x.key === k)?.label ?? k) : '');
const error = ref<string | null>(null);
const snackbar = ref<string | null>(null);

// ---- service dialog ----
const dialog = ref(false);
const editing = ref<BillingService | null>(null);
const form = reactive({ code: '', name: '', category: 'consultation' as BillingService['category'], unit: '', taxKey: null as string | null, procedureSystem: '', procedureCode: '', addToEveryEncounter: false, active: true });
const busy = ref(false);
function openService(s: BillingService | null) {
  editing.value = s;
  Object.assign(form, { code: s?.code ?? '', name: s?.name ?? '', category: s?.category ?? 'consultation', unit: s?.unit ?? '', taxKey: s?.taxKey ?? null, procedureSystem: s?.procedureSystem ?? '', procedureCode: s?.procedureCode ?? '', addToEveryEncounter: s?.addToEveryEncounter ?? false, active: s?.active ?? true });
  error.value = null;
  dialog.value = true;
}
async function saveService() {
  busy.value = true;
  error.value = null;
  const body = { name: form.name, category: form.category, unit: form.unit || null, taxKey: form.taxKey, procedureSystem: form.procedureSystem || null, procedureCode: form.procedureCode || null, addToEveryEncounter: form.addToEveryEncounter };
  try {
    if (editing.value) await apiCall(`/v1/billing/services/${editing.value.id}`, { method: 'PATCH', body: { ...body, active: form.active } });
    else await apiCall('/v1/billing/services', { method: 'POST', body: { ...body, code: form.code } });
    dialog.value = false;
    await refreshServices();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}

// ---- price dialog ----
const priceFor = ref<{ itemKind: 'service' | 'medication'; id: string; name: string; current: number | null } | null>(null);
const price = reactive({ amount: null as number | null, when: 'now' as 'now' | 'date', date: '', note: '' });
const priceError = ref<string | null>(null);
function openPrice(itemKind: 'service' | 'medication', id: string, name: string, current: number | null) {
  priceFor.value = { itemKind, id, name, current };
  Object.assign(price, { amount: current, when: 'now', date: '', note: '' });
  priceError.value = null;
}
async function savePrice() {
  if (!priceFor.value || price.amount === null) return;
  busy.value = true;
  priceError.value = null;
  try {
    const effectiveFrom = price.when === 'date' && price.date ? new Date(`${price.date}T00:00:00`).toISOString() : undefined;
    await apiCall('/v1/billing/tariffs', { method: 'POST', body: { itemKind: priceFor.value.itemKind, itemId: priceFor.value.id, priceMinor: price.amount, priceList: priceList.value, effectiveFrom, note: price.note || null } });
    priceFor.value = null;
    snackbar.value = t('billing.price.saved');
    await Promise.all([refreshServices(), refreshMeds()]);
  } catch (e) {
    priceError.value = describe(e);
  } finally {
    busy.value = false;
  }
}

// ---- history ----
interface TariffRow { id: string; priceMinor: number; currency: string; effectiveFrom: string; effectiveTo: string | null; note: string | null }
const history = ref<{ name: string; rows: TariffRow[] } | null>(null);
async function openHistory(itemKind: 'service' | 'medication', id: string, name: string) {
  try {
    history.value = { name, rows: await apiCall<TariffRow[]>('/v1/billing/tariffs', { query: { itemKind, itemId: id, priceList: priceList.value } }) };
  } catch (e) {
    snackbar.value = describe(e);
  }
}
async function setMedTax(m: MedPrice, taxKey: string | null) {
  try {
    await apiCall(`/v1/billing/medications/${m.id}/tax`, { method: 'PATCH', body: { taxKey } });
    await refreshMeds();
  } catch (e) {
    snackbar.value = describe(e);
  }
}
const today = new Date().toISOString().slice(0, 10);
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-2">
    <h1 class="text-h5">{{ t('nav.services') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage && tab === 'services'" color="primary" prepend-icon="mdi-plus" data-testid="service-add" @click="openService(null)">{{ t('billing.service.add') }}</VBtn>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('billing.service.intro') }}</p>
  <div class="d-flex flex-wrap align-center ga-3 mb-3">
    <VTabs v-model="tab" color="primary">
      <VTab value="services">{{ t('billing.service.tabServices') }}</VTab>
      <VTab value="medications">{{ t('billing.service.tabMedications') }}</VTab>
    </VTabs>
    <VSpacer />
    <VSelect v-model="priceList" :items="listItems" :label="t('billing.payer.priceList')" density="compact" variant="outlined" hide-details style="max-width: 280px" data-testid="price-list-select">
      <template #item="{ props: p, item }"><VListItem v-bind="p" :subtitle="item.subtitle" /></template>
    </VSelect>
  </div>
  <VAlert v-if="onPayerList" type="info" variant="tonal" density="compact" class="mb-3" :text="t('billing.payer.listIntro', { list: priceList })" />

  <VCard v-if="tab === 'services'">
    <VCardText class="pb-0"><VSwitch v-model="showInactive" :label="t('clinical.med.showInactive')" color="primary" hide-details density="compact" /></VCardText>
    <VTable>
      <thead>
        <tr>
          <th>{{ t('billing.service.code') }}</th>
          <th>{{ t('billing.service.name') }}</th>
          <th>{{ t('billing.service.category') }}</th>
          <th>{{ t('billing.service.tax') }}</th>
          <th class="text-right">{{ t('billing.price.current') }}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="s in services ?? []" :key="s.id" :class="{ 'text-disabled': !s.active }" :data-testid="`service-${s.code}`">
          <td class="font-weight-medium">{{ s.code }}</td>
          <td>
            {{ s.name }}
            <VChip v-if="s.addToEveryEncounter" size="x-small" color="primary" variant="tonal" class="ml-1">{{ t('billing.service.everyVisit') }}</VChip>
            <VChip v-if="s.procedureCode" size="x-small" variant="outlined" class="ml-1">{{ s.procedureSystem }} {{ s.procedureCode }}</VChip>
            <VChip v-if="!s.active" size="x-small" variant="tonal" class="ml-1">{{ t('clinical.med.inactive') }}</VChip>
          </td>
          <td>{{ t(`billing.service.categories.${s.category}`) }}</td>
          <td>{{ taxLabel(s.taxKey) }}</td>
          <td class="text-right">
            <span v-if="s.priceMinor !== null">{{ format(s.priceMinor, s.priceCurrency ?? cur, dec) }}</span>
            <span v-else-if="onPayerList && s.selfPayMinor !== null && s.selfPayMinor !== undefined" class="text-medium-emphasis">{{ t('billing.payer.fallsBack', { price: format(s.selfPayMinor, cur, dec) }) }}</span>
            <VChip v-else size="x-small" color="clinical-alert" variant="tonal">{{ t('billing.price.none') }}</VChip>
            <div v-if="s.nextPrice" class="text-caption text-medium-emphasis">{{ t('billing.price.next', { price: format(s.nextPrice.priceMinor, cur, dec), date: fmt.date(s.nextPrice.effectiveFrom) }) }}</div>
          </td>
          <td class="text-right text-no-wrap">
            <template v-if="canManage">
              <VBtn size="small" variant="tonal" :data-testid="`price-${s.code}`" @click="openPrice('service', s.id, s.name, s.priceMinor)">{{ t('billing.price.set') }}</VBtn>
              <VBtn icon="mdi-history" size="small" variant="text" :title="t('billing.price.history')" @click="openHistory('service', s.id, s.name)" />
              <VBtn icon="mdi-pencil" size="small" variant="text" :title="t('actions.edit')" @click="openService(s)" />
            </template>
          </td>
        </tr>
        <tr v-if="!services?.length"><td colspan="6" class="text-medium-emphasis">{{ t('billing.service.empty') }}</td></tr>
      </tbody>
    </VTable>
  </VCard>

  <VCard v-else>
    <VTable>
      <thead>
        <tr>
          <th>{{ t('clinical.med.name') }}</th>
          <th>{{ t('billing.service.tax') }}</th>
          <th class="text-right">{{ t('billing.price.perUnit') }}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="m in meds ?? []" :key="m.id">
          <td>{{ [m.name, m.strength, m.form].filter(Boolean).join(' · ') }} <span v-if="m.dispenseUnit" class="text-caption text-medium-emphasis">/ {{ m.dispenseUnit }}</span></td>
          <td style="min-width: 200px">
            <VSelect v-if="canManage" :model-value="m.taxKey" :items="taxItems" density="compact" variant="outlined" hide-details @update:model-value="(v) => setMedTax(m, v)" />
            <span v-else>{{ taxLabel(m.taxKey) }}</span>
          </td>
          <td class="text-right">
            <span v-if="m.priceMinor !== null">{{ format(m.priceMinor, cur, dec) }}</span>
            <span v-else-if="onPayerList && m.selfPayMinor !== null" class="text-medium-emphasis">{{ t('billing.payer.fallsBack', { price: format(m.selfPayMinor, cur, dec) }) }}</span>
            <VChip v-else size="x-small" color="clinical-alert" variant="tonal">{{ t('billing.price.none') }}</VChip>
            <div v-if="m.nextPrice" class="text-caption text-medium-emphasis">{{ t('billing.price.next', { price: format(m.nextPrice.priceMinor, cur, dec), date: fmt.date(m.nextPrice.effectiveFrom) }) }}</div>
          </td>
          <td class="text-right text-no-wrap">
            <template v-if="canManage">
              <VBtn size="small" variant="tonal" @click="openPrice('medication', m.id, m.name, m.priceMinor)">{{ t('billing.price.set') }}</VBtn>
              <VBtn icon="mdi-history" size="small" variant="text" :title="t('billing.price.history')" @click="openHistory('medication', m.id, m.name)" />
            </template>
          </td>
        </tr>
        <tr v-if="!meds?.length"><td colspan="4" class="text-medium-emphasis">{{ t('billing.service.noMedications') }}</td></tr>
      </tbody>
    </VTable>
  </VCard>

  <VDialog v-model="dialog" max-width="620" scrollable>
    <VCard>
      <VCardTitle>{{ editing ? t('billing.service.edit') : t('billing.service.add') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VRow dense>
          <VCol cols="12" sm="4"><VTextField v-model="form.code" :label="t('billing.service.code')" :disabled="Boolean(editing)" :hint="t('billing.service.codeHint')" persistent-hint /></VCol>
          <VCol cols="12" sm="8"><VTextField v-model="form.name" :label="t('billing.service.name')" /></VCol>
          <VCol cols="12" sm="6"><VSelect v-model="form.category" :items="SERVICE_CATEGORIES.map((c) => ({ value: c, title: t(`billing.service.categories.${c}`) }))" :label="t('billing.service.category')" variant="outlined" density="comfortable" /></VCol>
          <VCol cols="12" sm="6"><VSelect v-model="form.taxKey" :items="taxItems" :label="t('billing.service.tax')" variant="outlined" density="comfortable" /></VCol>
          <VCol cols="12" sm="4"><VTextField v-model="form.unit" :label="t('billing.service.unit')" /></VCol>
          <VCol cols="12"><VCheckbox v-model="form.addToEveryEncounter" :label="t('billing.service.everyVisitLabel')" :hint="t('billing.service.everyVisitHint')" persistent-hint density="compact" /></VCol>
        </VRow>
        <div class="text-subtitle-2 mt-3">{{ t('billing.service.procedureTitle') }}</div>
        <p class="text-caption text-medium-emphasis mb-2">{{ t('billing.service.procedureHint') }}</p>
        <VRow dense>
          <VCol cols="6"><VTextField v-model="form.procedureSystem" :label="t('billing.service.procedureSystem')" /></VCol>
          <VCol cols="6"><VTextField v-model="form.procedureCode" :label="t('billing.service.procedureCode')" /></VCol>
        </VRow>
        <VSwitch v-if="editing" v-model="form.active" :label="t('billing.service.active')" color="primary" density="compact" hide-details />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!form.code.trim() || !form.name.trim()" :loading="busy" data-testid="service-save" @click="saveService">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="Boolean(priceFor)" max-width="480" @update:model-value="(v) => { if (!v) priceFor = null; }">
    <VCard v-if="priceFor">
      <VCardTitle class="text-wrap">{{ t('billing.price.title', { name: priceFor.name }) }}<div v-if="onPayerList" class="text-body-2 text-medium-emphasis">{{ t('billing.payer.onList', { list: priceList }) }}</div></VCardTitle>
      <VCardText>
        <VAlert v-if="priceError" type="error" variant="tonal" class="mb-4" :text="priceError" />
        <p v-if="priceFor.current !== null" class="text-body-2 mb-3">{{ t('billing.price.currentIs', { price: format(priceFor.current, cur, dec) }) }}</p>
        <BillingMoneyField v-model="price.amount" :currency="cur" :decimals="dec" :label="t('billing.price.newPrice')" autofocus testid="price-amount" />
        <VRadioGroup v-model="price.when" density="compact" class="mt-2">
          <VRadio value="now" :label="t('billing.price.fromNow')" />
          <VRadio value="date" :label="t('billing.price.fromDate')" />
        </VRadioGroup>
        <VTextField v-if="price.when === 'date'" v-model="price.date" type="date" :min="today" :label="t('billing.price.startsOn')" class="mb-2" />
        <VTextField v-model="price.note" :label="t('billing.price.note')" />
        <p class="text-caption text-medium-emphasis">{{ t('billing.price.noBackdating') }}</p>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="priceFor = null">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="price.amount === null || (price.when === 'date' && !price.date)" :loading="busy" data-testid="price-save" @click="savePrice">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="Boolean(history)" max-width="560" @update:model-value="(v) => { if (!v) history = null; }">
    <VCard v-if="history">
      <VCardTitle class="text-wrap">{{ t('billing.price.historyTitle', { name: history.name }) }}</VCardTitle>
      <VTable density="compact">
        <thead><tr><th>{{ t('billing.price.from') }}</th><th>{{ t('billing.price.to') }}</th><th class="text-right">{{ t('billing.price.amount') }}</th></tr></thead>
        <tbody>
          <tr v-for="r in history.rows" :key="r.id">
            <td>{{ fmt.dateTime(r.effectiveFrom) }}</td>
            <td>{{ r.effectiveTo ? fmt.dateTime(r.effectiveTo) : t('billing.price.open') }}</td>
            <td class="text-right">{{ format(r.priceMinor, r.currency, dec) }}<div v-if="r.note" class="text-caption text-medium-emphasis">{{ r.note }}</div></td>
          </tr>
          <tr v-if="!history.rows.length"><td colspan="3" class="text-medium-emphasis">{{ t('billing.price.noHistory') }}</td></tr>
        </tbody>
      </VTable>
      <VCardActions><VSpacer /><VBtn variant="text" @click="history = null">{{ t('actions.done') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
