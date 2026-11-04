<script setup lang="ts">
import { addressLine, type ClinicIdentity } from '~/composables/usePrint';
import { usePaper, type DocumentHeader, type InvoiceTemplate } from '~/composables/useDocumentTemplates';
import { taxLineLabel, type InvoiceView } from '~/composables/useBilling';

/**
 * FR-BIL-004/005: printable invoice — clinic identity, itemization, tax shown, payments, balance —
 * with the options of the clinic's template (FR-ADM-011): the patient's address, the tax
 * breakdown, payment instructions, a footer, the paper.
 */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
type Printable = InvoiceView & { template: { header: DocumentHeader; document: InvoiceTemplate }; patientAddress: Record<string, string | null> | null; clinic: Omit<ClinicIdentity, 'facilityIdentifier' | 'facilityIdentifierLabel'> & { taxIdentifier: string | null; taxIdentifierLabel: string | null }; site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null };
const { data, error } = useApi<Printable>(`/v1/invoices/${String(route.params.id)}/print`);
useHead({ title: () => data.value?.invoice.number ?? t('billing.invoice.title') });
const doc = computed(() => data.value?.template.document);
usePaper(computed(() => doc.value?.paper));
const clinic = computed<ClinicIdentity | null>(() => (data.value ? { ...data.value.clinic, facilityIdentifier: data.value.clinic.taxIdentifier, facilityIdentifierLabel: data.value.clinic.taxIdentifierLabel } : null));
const { data: options } = useApi<{ methods: { key: string; label: string }[] }>('/v1/billing/options');
const methodLabel = (k: string) => options.value?.methods.find((m) => m.key === k)?.label ?? k;
const money = (v: number | null) => (data.value ? format(v, data.value.invoice.currency, data.value.invoice.currencyDecimals) : '');
const pct = (bp: number) => `${(bp / 100).toLocaleString()}%`;
/** Billed to a guarantor: the patient's and the payer's parts are printed apart (FR-BIL-014). */
const split = computed(() => Boolean(data.value?.guarantor) || (data.value?.payerPortionMinor ?? 0) > 0);
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" data-testid="print-invoice">
    <PrintHeader :clinic="clinic!" :site="data.site" :header="data.template.header" :title="doc?.title || t('billing.print.invoice')" :lines="[data.invoice.number, data.invoice.finalizedAt ? fmt.date(data.invoice.finalizedAt) : null]">
      <div v-if="data.invoice.status === 'void'" class="font-weight-bold">{{ t('billing.print.void') }}</div>
    </PrintHeader>
    <table v-if="data.patient">
      <tbody>
        <tr><th>{{ t('clinical.print.patient') }}</th><td>{{ data.patient.displayName }}</td><th>{{ t('clinical.patient.mrn') }}</th><td>{{ data.patient.mrn }}</td></tr>
        <tr v-if="data.patientAddress && addressLine(data.patientAddress)"><th>{{ t('clinical.patient.fields.address') }}</th><td colspan="3">{{ addressLine(data.patientAddress) }}</td></tr>
        <tr><th>{{ t('billing.invoice.serviceDate') }}</th><td>{{ fmt.date(`${data.invoice.serviceDate}T12:00:00Z`) }}</td><th>{{ t('billing.print.currency') }}</th><td>{{ data.invoice.currency }}</td></tr>
        <tr v-if="data.guarantor"><th>{{ t('billing.payer.guarantor') }}</th><td>{{ data.guarantor.payerName }}</td><th>{{ t('billing.payer.memberId') }}</th><td>{{ data.guarantor.memberId }}</td></tr>
      </tbody>
    </table>
    <h2>{{ t('billing.invoice.lines') }}</h2>
    <table class="lines">
      <thead><tr><th>{{ t('billing.invoice.item') }}</th><th class="num">{{ t('billing.invoice.qty') }}</th><th class="num">{{ t('billing.invoice.unitPrice') }}</th><th class="num">{{ t('billing.invoice.tax') }}</th><th class="num">{{ t('billing.invoice.lineTotal') }}</th><th v-if="split">{{ t('billing.payer.billedTo') }}</th></tr></thead>
      <tbody>
        <tr v-for="l in data.lines" :key="l.id">
          <td>{{ l.code ? `${l.code} ` : '' }}{{ l.description }}</td>
          <td class="num">{{ l.quantity.toLocaleString() }}</td>
          <td class="num">{{ money(l.unitPriceMinor) }}</td>
          <td class="num">{{ l.taxRateBp ? pct(l.taxRateBp) : '' }}</td>
          <td class="num">{{ money(l.totalMinor) }}</td>
          <td v-if="split">{{ l.payer === 'payer' ? t('billing.payer.partyPayer') : t('billing.payer.partyPatient') }}</td>
        </tr>
      </tbody>
    </table>
    <table class="totals">
      <tbody>
        <tr><td>{{ t('billing.invoice.subtotal') }}</td><td class="num">{{ money(data.invoice.subtotalMinor) }}</td></tr>
        <tr v-for="tx in doc?.showTaxBreakdown === false ? [] : data.taxSummary" :key="`${tx.taxKey}-${tx.rateBp}`"><td>{{ taxLineLabel(tx.label, tx.taxKey, tx.rateBp) }}<template v-if="tx.inclusive"> ({{ t('billing.tax.included') }})</template></td><td class="num">{{ money(tx.taxMinor) }}</td></tr>
        <tr v-if="doc?.showTaxBreakdown === false && data.invoice.taxMinor"><td>{{ t('billing.invoice.tax') }}</td><td class="num">{{ money(data.invoice.taxMinor) }}</td></tr>
        <tr class="strong"><td>{{ t('billing.invoice.total') }}</td><td class="num">{{ money(data.invoice.totalMinor) }}</td></tr>
        <template v-if="split">
          <tr><td>{{ t('billing.payer.payerPart') }}</td><td class="num">{{ money(data.payerPortionMinor) }}</td></tr>
          <tr><td>{{ t('billing.payer.patientPart') }}</td><td class="num">{{ money(data.patientPortionMinor) }}</td></tr>
          <tr><td>{{ t('billing.payer.patientPaid') }}</td><td class="num">{{ money(data.patientPaidMinor) }}</td></tr>
          <tr class="strong"><td>{{ t('billing.payer.patientBalance') }}</td><td class="num">{{ money(data.patientBalanceMinor) }}</td></tr>
        </template>
        <template v-else>
          <tr><td>{{ t('billing.invoice.paid') }}</td><td class="num">{{ money(data.paidMinor) }}</td></tr>
          <tr class="strong"><td>{{ t('billing.invoice.balance') }}</td><td class="num">{{ money(data.balanceMinor) }}</td></tr>
        </template>
      </tbody>
    </table>
    <template v-if="data.payments.length">
      <h2>{{ t('billing.payment.history') }}</h2>
      <table>
        <tbody>
          <tr v-for="p in data.payments" :key="p.id"><td>{{ fmt.dateTime(p.receivedAt) }}</td><td>{{ p.receiptNumber }}</td><td>{{ p.kind === 'refund' ? t('billing.payment.refund') : methodLabel(p.method) }}<template v-if="p.party === 'payer'"> · {{ t('billing.payer.partyPayer') }}</template></td><td class="num">{{ p.kind === 'refund' ? '−' : '' }}{{ money(p.amountMinor) }}</td></tr>
        </tbody>
      </table>
    </template>
    <template v-if="doc?.paymentInstructions">
      <h2>{{ t('documents.paymentInstructions') }}</h2>
      <p class="pre" data-testid="print-payment-instructions">{{ doc.paymentInstructions }}</p>
    </template>
    <p v-if="doc?.footer" class="print-footer" data-testid="print-footer">{{ doc.footer }}</p>
  </article>
</template>

<style scoped>
.num { text-align: right !important; }
.pre { white-space: pre-wrap; }
.lines th, .lines td { border-bottom: 1px solid #ddd; }
.totals { width: 50% !important; margin-left: auto; margin-top: 8px; }
.totals .strong td { font-weight: 700; border-top: 1px solid #999; }
</style>
