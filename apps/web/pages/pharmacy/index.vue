<script setup lang="ts">
import { DISPENSE_STATUS_COLOR, type AdjustmentRow, type AdjustmentView, type Alerts, type PharmacySettings, type ReceiptRow, type ReceiptView, type StockOverview, type WorklistDone, type WorklistOpen } from '~/composables/usePharmacy';

/** Pharmacy desk (UC-04): prescriptions to dispense, today's dispensings, stock, receipts, adjustments. */
const { t } = useI18n();
useHead({ title: t('nav.pharmacy') });
const auth = useAuth();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = usePharmacyErrors();
const route = useRoute();
const TABS = ['worklist', 'done', 'stock', 'receipts', 'adjustments'] as const;
type Tab = (typeof TABS)[number];
const tab = ref<Tab>(TABS.includes(route.query.tab as Tab) ? (route.query.tab as Tab) : 'worklist');
const filter = ref<'all' | 'in_stock' | 'low' | 'near_expiry' | 'expired'>(['all', 'in_stock', 'low', 'near_expiry', 'expired'].includes(String(route.query.filter)) ? (route.query.filter as 'all') : 'all');
const q = ref('');
watch([tab, filter], ([v, f]) => { void navigateTo({ query: { tab: v, ...(v === 'stock' && f !== 'all' ? { filter: f } : {}) } }, { replace: true }); });
const canStock = computed(() => auth.can('pharmacy.stock'));

const { data: settings } = useApi<PharmacySettings>('/v1/pharmacy/settings');
const { data: alerts, refresh: refreshAlerts } = useApi<Alerts>('/v1/pharmacy/alerts');
const open = ref<WorklistOpen | null>(null);
const done = ref<WorklistDone | null>(null);
const doneDate = ref('');
const stock = ref<StockOverview | null>(null);
const receipts = ref<ReceiptRow[]>([]);
const adjustments = ref<AdjustmentRow[]>([]);
const error = ref<string | null>(null);
const loading = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | undefined;

async function load() {
  loading.value = true;
  error.value = null;
  try {
    if (tab.value === 'worklist') open.value = await apiCall('/v1/pharmacy/worklist', { query: { view: 'open' } });
    if (tab.value === 'done') done.value = await apiCall('/v1/pharmacy/worklist', { query: { view: 'done', date: doneDate.value || undefined } });
    if (tab.value === 'stock') stock.value = await apiCall('/v1/pharmacy/stock', { query: { filter: filter.value, q: q.value.trim() || undefined } });
    if (tab.value === 'receipts') receipts.value = await apiCall('/v1/pharmacy/receipts', { query: { limit: 100 } });
    if (tab.value === 'adjustments') adjustments.value = await apiCall('/v1/pharmacy/adjustments', { query: { limit: 100 } });
  } catch (e) {
    error.value = describe(e);
  } finally {
    loading.value = false;
  }
}
watch([tab, filter, doneDate], load);
watch(q, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(load, 300);
});
onMounted(load);
// The worklist fills as doctors sign prescriptions: refresh it while it is on screen.
const timer = setInterval(() => {
  if (tab.value === 'worklist' && document.visibilityState === 'visible' && !loading.value) void load();
}, 30_000);
onBeforeUnmount(() => clearInterval(timer));

function showStock(f: typeof filter.value) {
  filter.value = f;
  tab.value = 'stock';
}

// ---- receive goods ----
const receiving = ref(false);
const posted = ref<string | null>(null);
async function onReceived(r: ReceiptView) {
  posted.value = t('pharmacy.receipt.posted', { number: r.number, lines: r.lines.length });
  await Promise.all([load(), refreshAlerts()]);
}

// ---- document details ----
const receiptView = ref<ReceiptView | null>(null);
const adjustmentView = ref<AdjustmentView | null>(null);
async function openReceipt(_e: unknown, row: { item: ReceiptRow }) {
  try {
    receiptView.value = await apiCall(`/v1/pharmacy/receipts/${row.item.id}`);
  } catch (e) {
    error.value = describe(e);
  }
}
async function openAdjustment(_e: unknown, row: { item: AdjustmentRow }) {
  try {
    adjustmentView.value = await apiCall(`/v1/pharmacy/adjustments/${row.item.id}`);
  } catch (e) {
    error.value = describe(e);
  }
}

const stockHeaders = computed(() => [
  { title: t('pharmacy.item'), key: 'name' },
  { title: t('pharmacy.stock.usable'), key: 'usable', align: 'end' as const },
  { title: t('pharmacy.stock.expired'), key: 'expired', align: 'end' as const },
  { title: t('pharmacy.stock.minStock'), key: 'minStock', align: 'end' as const },
  { title: t('pharmacy.stock.nearestExpiry'), key: 'nearestExpiry' },
  { title: '', key: 'flags', sortable: false },
]);
const receiptHeaders = computed(() => [
  { title: t('pharmacy.receipt.number'), key: 'number' },
  { title: t('pharmacy.receipt.receivedOn'), key: 'receivedOn' },
  { title: t('pharmacy.receipt.supplier'), key: 'supplierName' },
  { title: t('pharmacy.receipt.lineCount'), key: 'lineCount', align: 'end' as const },
  { title: t('pharmacy.receipt.cost'), key: 'totalCostMinor', align: 'end' as const },
  { title: t('pharmacy.by'), key: 'createdByName' },
]);
const adjustmentHeaders = computed(() => [
  { title: t('pharmacy.adjust.number'), key: 'number' },
  { title: t('pharmacy.adjust.kind'), key: 'kind' },
  { title: t('pharmacy.adjust.reason'), key: 'reason' },
  { title: t('pharmacy.when'), key: 'createdAt' },
  { title: t('pharmacy.by'), key: 'createdByName' },
]);
const openStock = (_e: unknown, row: { item: { medicationId: string } }) => navigateTo(`/pharmacy/stock/${row.item.medicationId}`);
const day = (d: string) => fmt.value.date(`${d}T12:00:00Z`);
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.pharmacy') }}</h1>
    <VSpacer />
    <VBtn variant="text" prepend-icon="mdi-refresh" :loading="loading" data-testid="pharmacy-refresh" @click="() => { void load(); void refreshAlerts(); }">{{ t('actions.refresh') }}</VBtn>
    <VBtn v-if="canStock && settings" color="primary" prepend-icon="mdi-truck-delivery-outline" data-testid="receive-goods" @click="receiving = true">{{ t('pharmacy.receipt.new') }}</VBtn>
  </div>

  <div v-if="alerts" class="d-flex flex-wrap ga-2 mb-4" data-testid="pharmacy-alerts">
    <VChip :color="alerts.low.length ? 'warning' : undefined" variant="tonal" prepend-icon="mdi-package-down" data-testid="alert-low" @click="showStock('low')">{{ t('pharmacy.alerts.low', { n: alerts.low.length }) }}</VChip>
    <VChip :color="alerts.nearExpiry.length ? 'warning' : undefined" variant="tonal" prepend-icon="mdi-calendar-alert" data-testid="alert-near" @click="showStock('near_expiry')">{{ t('pharmacy.alerts.nearExpiry', { n: alerts.nearExpiry.length, days: alerts.nearExpiryDays }) }}</VChip>
    <VChip :color="alerts.expired.length ? 'error' : undefined" variant="tonal" prepend-icon="mdi-calendar-remove" data-testid="alert-expired" @click="showStock('expired')">{{ t('pharmacy.alerts.expired', { n: alerts.expired.length }) }}</VChip>
  </div>

  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" @click:close="error = null" />
  <VAlert v-if="posted" type="success" variant="tonal" class="mb-4" closable :text="posted" data-testid="receipt-posted" @click:close="posted = null" />

  <VTabs v-model="tab" color="primary" class="mb-3" show-arrows>
    <VTab value="worklist" data-testid="tab-worklist">{{ t('pharmacy.tabs.worklist') }}</VTab>
    <VTab value="done" data-testid="tab-done">{{ t('pharmacy.tabs.done') }}</VTab>
    <VTab value="stock" data-testid="tab-stock">{{ t('pharmacy.tabs.stock') }}</VTab>
    <VTab value="receipts" data-testid="tab-receipts">{{ t('pharmacy.tabs.receipts') }}</VTab>
    <VTab value="adjustments" data-testid="tab-adjustments">{{ t('pharmacy.tabs.adjustments') }}</VTab>
  </VTabs>

  <VCard v-if="tab === 'worklist'">
    <VCardText class="text-body-2 text-medium-emphasis pb-0">{{ t('pharmacy.worklist.intro') }}</VCardText>
    <VList v-if="open?.prescriptions.length" lines="two">
      <VListItem v-for="p in open.prescriptions" :key="p.id" :to="`/pharmacy/prescriptions/${p.id}`" :data-testid="`rx-${p.number}`">
        <VListItemTitle>
          <span class="font-weight-medium">{{ p.patient.displayName }}</span> <span class="text-body-2 text-medium-emphasis">{{ p.patient.mrn }}</span>
          <VChip size="x-small" class="ml-2" :color="DISPENSE_STATUS_COLOR[p.dispenseStatus]" variant="tonal">{{ t(`pharmacy.status.${p.dispenseStatus}`) }}</VChip>
        </VListItemTitle>
        <VListItemSubtitle>{{ p.number }} · {{ p.prescriberName }} · {{ fmt.dateTime(p.finalizedAt) }} · {{ t('pharmacy.worklist.items', { n: p.itemCount }) }}</VListItemSubtitle>
        <template #append><VBtn color="primary" variant="flat" size="small" :to="`/pharmacy/prescriptions/${p.id}`">{{ t('pharmacy.dispense.open') }}</VBtn></template>
      </VListItem>
    </VList>
    <VCardText v-else-if="!loading" class="text-body-2 text-medium-emphasis">{{ t('pharmacy.worklist.empty') }}</VCardText>
  </VCard>

  <VCard v-else-if="tab === 'done'">
    <VCardText class="d-flex flex-wrap align-center ga-3 pb-0">
      <span class="text-body-2 text-medium-emphasis">{{ t('pharmacy.done.intro', { date: done ? day(done.date) : '' }) }}</span>
      <VSpacer />
      <VTextField v-model="doneDate" type="date" density="compact" hide-details :label="t('pharmacy.done.date')" style="max-width: 200px" />
    </VCardText>
    <VList v-if="done?.dispenses.length" lines="two">
      <VListItem v-for="d in done.dispenses" :key="d.id" :data-testid="`dsp-${d.number}`">
        <VListItemTitle>
          <span class="font-weight-medium">{{ d.patient.displayName }}</span> <span class="text-body-2 text-medium-emphasis">{{ d.patient.mrn }}</span>
          <VChip v-if="d.closesRemainder" size="x-small" class="ml-2" color="secondary" variant="tonal">{{ t('pharmacy.dispense.restClosed') }}</VChip>
        </VListItemTitle>
        <VListItemSubtitle>{{ d.number }} · {{ d.prescriptionNumber }} · {{ fmt.time(d.at) }} · {{ d.dispensedByName }} · {{ t('pharmacy.done.lines', { n: d.lineCount }) }}</VListItemSubtitle>
        <template #append>
          <VBtn size="small" variant="text" :to="`/pharmacy/prescriptions/${d.prescriptionId}`">{{ t('pharmacy.done.openRx') }}</VBtn>
          <VBtn v-if="d.lineCount" size="small" variant="text" prepend-icon="mdi-label-outline" :href="`/print/label/${d.id}`" target="_blank">{{ t('pharmacy.label.print') }}</VBtn>
        </template>
      </VListItem>
    </VList>
    <VCardText v-else-if="!loading" class="text-body-2 text-medium-emphasis">{{ t('pharmacy.done.empty') }}</VCardText>
  </VCard>

  <VCard v-else-if="tab === 'stock'">
    <VCardText class="d-flex flex-wrap ga-3 align-center">
      <VTextField v-model="q" :label="t('pharmacy.stock.search')" prepend-inner-icon="mdi-magnify" hide-details clearable density="compact" style="max-width: 360px" data-testid="stock-search" />
      <VSelect v-model="filter" :items="(['all', 'in_stock', 'low', 'near_expiry', 'expired'] as const).map((v) => ({ value: v, title: t(`pharmacy.stock.filter.${v}`) }))" density="compact" hide-details style="max-width: 240px" data-testid="stock-filter" />
    </VCardText>
    <VDataTable :headers="stockHeaders" :items="stock?.items ?? []" item-value="medicationId" :loading="loading" hover density="comfortable" :no-data-text="t('pharmacy.stock.empty')" @click:row="openStock">
      <template #item.name="{ item }">
        <span class="font-weight-medium" :class="{ 'text-disabled': !item.active }">{{ item.name }}</span> <span class="text-body-2">{{ item.strength }}</span>
        <div class="text-caption text-medium-emphasis">{{ [item.form, item.dispenseUnit !== item.form ? item.dispenseUnit : null].filter(Boolean).join(' · ') }}<template v-if="item.itemType === 'consumable'"> · {{ t('pharmacy.itemType.consumable') }}</template></div>
      </template>
      <template #item.usable="{ item }"><span class="text-no-wrap" :data-testid="`usable-${item.medicationId}`">{{ fmt.number(item.usable) }}</span></template>
      <template #item.expired="{ item }"><span :class="{ 'text-error': item.expired > 0 }">{{ item.expired ? fmt.number(item.expired) : '' }}</span></template>
      <template #item.minStock="{ item }">{{ item.minStock === null ? '' : fmt.number(item.minStock) }}</template>
      <template #item.nearestExpiry="{ item }"><span class="text-no-wrap">{{ item.nearestExpiry ? day(item.nearestExpiry) : '' }}</span></template>
      <template #item.flags="{ item }">
        <div class="d-flex flex-wrap ga-1">
          <VChip v-if="item.low" size="x-small" color="warning" variant="tonal">{{ t('pharmacy.stock.lowChip') }}</VChip>
          <VChip v-if="item.nearExpiry" size="x-small" color="warning" variant="tonal">{{ t('pharmacy.stock.nearChip') }}</VChip>
          <VChip v-if="item.expired > 0" size="x-small" color="error" variant="tonal">{{ t('pharmacy.stock.expiredChip') }}</VChip>
        </div>
      </template>
    </VDataTable>
  </VCard>

  <VCard v-else-if="tab === 'receipts'">
    <VDataTable :headers="receiptHeaders" :items="receipts" item-value="id" :loading="loading" hover density="comfortable" :no-data-text="t('pharmacy.receipt.empty')" @click:row="openReceipt">
      <template #item.receivedOn="{ item }"><span class="text-no-wrap">{{ day(item.receivedOn) }}</span></template>
      <template #item.supplierName="{ item }">{{ item.supplierName }} <span v-if="item.supplierRef" class="text-caption text-medium-emphasis">{{ item.supplierRef }}</span></template>
      <template #item.totalCostMinor="{ item }"><span class="text-no-wrap">{{ format(item.totalCostMinor, item.currency, item.currencyDecimals) }}</span></template>
    </VDataTable>
  </VCard>

  <VCard v-else>
    <VDataTable :headers="adjustmentHeaders" :items="adjustments" item-value="id" :loading="loading" hover density="comfortable" :no-data-text="t('pharmacy.adjust.empty')" @click:row="openAdjustment">
      <template #item.kind="{ item }"><VChip size="x-small" variant="tonal">{{ t(`pharmacy.adjust.kinds.${item.kind}`) }}</VChip></template>
      <template #item.createdAt="{ item }"><span class="text-no-wrap">{{ fmt.dateTime(item.createdAt) }}</span></template>
    </VDataTable>
  </VCard>

  <PharmacyReceiptDialog v-if="settings" v-model="receiving" :currency="settings.currency" :decimals="settings.currencyDecimals" :today="settings.today" @posted="onReceived" />

  <VDialog :model-value="!!receiptView" max-width="820" @update:model-value="(v: boolean) => { if (!v) receiptView = null; }">
    <VCard v-if="receiptView">
      <VCardTitle>{{ receiptView.number }} · {{ receiptView.supplierName }}</VCardTitle>
      <VCardSubtitle>{{ day(receiptView.receivedOn) }}<template v-if="receiptView.supplierRef"> · {{ receiptView.supplierRef }}</template> · {{ receiptView.createdByName }}</VCardSubtitle>
      <VCardText>
        <VTable density="compact">
          <thead><tr><th>{{ t('pharmacy.item') }}</th><th>{{ t('pharmacy.batch.no') }}</th><th>{{ t('pharmacy.batch.expiry') }}</th><th class="text-end">{{ t('pharmacy.qty') }}</th><th class="text-end">{{ t('pharmacy.receipt.lineCost') }}</th></tr></thead>
          <tbody>
            <tr v-for="l in receiptView.lines" :key="l.id">
              <td>{{ l.name }} {{ l.strength }}</td><td>{{ l.batchNo }}</td><td>{{ day(l.expiryDate) }}</td>
              <td class="text-end">{{ fmt.number(l.quantity) }} {{ l.dispenseUnit }}</td><td class="text-end">{{ format(l.totalCostMinor, receiptView.currency, receiptView.currencyDecimals) }}</td>
            </tr>
          </tbody>
        </VTable>
        <p v-if="receiptView.note" class="text-body-2 mt-3">{{ receiptView.note }}</p>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="receiptView = null">{{ t('actions.close') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="!!adjustmentView" max-width="820" @update:model-value="(v: boolean) => { if (!v) adjustmentView = null; }">
    <VCard v-if="adjustmentView">
      <VCardTitle>{{ adjustmentView.number }} · {{ t(`pharmacy.adjust.kinds.${adjustmentView.kind}`) }}</VCardTitle>
      <VCardSubtitle>{{ fmt.dateTime(adjustmentView.createdAt) }} · {{ adjustmentView.createdByName }} · {{ adjustmentView.reason }}</VCardSubtitle>
      <VCardText>
        <VTable density="compact">
          <thead><tr><th>{{ t('pharmacy.item') }}</th><th>{{ t('pharmacy.batch.no') }}</th><th class="text-end">{{ t('pharmacy.batch.system') }}</th><th v-if="adjustmentView.kind === 'opname'" class="text-end">{{ t('pharmacy.adjust.counted') }}</th><th class="text-end">{{ t('pharmacy.adjust.change') }}</th></tr></thead>
          <tbody>
            <tr v-for="l in adjustmentView.lines" :key="l.id">
              <td>{{ l.name }} {{ l.strength }}</td><td>{{ l.batchNo }}</td><td class="text-end">{{ fmt.number(l.systemQuantity) }}</td>
              <td v-if="adjustmentView.kind === 'opname'" class="text-end">{{ l.countedQuantity === null ? '' : fmt.number(l.countedQuantity) }}</td>
              <td class="text-end" :class="{ 'text-error': l.quantity < 0, 'text-success': l.quantity > 0 }">{{ l.quantity > 0 ? '+' : '' }}{{ fmt.number(l.quantity) }}</td>
            </tr>
          </tbody>
        </VTable>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="adjustmentView = null">{{ t('actions.close') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
</template>
