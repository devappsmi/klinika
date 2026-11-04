<script setup lang="ts">
import { addressLine, type ClinicIdentity } from '~/composables/usePrint';
import { usePaper, type DocumentHeader, type PrescriptionTemplate } from '~/composables/useDocumentTemplates';
import type { RxItem, Sex } from '~/composables/useClinical';

/**
 * FR-RX-008: printable prescription — clinic identity, patient, lines with instructions,
 * prescriber — with the options of the clinic's template (FR-ADM-011): age, address, allergies,
 * the visit's diagnoses, the prescriber's licence, a footer, the paper.
 */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
interface Printable {
  template: { header: DocumentHeader; document: PrescriptionTemplate };
  clinic: ClinicIdentity;
  site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null;
  number: string;
  finalizedAt: string;
  prescriber: string | null;
  prescriberLicense?: string | null;
  patient: { mrn: string; displayName: string; sex: Sex; dateOfBirth: string | null; address?: Record<string, string | null>; allergyStatus?: string } | null;
  allergies?: { substance: string; severity: string }[];
  diagnoses?: { code: string | null; display: string; rank: string }[];
  note: string | null;
  items: RxItem[];
}
const { data, error } = useApi<Printable>(`/v1/prescriptions/${String(route.params.id)}/print`);
useHead({ title: () => data.value?.number ?? t('clinical.rx.title') });
const doc = computed(() => data.value?.template.document);
usePaper(computed(() => doc.value?.paper));
const how = (i: RxItem) => [i.dose ? `${fmt.value.number(i.dose)} ${i.doseUnit ?? ''}`.trim() : null, i.frequency, i.route, i.duration ? `${fmt.value.number(i.duration)} ${t(`clinical.rx.durationUnit.${i.durationUnit ?? 'day'}`)}` : null, i.asNeeded ? t('clinical.rx.asNeeded') : null].filter(Boolean).join(' · ');
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" data-testid="print-prescription">
    <PrintHeader :clinic="data.clinic" :site="data.site" :header="data.template.header" :title="doc?.title || t('clinical.print.prescription')" :lines="[data.number, fmt.date(data.finalizedAt)]" />
    <table v-if="data.patient">
      <tbody>
        <tr>
          <th>{{ t('clinical.print.patient') }}</th><td>{{ data.patient.displayName }}</td>
          <th>{{ t('clinical.patient.mrn') }}</th><td>{{ data.patient.mrn }}</td>
        </tr>
        <tr>
          <th>{{ t('clinical.patient.fields.sex') }}</th><td>{{ t(`clinical.sex.${data.patient.sex}`) }}</td>
          <th>{{ t('clinical.patient.fields.date_of_birth') }}</th><td>{{ data.patient.dateOfBirth ? fmt.date(`${data.patient.dateOfBirth}T12:00:00Z`) : '' }}<template v-if="doc?.showPatientAge && ageOf(data.patient.dateOfBirth) !== null"> ({{ t('clinical.patient.age', { n: ageOf(data.patient.dateOfBirth) }) }})</template></td>
        </tr>
        <tr v-if="data.patient.address">
          <th>{{ t('clinical.patient.fields.address') }}</th><td colspan="3">{{ addressLine(data.patient.address) }}</td>
        </tr>
        <tr v-if="data.allergies">
          <th>{{ t('clinical.allergy.title') }}</th><td colspan="3" data-testid="print-rx-allergies">{{ data.allergies.length ? data.allergies.map((a) => `${a.substance} (${t(`clinical.allergy.severity.${a.severity}`)})`).join(', ') : t(`clinical.allergy.status.${data.patient.allergyStatus ?? 'unknown'}`) }}</td>
        </tr>
        <tr v-if="data.diagnoses?.length">
          <th>{{ t('clinical.dx.title') }}</th><td colspan="3">{{ data.diagnoses.map((d) => `${d.code ? `${d.code} ` : ''}${d.display}`).join('; ') }}</td>
        </tr>
      </tbody>
    </table>
    <h2>{{ t('clinical.print.rxSymbol') }}</h2>
    <ol class="pl-5">
      <li v-for="(i, n) in data.items" :key="n" class="mb-2">
        <div class="font-weight-bold">{{ i.medicationName }} <span v-if="i.strength">{{ i.strength }}</span> <span v-if="i.form" class="muted">({{ i.form }})</span></div>
        <div>{{ how(i) }}</div>
        <div v-if="i.instructions">{{ i.instructions }}</div>
        <div v-if="i.quantity" class="muted">{{ t('clinical.rx.qty', { n: fmt.number(i.quantity), unit: i.quantityUnit ?? '' }) }}</div>
      </li>
    </ol>
    <p v-if="data.note" class="mt-2">{{ data.note }}</p>
    <div class="rule mt-8" />
    <div class="d-flex justify-space-between">
      <div>{{ t('clinical.print.prescriber') }}: <span class="font-weight-bold">{{ data.prescriber }}</span><template v-if="data.prescriberLicense"> · {{ t('clinical.print.license', { n: data.prescriberLicense }) }}</template></div>
      <div class="muted">{{ t('clinical.print.signedElectronically', { time: fmt.dateTime(data.finalizedAt) }) }}</div>
    </div>
    <p v-if="doc?.footer" class="print-footer" data-testid="print-footer">{{ doc.footer }}</p>
  </article>
</template>
