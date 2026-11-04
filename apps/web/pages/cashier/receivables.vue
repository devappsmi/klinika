<script setup lang="ts">
import { CLAIM_STATUS_COLOR, type AgingKey, type ClaimRow, type ClaimStatus, type Receivables } from '~/composables/useBilling';

/**
 * Receivables (FR-BIL-017): what each payer and each patient still owes, by age since the
 * invoice was finalized, and the claims behind the payers' figures (FR-BIL-014).
 */
const { t } = useI18n();
useHead({ title: t('nav.receivables') });
const route = useRoute();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
const tab = ref(typeof route.query.tab === 'string' ? route.query.tab : 'payers');
watch(tab, (v) => { void navigateTo({ query: { ...route.query, tab: v } }, { replace: true }); });

const data = ref<Receivables | null>(null);
const claims = ref<ClaimRow[]>([]);
const error = ref<string | null>(null);
const loading = ref(false);
const payerId = ref<string | null>(typeof route.query.payer === 'string' ? route.query.payer : null);
const statuses = ref<ClaimStatus[]>(['open', 'submitted', 'partially_paid']);
const ALL_STATUSES: ClaimStatus[] = ['open', 'submitted', 'partially_paid', 'paid', 'written_off', 'void'];
async function load() {
  loading.value = true;
  error.value = null;
  try {
    if (tab.value === 'claims') claims.value = (await apiCall<{ claims: ClaimRow[] }>('/v1/billing/claims', { query: { payerId: payerId.value ?? undefined, status: statuses.value.join(',') || undefined, limit: 500 } })).claims;
    else data.value = await apiCall<Receivables>('/v1/billing/receivables');
  } catch (e) {
    error.value = describe(e);
  } finally {
    loading.value = false;
  }
}
watch([tab, payerId, statuses], load, { deep: true });
onMounted(load);

const money = (v: number) => (data.value ? format(v, data.value.currency, data.value.currencyDecimals) : '');
const bucketLabel = (b: AgingKey) => t(`billing.receivables.buckets.${b}`);
function showClaims(id: string) {
  payerId.value = id;
  tab.value = 'claims';
}
const { data: allPayers } = useApi<{ payers: { id: string; name: string }[] }>('/v1/billing/payers', { query: { all: 'true' } });
const payerItems = computed(() => [{ value: null, title: t('billing.receivables.allPayers') }, ...(allPayers.value?.payers ?? []).map((p) => ({ value: p.id, title: p.name }))]);
const claimHeaders = computed(() => [
  { title: t('billing.invoice.number'), key: 'invoice' },
  { title: t('billing.payer.payer'), key: 'payer' },
  { title: t('clinical.patient.name'), key: 'patient' },
  { title: t('billing.claim.amount'), key: 'amountMinor', align: 'end' as const },
  { title: t('billing.claim.outstanding'), key: 'outstandingMinor', align: 'end' as const },
  { title: t('billing.receivables.age'), key: 'ageDays', align: 'end' as const },
  { title: t('billing.invoice.status'), key: 'status' },
]);
const openClaim = (_e: unknown, row: { item: ClaimRow }) => navigateTo(`/invoices/${row.item.invoice.id}`);
const openInvoice = (_e: unknown, row: { item: { invoiceId: string } }) => navigateTo(`/invoices/${row.item.invoiceId}`);
const patientHeaders = computed(() => [
  { title: t('billing.invoice.number'), key: 'number' },
  { title: t('clinical.patient.name'), key: 'patient' },
  { title: t('billing.payer.guarantor'), key: 'payerName' },
  { title: t('billing.payer.patientBalance'), key: 'balanceMinor', align: 'end' as const },
  { title: t('billing.receivables.age'), key: 'ageDays', align: 'end' as const },
]);
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-2">
    <VBtn icon="mdi-arrow-left" variant="text" to="/cashier" :title="t('actions.back')" />
    <h1 class="text-h5">{{ t('nav.receivables') }}</h1>
    <VSpacer />
    <VBtn variant="text" prepend-icon="mdi-refresh" :loading="loading" @click="load">{{ t('actions.refresh') }}</VBtn>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('billing.receivables.intro') }}</p>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" @click:close="error = null" />

  <VRow v-if="data && tab !== 'claims'" class="mb-2">
    <VCol cols="12" sm="6"><VCard variant="tonal"><VCardText><div class="text-caption">{{ t('billing.receivables.payerTotal') }}</div><div class="text-h5" data-testid="receivables-payer-total">{{ money(data.payerTotalMinor) }}</div></VCardText></VCard></VCol>
    <VCol cols="12" sm="6"><VCard variant="tonal"><VCardText><div class="text-caption">{{ t('billing.receivables.patientTotal') }}</div><div class="text-h5" data-testid="receivables-patient-total">{{ money(data.patientTotalMinor) }}</div></VCardText></VCard></VCol>
  </VRow>

  <VTabs v-model="tab" color="primary" class="mb-3">
    <VTab value="payers">{{ t('billing.receivables.byPayer') }}</VTab>
    <VTab value="claims">{{ t('billing.receivables.claims') }}</VTab>
    <VTab value="patients">{{ t('billing.receivables.byPatient') }}</VTab>
  </VTabs>

  <VCard v-if="tab === 'payers'">
    <VTable density="comfortable" data-testid="receivables-payers">
      <thead>
        <tr>
          <th>{{ t('billing.payer.payer') }}</th>
          <th class="text-right">{{ t('billing.receivables.claimCount') }}</th>
          <th v-for="b in data?.buckets ?? []" :key="b" class="text-right">{{ bucketLabel(b) }}</th>
          <th class="text-right">{{ t('billing.claim.outstanding') }}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="p in data?.payers ?? []" :key="p.payer.id" :data-testid="`receivable-${p.payer.code}`">
          <td>{{ p.payer.name }}<div v-if="p.submittedMinor" class="text-caption text-medium-emphasis">{{ t('billing.receivables.submittedPart', { amount: money(p.submittedMinor) }) }}</div></td>
          <td class="text-right">{{ p.claims }}</td>
          <td v-for="b in data!.buckets" :key="b" class="text-right" :class="{ 'text-error': b === 'd90_plus' && p.aging[b] > 0 }">{{ p.aging[b] ? money(p.aging[b]) : '—' }}</td>
          <td class="text-right font-weight-medium">{{ money(p.outstandingMinor) }}</td>
          <td class="text-right"><VBtn size="small" variant="text" @click="showClaims(p.payer.id)">{{ t('billing.receivables.showClaims') }}</VBtn></td>
        </tr>
        <tr v-if="data && !data.payers.length"><td :colspan="4 + data.buckets.length" class="text-medium-emphasis">{{ t('billing.receivables.noPayerDebt') }}</td></tr>
      </tbody>
    </VTable>
  </VCard>

  <VCard v-else-if="tab === 'claims'">
    <VCardText class="d-flex flex-wrap ga-3">
      <VSelect v-model="payerId" :items="payerItems" :label="t('billing.payer.payer')" density="compact" hide-details style="max-width: 280px" />
      <VSelect v-model="statuses" :items="ALL_STATUSES.map((s) => ({ value: s, title: t(`billing.claim.statuses.${s}`) }))" :label="t('billing.invoice.status')" multiple chips closable-chips density="compact" hide-details style="min-width: 320px" />
    </VCardText>
    <VDataTable :headers="claimHeaders" :items="claims" item-value="id" :loading="loading" hover density="comfortable" :no-data-text="t('billing.receivables.noClaims')" data-testid="claims-table" @click:row="openClaim">
      <template #item.invoice="{ item }"><span class="font-weight-medium">{{ item.invoice.number }}</span><div class="text-caption text-medium-emphasis">{{ item.invoice.finalizedOn ? fmt.date(`${item.invoice.finalizedOn}T12:00:00Z`) : '' }}</div></template>
      <template #item.payer="{ item }">{{ item.payer.name }}<div class="text-caption text-medium-emphasis">{{ item.memberId }}</div></template>
      <template #item.patient="{ item }">{{ item.patient.displayName }} <span class="text-caption text-medium-emphasis">{{ item.patient.mrn }}</span></template>
      <template #item.amountMinor="{ item }">{{ format(item.amountMinor, item.invoice.currency, item.invoice.currencyDecimals) }}</template>
      <template #item.outstandingMinor="{ item }"><span :class="{ 'text-error font-weight-medium': item.outstandingMinor > 0 }">{{ format(item.outstandingMinor, item.invoice.currency, item.invoice.currencyDecimals) }}</span></template>
      <template #item.ageDays="{ item }">{{ t('billing.receivables.days', { n: item.ageDays }) }}</template>
      <template #item.status="{ item }"><VChip size="small" :color="CLAIM_STATUS_COLOR[item.status]" variant="tonal">{{ t(`billing.claim.statuses.${item.status}`) }}</VChip></template>
    </VDataTable>
  </VCard>

  <VCard v-else>
    <VCardText v-if="data" class="d-flex flex-wrap ga-4 text-body-2">
      <span v-for="b in data.buckets" :key="b">{{ bucketLabel(b) }}: <b>{{ money(data.patientAging[b]) }}</b></span>
      <span v-if="data.patients.length >= 500" class="text-medium-emphasis">{{ t('billing.receivables.oldestShown', { n: data.patients.length }) }}</span>
    </VCardText>
    <VDataTable :headers="patientHeaders" :items="data?.patients ?? []" item-value="invoiceId" :loading="loading" hover density="comfortable" :no-data-text="t('billing.receivables.noPatientDebt')" data-testid="receivables-patients" @click:row="openInvoice">
      <template #item.patient="{ item }">{{ item.patient.displayName }} <span class="text-caption text-medium-emphasis">{{ item.patient.mrn }}</span></template>
      <template #item.payerName="{ item }">{{ item.payerName ?? t('billing.payer.selfPay') }}</template>
      <template #item.balanceMinor="{ item }"><span class="text-error font-weight-medium">{{ money(item.balanceMinor) }}</span></template>
      <template #item.ageDays="{ item }">{{ t('billing.receivables.days', { n: item.ageDays }) }}</template>
    </VDataTable>
  </VCard>
</template>
