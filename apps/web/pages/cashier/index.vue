<script setup lang="ts">
import { INVOICE_STATUS_COLOR, type InvoiceStatus } from '~/composables/useBilling';
import type { PatientSummary } from '~/composables/useClinical';

/** Cashier desk (UC-05): visits to bill today, open invoices, every invoice. */
const { t } = useI18n();
useHead({ title: t('nav.cashier') });
const auth = useAuth();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
const route = useRoute();
const tab = ref(typeof route.query.tab === 'string' ? route.query.tab : 'toBill');
watch(tab, (v) => { void navigateTo({ query: { tab: v } }, { replace: true }); });
const canCreate = computed(() => auth.can('billing.invoice.create'));

interface ToBill { id: string; startedAt: string; finalizedAt: string | null; patientId: string; mrn: string; patientName: string; practitionerName: string }
interface InvoiceListRow { id: string; number: string | null; status: InvoiceStatus; serviceDate: string; currency: string; currencyDecimals: number; totalMinor: number; paidMinor: number; balanceMinor: number; patientBalanceMinor: number; payerName: string | null; createdAt: string; patient: { id: string; mrn: string; displayName: string } }
const worklist = ref<{ date: string; toBill: ToBill[] } | null>(null);
const open = ref<InvoiceListRow[]>([]);
const all = ref<InvoiceListRow[]>([]);
const error = ref<string | null>(null);
const loading = ref(false);
async function load() {
  loading.value = true;
  error.value = null;
  try {
    if (tab.value === 'toBill' && canCreate.value) worklist.value = await apiCall('/v1/billing/worklist');
    if (tab.value === 'open') open.value = await apiCall('/v1/invoices', { query: { openOnly: 'true', limit: 100 } });
    if (tab.value === 'all') all.value = await apiCall('/v1/invoices', { query: { limit: 100 } });
  } catch (e) {
    error.value = describe(e);
  } finally {
    loading.value = false;
  }
}
watch(tab, load);
onMounted(() => {
  if (!canCreate.value && tab.value === 'toBill') tab.value = 'open';
  void load();
});

const creating = ref<string | null>(null);
async function bill(encounterId: string) {
  creating.value = encounterId;
  error.value = null;
  try {
    const r = await apiCall<{ id: string }>('/v1/invoices', { method: 'POST', body: { encounterId } });
    await navigateTo(`/invoices/${r.id}`);
  } catch (e) {
    error.value = describe(e);
  } finally {
    creating.value = null;
  }
}
const manualOpen = ref(false);
const manualPatient = ref<PatientSummary | null>(null);
async function createManual() {
  if (!manualPatient.value) return;
  creating.value = 'manual';
  try {
    const r = await apiCall<{ id: string }>('/v1/invoices', { method: 'POST', body: { patientId: manualPatient.value.id } });
    manualOpen.value = false;
    await navigateTo(`/invoices/${r.id}`);
  } catch (e) {
    error.value = describe(e);
  } finally {
    creating.value = null;
  }
}
const headers = computed(() => [
  { title: t('billing.invoice.number'), key: 'number' },
  { title: t('clinical.patient.name'), key: 'patient' },
  { title: t('billing.invoice.serviceDate'), key: 'serviceDate' },
  { title: t('billing.invoice.total'), key: 'totalMinor', align: 'end' as const },
  { title: t('billing.invoice.paid'), key: 'paidMinor', align: 'end' as const },
  { title: t('billing.invoice.balance'), key: 'balanceMinor', align: 'end' as const },
  { title: t('billing.invoice.status'), key: 'status' },
]);
const openRow = (_e: unknown, row: { item: InvoiceListRow }) => navigateTo(`/invoices/${row.item.id}`);
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.cashier') }}</h1>
    <VSpacer />
    <VBtn variant="tonal" prepend-icon="mdi-account-cash-outline" to="/cashier/receivables" data-testid="cashier-receivables">{{ t('nav.receivables') }}</VBtn>
    <VBtn v-if="auth.can('billing.closing')" variant="tonal" prepend-icon="mdi-cash-register" to="/cashier/closing" data-testid="cashier-closing">{{ t('billing.closing.title') }}</VBtn>
    <VBtn v-if="canCreate" color="primary" prepend-icon="mdi-file-document-plus-outline" data-testid="invoice-manual" @click="manualOpen = true">{{ t('billing.invoice.newManual') }}</VBtn>
  </div>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" @click:close="error = null" />
  <VTabs v-model="tab" color="primary" class="mb-3">
    <VTab v-if="canCreate" value="toBill">{{ t('billing.cashier.toBill') }}</VTab>
    <VTab value="open">{{ t('billing.cashier.open') }}</VTab>
    <VTab value="all">{{ t('billing.cashier.all') }}</VTab>
  </VTabs>

  <VCard v-if="tab === 'toBill'">
    <VCardText v-if="worklist" class="text-body-2 text-medium-emphasis pb-0">{{ t('billing.cashier.toBillIntro', { date: fmt.date(`${worklist.date}T12:00:00Z`) }) }}</VCardText>
    <VList v-if="worklist?.toBill.length" lines="two">
      <VListItem v-for="w in worklist.toBill" :key="w.id" :data-testid="`tobill-${w.mrn}`">
        <VListItemTitle><span class="font-weight-medium">{{ w.patientName }}</span> <span class="text-body-2 text-medium-emphasis">{{ w.mrn }}</span></VListItemTitle>
        <VListItemSubtitle>{{ w.practitionerName }} · {{ t('billing.cashier.signedAt', { time: w.finalizedAt ? fmt.time(w.finalizedAt) : '' }) }}</VListItemSubtitle>
        <template #append><VBtn color="primary" variant="flat" size="small" :loading="creating === w.id" :data-testid="`bill-${w.mrn}`" @click="bill(w.id)">{{ t('billing.cashier.createInvoice') }}</VBtn></template>
      </VListItem>
    </VList>
    <VCardText v-else-if="!loading" class="text-body-2 text-medium-emphasis">{{ t('billing.cashier.nothingToBill') }}</VCardText>
  </VCard>

  <VCard v-else>
    <VDataTable :headers="headers" :items="tab === 'open' ? open : all" item-value="id" :loading="loading" hover density="comfortable" :no-data-text="t('billing.cashier.noInvoices')" @click:row="openRow">
      <template #item.number="{ item }">
        <span v-if="item.number" class="font-weight-medium">{{ item.number }}</span>
        <span v-else class="text-medium-emphasis">{{ t('billing.invoice.draftNoNumber') }}</span>
      </template>
      <template #item.patient="{ item }">{{ item.patient.displayName }} <span class="text-caption text-medium-emphasis">{{ item.patient.mrn }}</span><VChip v-if="item.payerName" size="x-small" color="primary" variant="tonal" prepend-icon="mdi-shield-check-outline" class="ml-1">{{ item.payerName }}</VChip></template>
      <template #item.serviceDate="{ item }">{{ fmt.date(`${item.serviceDate}T12:00:00Z`) }}</template>
      <template #item.totalMinor="{ item }">{{ format(item.totalMinor, item.currency, item.currencyDecimals) }}</template>
      <template #item.paidMinor="{ item }">{{ format(item.paidMinor, item.currency, item.currencyDecimals) }}</template>
      <!-- What the patient still owes at the desk; a payer's part is followed under receivables. -->
      <template #item.balanceMinor="{ item }"><span :class="{ 'text-error font-weight-medium': item.patientBalanceMinor > 0 && item.status === 'finalized' }">{{ format(item.patientBalanceMinor, item.currency, item.currencyDecimals) }}</span></template>
      <template #item.status="{ item }"><VChip size="small" :color="INVOICE_STATUS_COLOR[item.status]" variant="tonal">{{ t(`billing.invoice.statuses.${item.status}`) }}</VChip></template>
    </VDataTable>
  </VCard>

  <VDialog v-model="manualOpen" max-width="560">
    <VCard>
      <VCardTitle>{{ t('billing.invoice.newManual') }}</VCardTitle>
      <VCardText>
        <p class="text-body-2 mb-3">{{ t('billing.invoice.newManualBody') }}</p>
        <ClinicalPatientSearchField v-model="manualPatient" autofocus />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="manualOpen = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!manualPatient" :loading="creating === 'manual'" @click="createManual">{{ t('billing.invoice.create') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
