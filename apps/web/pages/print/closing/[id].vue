<script setup lang="ts">
import type { ClinicIdentity } from '~/composables/usePrint';
import { useDocumentTemplates } from '~/composables/useDocumentTemplates';

/** FR-BIL-010: the cashier closing report — expected, declared and difference per method. */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
interface Closing {
  number: string; cashierName: string; closedAt: string; periodStart: string; periodEnd: string; currency: string; currencyDecimals: number;
  paymentCount: number; paymentsMinor: number; refundsMinor: number; expected: Record<string, number>; declared: Record<string, number>; difference: Record<string, number>; note: string | null;
  clinic: ClinicIdentity;
  siteId: string;
  site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null;
  payments: { id: string; kind: string; amountMinor: number; method: string; receiptNumber: string; receivedAt: string }[];
}
const { data, error } = useApi<Closing>(`/v1/billing/closings/${String(route.params.id)}`);
const { data: options } = useApi<{ methods: { key: string; label: string }[] }>('/v1/billing/options');
useHead({ title: () => data.value?.number ?? t('billing.closing.title') });
const templates = useDocumentTemplates(computed(() => data.value?.siteId));
const money = (v: number) => (data.value ? format(v, data.value.currency, data.value.currencyDecimals) : '');
const methodLabel = (k: string) => options.value?.methods.find((m) => m.key === k)?.label ?? k;
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" data-testid="print-closing">
    <PrintHeader :clinic="data.clinic" :site="data.site" :header="templates?.header" :title="`${t('billing.print.closing')} ${data.number}`" :lines="[data.cashierName, `${fmt.dateTime(data.periodStart)} – ${fmt.dateTime(data.periodEnd)}`]" />
    <table>
      <thead><tr><th>{{ t('billing.closing.method') }}</th><th class="num">{{ t('billing.closing.expected') }}</th><th class="num">{{ t('billing.closing.declared') }}</th><th class="num">{{ t('billing.closing.difference') }}</th></tr></thead>
      <tbody>
        <tr v-for="(v, m) in data.expected" :key="m"><td>{{ methodLabel(String(m)) }}</td><td class="num">{{ money(v) }}</td><td class="num">{{ money(data.declared[m] ?? 0) }}</td><td class="num">{{ money(data.difference[m] ?? 0) }}</td></tr>
      </tbody>
    </table>
    <p class="mt-3">{{ t('billing.print.closingTotals', { n: data.paymentCount, payments: money(data.paymentsMinor), refunds: money(data.refundsMinor) }) }}</p>
    <p v-if="data.note"><span class="muted">{{ t('billing.closing.note') }}:</span> {{ data.note }}</p>
    <h2>{{ t('billing.payment.history') }}</h2>
    <table>
      <tbody>
        <tr v-for="p in data.payments" :key="p.id"><td>{{ fmt.dateTime(p.receivedAt) }}</td><td>{{ p.receiptNumber }}</td><td>{{ methodLabel(p.method) }}</td><td class="num">{{ p.kind === 'refund' ? '−' : '' }}{{ money(p.amountMinor) }}</td></tr>
      </tbody>
    </table>
    <div class="rule mt-8" />
    <div class="d-flex justify-space-between"><span>{{ t('billing.print.signCashier') }}</span><span>{{ t('billing.print.signSupervisor') }}</span></div>
  </article>
</template>

<style scoped>
.num { text-align: right !important; }
</style>
