<script setup lang="ts">
import type { ClinicIdentity } from '~/composables/usePrint';
import { useDocumentTemplates } from '~/composables/useDocumentTemplates';

/**
 * FR-PAT-008: a consent form on paper — the clinic's current text for the kind, the patient's
 * name, and lines to sign (patient, or a representative and how they are related, and the
 * staff witness). The signed decision is then recorded on the patient's record with method
 * "signed on paper". Every print is logged.
 */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
interface Printable {
  clinic: ClinicIdentity;
  site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null;
  siteId: string;
  patient: { mrn: string; displayName: string; dateOfBirth: string | null; sex: string };
  form: { id: string; kind: string; version: number; title: string; body: string };
}
const kind = computed(() => String(route.query.kind ?? 'data_processing'));
const { data, error } = useApi<Printable>(() => `/v1/patients/${String(route.params.id)}/consents/print`, { query: computed(() => ({ kind: kind.value })) });
useHead({ title: () => data.value?.form.title ?? t('consent.title') });
const templates = useDocumentTemplates(computed(() => data.value?.siteId));
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" data-testid="print-consent">
    <PrintHeader :clinic="data.clinic" :site="data.site" :header="templates?.header" :title="data.form.title" :lines="[t('consent.formVersion', { version: data.form.version })]" />
    <table>
      <tbody>
        <tr><th>{{ t('clinical.print.patient') }}</th><td>{{ data.patient.displayName }}</td><th>{{ t('clinical.patient.mrn') }}</th><td>{{ data.patient.mrn }}</td></tr>
        <tr><th>{{ t('clinical.patient.fields.date_of_birth') }}</th><td>{{ data.patient.dateOfBirth ? fmt.date(`${data.patient.dateOfBirth}T12:00:00Z`) : '' }}</td><th>{{ t('clinical.patient.fields.sex') }}</th><td>{{ t(`clinical.sex.${data.patient.sex}`) }}</td></tr>
      </tbody>
    </table>
    <div class="rule" />
    <div class="consent-body" data-testid="print-consent-body">{{ data.form.body }}</div>
    <div class="rule" />
    <p>{{ t('consent.print.choice') }}</p>
    <p class="choice"><span class="box" />{{ t('consent.print.agree') }}<span class="box ml-8" />{{ t('consent.print.disagree') }}</p>
    <table class="sign">
      <tbody>
        <tr>
          <td><div class="line" />{{ t('consent.print.signature') }}</td>
          <td><div class="line" />{{ t('consent.print.name') }}</td>
          <td><div class="line" />{{ t('consent.print.date') }}</td>
        </tr>
        <tr>
          <td colspan="2"><div class="line" />{{ t('consent.print.representative') }}</td>
          <td><div class="line" />{{ t('consent.print.relationship') }}</td>
        </tr>
        <tr>
          <td colspan="2"><div class="line" />{{ t('consent.print.witness') }}</td>
          <td><div class="line" />{{ t('consent.print.date') }}</td>
        </tr>
      </tbody>
    </table>
  </article>
</template>

<style scoped>
.consent-body {
  white-space: pre-wrap;
}
.box {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 1px solid #333;
  margin-right: 6px;
  vertical-align: -1px;
}
.choice {
  font-size: 12pt;
}
.sign td {
  padding-top: 28px !important;
  width: 33%;
  font-size: 9.5pt;
  color: #555;
}
.sign .line {
  border-top: 1px solid #333;
  margin-bottom: 2px;
  margin-right: 16px;
}
</style>
