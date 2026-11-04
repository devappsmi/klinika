<script setup lang="ts">
import { usePaper, type DocumentHeader, type ReceiptTemplate } from '~/composables/useDocumentTemplates';
import type { ClinicIdentity } from '~/composables/usePrint';

/**
 * FR-BIL-008: receipt with its own unique number — for a payment, a deposit or a refund — on the
 * clinic's letterhead, with the options of its template (FR-ADM-011): cashier, reference, a
 * footer, the paper (A4, A5 or an 80 mm receipt printer).
 */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
interface Receipt {
  payment: { id: string; kind: 'payment' | 'refund'; party: 'patient' | 'payer'; amountMinor: number; currency: string; method: string; reference: string | null; reason: string | null; receiptNumber: string; receivedAt: string; receivedByName: string; authorizedByName: string | null };
  refundOfReceipt: string | null;
  invoice: { number: string | null; status: string; totalMinor: number; currency: string; currencyDecimals: number; serviceDate: string };
  paidAfterMinor: number;
  /** The paying party's part of the invoice, and what is left of it after this receipt. */
  portionMinor: number;
  balanceAfterMinor: number | null;
  payer: { name: string; code: string } | null;
  patient: { mrn: string; displayName: string } | null;
  template: { header: DocumentHeader; document: ReceiptTemplate };
  clinic: { name: string; legalName: string | null; address: Record<string, string | null> | null; phone: string | null; email: string | null; taxIdentifier: string | null; taxIdentifierLabel: string | null };
  site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null;
}
const { data, error } = useApi<Receipt>(`/v1/payments/${String(route.params.id)}/receipt`);
const { data: options } = useApi<{ methods: { key: string; label: string }[] }>('/v1/billing/options');
useHead({ title: () => data.value?.payment.receiptNumber ?? t('billing.print.receipt') });
const money = (v: number | null) => (data.value ? format(v, data.value.invoice.currency, data.value.invoice.currencyDecimals) : '');
const methodLabel = (k: string) => options.value?.methods.find((m) => m.key === k)?.label ?? k;
const doc = computed(() => data.value?.template.document);
usePaper(computed(() => doc.value?.paper));
const clinic = computed<ClinicIdentity | null>(() => (data.value ? { ...data.value.clinic, address: data.value.clinic.address, facilityIdentifier: data.value.clinic.taxIdentifier, facilityIdentifierLabel: data.value.clinic.taxIdentifierLabel } : null));
const kindTitle = computed(() => (!data.value ? '' : data.value.payment.kind === 'refund' ? t('billing.print.refundReceipt') : data.value.invoice.status === 'draft' ? t('billing.print.depositReceipt') : doc.value?.title || t('billing.print.receipt')));
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" class="receipt" data-testid="print-receipt">
    <PrintHeader :clinic="clinic!" :site="data.site" :header="data.template.header" :title="kindTitle" />
    <table>
      <tbody>
        <tr><th>{{ t('billing.print.receiptNo') }}</th><td>{{ data.payment.receiptNumber }}</td></tr>
        <tr><th>{{ t('billing.print.date') }}</th><td>{{ fmt.dateTime(data.payment.receivedAt) }}</td></tr>
        <tr v-if="data.payer"><th>{{ t('billing.print.paidBy') }}</th><td>{{ data.payer.name }}</td></tr>
        <tr v-if="data.patient"><th>{{ t('clinical.print.patient') }}</th><td>{{ data.patient.displayName }} ({{ data.patient.mrn }})</td></tr>
        <tr><th>{{ t('billing.print.invoice') }}</th><td>{{ data.invoice.number ?? t('billing.invoice.draftNoNumber') }}</td></tr>
        <tr v-if="data.refundOfReceipt"><th>{{ t('billing.print.refundOf') }}</th><td>{{ data.refundOfReceipt }}</td></tr>
        <tr><th>{{ t('billing.print.method') }}</th><td>{{ methodLabel(data.payment.method) }}<template v-if="data.payment.reference && doc?.showReference !== false"> · {{ data.payment.reference }}</template></td></tr>
        <tr v-if="data.payment.reason"><th>{{ t('clinical.reason') }}</th><td>{{ data.payment.reason }}</td></tr>
      </tbody>
    </table>
    <div class="rule" />
    <div class="d-flex text-h6"><span>{{ data.payment.kind === 'refund' ? t('billing.print.refunded') : t('billing.print.received') }}</span><VSpacer /><span>{{ money(data.payment.amountMinor) }}</span></div>
    <table class="mt-2">
      <tbody>
        <tr><td>{{ t('billing.invoice.total') }}</td><td class="num">{{ money(data.invoice.totalMinor) }}</td></tr>
        <tr v-if="data.portionMinor !== data.invoice.totalMinor"><td>{{ data.payment.party === 'payer' ? t('billing.payer.payerPart') : t('billing.payer.patientPart') }}</td><td class="num">{{ money(data.portionMinor) }}</td></tr>
        <tr><td>{{ t('billing.print.paidSoFar') }}</td><td class="num">{{ money(data.paidAfterMinor) }}</td></tr>
        <tr v-if="data.balanceAfterMinor !== null"><td>{{ t('billing.invoice.balance') }}</td><td class="num">{{ money(data.balanceAfterMinor) }}</td></tr>
      </tbody>
    </table>
    <div class="rule mt-6" />
    <div v-if="doc?.showCashier !== false" class="muted text-center" data-testid="print-cashier">{{ t('billing.print.cashier', { name: data.payment.receivedByName }) }}</div>
    <div v-if="data.payment.authorizedByName" class="muted text-center">{{ t('billing.print.authorizedBy', { name: data.payment.authorizedByName }) }}</div>
    <p v-if="doc?.footer" class="print-footer" data-testid="print-footer">{{ doc.footer }}</p>
  </article>
</template>

<style scoped>
.receipt { max-width: 120mm; margin: 0 auto; }
:global(.paper-80mm) .receipt { max-width: none; }
.num { text-align: right !important; }
</style>
