<script setup lang="ts">
/**
 * Cashier closing (FR-BIL-010, UAT-013): what the system expects per payment method from my
 * own payments since my last closing, what I counted, the difference. A closing is final.
 */
const { t } = useI18n();
useHead({ title: t('billing.closing.title') });
const auth = useAuth();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();

interface Preview {
  currency: string;
  currencyDecimals: number;
  periodStart: string | null;
  lastClosedAt: string | null;
  expected: Record<string, number>;
  payments: { id: string; kind: 'payment' | 'refund'; amountMinor: number; method: string; receiptNumber: string; receivedAt: string }[];
  count: number;
  methods: { key: string; label: string; countedInDrawer: boolean }[];
}
interface Closing { id: string; number: string; cashierName: string; closedAt: string; periodStart: string; periodEnd: string; currency: string; currencyDecimals: number; paymentCount: number; paymentsMinor: number; refundsMinor: number; expected: Record<string, number>; declared: Record<string, number>; difference: Record<string, number>; note: string | null }
const preview = ref<Preview | null>(null);
const history = ref<Closing[]>([]);
const declared = reactive<Record<string, number | null>>({});
const note = ref('');
const error = ref<string | null>(null);
const busy = ref(false);
const done = ref<Closing | null>(null);
async function load() {
  try {
    [preview.value, history.value] = await Promise.all([apiCall<Preview>('/v1/billing/closing/preview'), apiCall<Closing[]>('/v1/billing/closings', { query: { limit: 20 } })]);
    for (const k of Object.keys(declared)) delete declared[k];
    // Methods counted in the drawer start empty (count them); the others start at what the system expects (confirm them).
    for (const [m, v] of Object.entries(preview.value.expected)) declared[m] = preview.value.methods.find((x) => x.key === m)?.countedInDrawer ? null : v;
  } catch (e) {
    error.value = describe(e);
  }
}
onMounted(load);
const label = (k: string) => preview.value?.methods.find((m) => m.key === k)?.label ?? k;
const diff = (m: string) => (declared[m] === null || declared[m] === undefined || !preview.value ? null : declared[m]! - preview.value.expected[m]!);
const ready = computed(() => preview.value && preview.value.count > 0 && Object.keys(preview.value.expected).every((m) => declared[m] !== null && declared[m] !== undefined));
const money = (v: number | null | undefined, c?: { currency: string; currencyDecimals: number }) => format(v, (c ?? preview.value)?.currency ?? 'USD', (c ?? preview.value)?.currencyDecimals ?? 2);
async function close() {
  busy.value = true;
  error.value = null;
  try {
    done.value = await apiCall<Closing>('/v1/billing/closings', { method: 'POST', body: { declared: { ...declared }, note: note.value || null } });
    note.value = '';
    await load();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <VBtn icon="mdi-arrow-left" variant="text" to="/cashier" :title="t('actions.back')" />
    <h1 class="text-h5">{{ t('billing.closing.title') }}</h1>
  </div>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
  <VAlert v-if="done" type="success" variant="tonal" class="mb-4" :text="t('billing.closing.doneMsg', { number: done.number })">
    <template #append><VBtn size="small" variant="text" prepend-icon="mdi-printer" :href="`/print/closing/${done.id}`" target="_blank">{{ t('clinical.print.print') }}</VBtn></template>
  </VAlert>

  <VRow>
    <VCol cols="12" md="7">
      <VCard v-if="preview">
        <VCardTitle class="text-subtitle-1">{{ t('billing.closing.current') }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 text-medium-emphasis mb-3">
            {{ preview.count ? t('billing.closing.since', { n: preview.count, time: preview.periodStart ? fmt.dateTime(preview.periodStart) : '' }) : t('billing.closing.nothing') }}
          </p>
          <VTable v-if="preview.count" density="comfortable">
            <thead><tr><th>{{ t('billing.closing.method') }}</th><th class="text-right">{{ t('billing.closing.expected') }}</th><th style="width: 220px">{{ t('billing.closing.declared') }}</th><th class="text-right">{{ t('billing.closing.difference') }}</th></tr></thead>
            <tbody>
              <tr v-for="(v, m) in preview.expected" :key="m">
                <td>{{ label(String(m)) }}</td>
                <td class="text-right">{{ money(v) }}</td>
                <td><BillingMoneyField :model-value="declared[String(m)] ?? null" :currency="preview.currency" :decimals="preview.currencyDecimals" :label="t('billing.closing.counted')" :testid="`declared-${m}`" @update:model-value="(v: number | null) => (declared[String(m)] = v)" /></td>
                <td class="text-right" :class="{ 'text-error': (diff(String(m)) ?? 0) < 0, 'text-warning': (diff(String(m)) ?? 0) > 0 }">{{ diff(String(m)) === null ? '' : money(diff(String(m))) }}</td>
              </tr>
            </tbody>
          </VTable>
          <VTextarea v-if="preview.count" v-model="note" :label="t('billing.closing.note')" rows="2" auto-grow class="mt-3" />
        </VCardText>
        <VCardActions v-if="preview.count && auth.can('billing.closing')">
          <VSpacer />
          <VBtn color="primary" variant="flat" :disabled="!ready" :loading="busy" data-testid="closing-submit" @click="close">{{ t('billing.closing.close') }}</VBtn>
        </VCardActions>
      </VCard>
    </VCol>
    <VCol cols="12" md="5">
      <VCard>
        <VCardTitle class="text-subtitle-1">{{ t('billing.closing.history') }}</VCardTitle>
        <VList v-if="history.length" density="compact" lines="two">
          <VListItem v-for="c in history" :key="c.id" :href="`/print/closing/${c.id}`" target="_blank">
            <VListItemTitle>{{ c.number }} · {{ money(c.paymentsMinor - c.refundsMinor, c) }}</VListItemTitle>
            <VListItemSubtitle>{{ fmt.dateTime(c.closedAt) }} · {{ c.cashierName }}<template v-if="Object.values(c.difference).some((d) => d !== 0)"> · {{ t('billing.closing.withDifference') }}</template></VListItemSubtitle>
          </VListItem>
        </VList>
        <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('billing.closing.noHistory') }}</VCardText>
      </VCard>
    </VCol>
  </VRow>
</template>
