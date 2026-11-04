<script setup lang="ts">
import type { ClinicIdentity } from '~/composables/usePrint';
import { useDocumentTemplates } from '~/composables/useDocumentTemplates';

/**
 * FR-BIL-015: the claim document pack for one payer — the itemized bill of what the payer is
 * asked to pay, the patient's part shown apart, the diagnoses and a summary of the visit, on
 * one printable sheet (print or save as PDF). Every print is audited by the API.
 */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
interface PackLine { id: string; code: string | null; description: string; quantity: number; unitPriceMinor: number | null; netMinor: number; taxMinor: number; totalMinor: number; payerOverrideReason: string | null }
interface Pack {
  clinic: ClinicIdentity;
  site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null;
  siteId: string;
  payer: { code: string; name: string; kind: string; contactName: string | null; phone: string | null; email: string | null; address: string | null } | null;
  claim: { id: string; memberId: string; plan: string | null; amountMinor: number; submittedOn: string | null; submissionRef: string | null; createdAt: string };
  patient: { mrn: string; displayName: string; sex: string; dateOfBirth: string | null } | null;
  invoice: { id: string; number: string | null; status: string; serviceDate: string; finalizedAt: string | null; currency: string; currencyDecimals: number; totalMinor: number; taxMinor: number };
  payerLines: PackLine[];
  patientLines: PackLine[];
  payerPortionMinor: number;
  patientPortionMinor: number;
  visit: {
    startedAt: string;
    finalizedAt: string | null;
    chiefComplaint: string | null;
    reasonForVisit: string | null;
    practitioner: { name: string; licenseNumber: string | null; profession: string | null } | null;
    diagnoses: { rank: string; code: string | null; codeSystem: string | null; display: string; certainty: string }[];
    procedures: { code: string | null; codeSystem: string | null; display: string; performedAt: string }[];
  } | null;
  /** The visit is not signed yet: its clinical content is not sent to a payer. */
  visitUnsigned: boolean;
}
const { data, error } = useApi<Pack>(`/v1/billing/claims/${String(route.params.id)}/pack`);
useHead({ title: () => (data.value ? `${t('billing.claim.packTitle')} ${data.value.invoice.number ?? ''}` : t('billing.claim.packTitle')) });
const templates = useDocumentTemplates(computed(() => data.value?.siteId));
const money = (v: number | null) => (data.value ? format(v, data.value.invoice.currency, data.value.invoice.currencyDecimals) : '');
const system = (s: string | null) => (s ? s.split('@')[0] : '');
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" data-testid="print-claim">
    <PrintHeader :clinic="data.clinic" :site="data.site" :header="templates?.header" :title="t('billing.claim.packTitle')" :lines="[`${t('billing.print.invoice')} ${data.invoice.number ?? ''}`, data.invoice.finalizedAt ? fmt.date(data.invoice.finalizedAt) : null]">
      <div v-if="data.invoice.status === 'void'" class="font-weight-bold">{{ t('billing.print.void') }}</div>
    </PrintHeader>

    <table>
      <tbody>
        <tr><th>{{ t('billing.payer.payer') }}</th><td>{{ data.payer?.name }} <span class="muted">({{ data.payer?.code }})</span></td><th>{{ t('billing.payer.memberId') }}</th><td data-testid="claim-member">{{ data.claim.memberId }}<template v-if="data.claim.plan"> · {{ data.claim.plan }}</template></td></tr>
        <tr><th>{{ t('clinical.print.patient') }}</th><td>{{ data.patient?.displayName }}</td><th>{{ t('clinical.patient.mrn') }}</th><td>{{ data.patient?.mrn }}</td></tr>
        <tr><th>{{ t('clinical.patient.fields.date_of_birth') }}</th><td>{{ data.patient?.dateOfBirth ? fmt.date(`${data.patient.dateOfBirth}T12:00:00Z`) : '' }}</td><th>{{ t('clinical.patient.fields.sex') }}</th><td>{{ data.patient ? t(`clinical.sex.${data.patient.sex}`) : '' }}</td></tr>
        <tr v-if="data.claim.submittedOn"><th>{{ t('billing.claim.submittedDate') }}</th><td>{{ fmt.date(`${data.claim.submittedOn}T12:00:00Z`) }}</td><th>{{ t('billing.claim.reference') }}</th><td>{{ data.claim.submissionRef }}</td></tr>
      </tbody>
    </table>

    <p v-if="data.visitUnsigned" class="font-weight-bold" data-testid="claim-visit-unsigned">{{ t('billing.claim.visitUnsigned') }}</p>
    <template v-if="data.visit">
      <h2>{{ t('billing.claim.visitSummary') }}</h2>
      <table>
        <tbody>
          <tr><th>{{ t('billing.invoice.serviceDate') }}</th><td>{{ fmt.dateTime(data.visit.startedAt) }}</td><th>{{ t('clinical.print.practitioner') }}</th><td>{{ data.visit.practitioner?.name }}<template v-if="data.visit.practitioner?.licenseNumber"> · {{ data.visit.practitioner.licenseNumber }}</template></td></tr>
          <tr v-if="data.visit.chiefComplaint || data.visit.reasonForVisit"><th>{{ t('billing.claim.complaint') }}</th><td colspan="3">{{ data.visit.chiefComplaint ?? data.visit.reasonForVisit }}</td></tr>
        </tbody>
      </table>
      <table class="lines">
        <thead><tr><th>{{ t('billing.claim.diagnosis') }}</th><th>{{ t('billing.claim.code') }}</th><th>{{ t('billing.claim.rank') }}</th></tr></thead>
        <tbody>
          <tr v-for="(d, i) in data.visit.diagnoses" :key="i" data-testid="claim-diagnosis"><td>{{ d.display }}<span v-if="d.certainty !== 'confirmed'" class="muted"> ({{ t(`billing.claim.certainty.${d.certainty}`) }})</span></td><td>{{ d.code ? `${system(d.codeSystem)} ${d.code}`.trim() : '—' }}</td><td>{{ t(`billing.claim.ranks.${d.rank}`) }}</td></tr>
          <tr v-if="!data.visit.diagnoses.length"><td colspan="3" class="muted">{{ t('billing.claim.noDiagnoses') }}</td></tr>
        </tbody>
      </table>
      <template v-if="data.visit.procedures.length">
        <table class="lines">
          <thead><tr><th>{{ t('billing.claim.procedure') }}</th><th>{{ t('billing.claim.code') }}</th><th>{{ t('pharmacy.when') }}</th></tr></thead>
          <tbody>
            <tr v-for="(p, i) in data.visit.procedures" :key="i"><td>{{ p.display }}</td><td>{{ p.code ? `${system(p.codeSystem)} ${p.code}`.trim() : '—' }}</td><td>{{ fmt.dateTime(p.performedAt) }}</td></tr>
          </tbody>
        </table>
      </template>
    </template>

    <h2>{{ t('billing.claim.itemized', { payer: data.payer?.name ?? '' }) }}</h2>
    <table class="lines">
      <thead><tr><th>{{ t('billing.invoice.item') }}</th><th class="num">{{ t('billing.invoice.qty') }}</th><th class="num">{{ t('billing.invoice.unitPrice') }}</th><th class="num">{{ t('billing.invoice.tax') }}</th><th class="num">{{ t('billing.invoice.lineTotal') }}</th></tr></thead>
      <tbody>
        <tr v-for="l in data.payerLines" :key="l.id" data-testid="claim-line">
          <td>{{ l.code ? `${l.code} ` : '' }}{{ l.description }}<div v-if="l.payerOverrideReason" class="muted">{{ t('billing.claim.approvedAs', { reason: l.payerOverrideReason }) }}</div></td>
          <td class="num">{{ l.quantity.toLocaleString() }}</td>
          <td class="num">{{ money(l.unitPriceMinor) }}</td>
          <td class="num">{{ money(l.taxMinor) }}</td>
          <td class="num">{{ money(l.totalMinor) }}</td>
        </tr>
      </tbody>
    </table>
    <table class="totals">
      <tbody>
        <tr class="strong"><td>{{ t('billing.claim.amountClaimed') }}</td><td class="num" data-testid="claim-amount">{{ money(data.payerPortionMinor) }}</td></tr>
        <tr><td>{{ t('billing.payer.patientPart') }}</td><td class="num">{{ money(data.patientPortionMinor) }}</td></tr>
        <tr><td>{{ t('billing.invoice.total') }}</td><td class="num">{{ money(data.invoice.totalMinor) }}</td></tr>
      </tbody>
    </table>
    <template v-if="data.patientLines.length">
      <h2>{{ t('billing.claim.patientItems') }}</h2>
      <table class="lines">
        <tbody>
          <tr v-for="l in data.patientLines" :key="l.id"><td>{{ l.description }}<span v-if="l.payerOverrideReason" class="muted"> — {{ l.payerOverrideReason }}</span></td><td class="num">{{ l.quantity.toLocaleString() }}</td><td class="num">{{ money(l.totalMinor) }}</td></tr>
        </tbody>
      </table>
    </template>

    <div class="d-flex justify-space-between mt-8">
      <div class="sign">{{ t('billing.claim.signClinic') }}</div>
      <div class="sign">{{ t('billing.claim.signPractitioner') }}</div>
    </div>
  </article>
</template>

<style scoped>
.num { text-align: right !important; }
.lines { margin-top: 6px; }
.lines th, .lines td { border-bottom: 1px solid #ddd; }
.totals { width: 50% !important; margin-left: auto; margin-top: 8px; }
.totals .strong td { font-weight: 700; border-top: 1px solid #999; }
.sign { width: 40%; border-top: 1px solid #999; padding-top: 4px; margin-top: 40px; text-align: center; color: #555; }
</style>
