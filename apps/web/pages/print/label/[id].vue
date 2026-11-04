<script setup lang="ts">
import { addressLine } from '~/composables/usePrint';
import type { RxHow } from '~/composables/usePharmacy';

/** UC-04 step 6: one label per dispensed medication — patient, item, quantity, how to take it, batch. */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const describe = usePharmacyErrors();
const howText = useRxHow();
interface Label {
  prescriptionItemId: string;
  medication: string;
  prescribedAs: string;
  quantity: number;
  unit: string | null;
  how: RxHow;
  substitution: boolean;
  batches: { batchNo: string; expiryDate: string; quantity: number }[];
}
interface Printable {
  clinic: { name: string; address: Record<string, string | null> | null; phone: string | null };
  site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null;
  number: string;
  at: string;
  dispensedByName: string;
  prescription: { number: string | null; prescriberName: string | null };
  patient: { mrn: string; displayName: string; dateOfBirth: string | null } | null;
  labels: Label[];
}
const { data, error } = useApi<Printable>(`/v1/pharmacy/dispenses/${String(route.params.id)}/label`);
useHead({ title: () => data.value?.number ?? t('pharmacy.label.title') });
const day = (d: string) => fmt.value.date(`${d}T12:00:00Z`);
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <div v-else-if="data" data-testid="print-labels">
    <section v-for="l in data.labels" :key="l.prescriptionItemId" class="label">
      <div class="d-flex justify-space-between">
        <div>
          <div class="font-weight-bold">{{ data.clinic.name }}</div>
          <div class="muted small">{{ addressLine(data.site?.address) || addressLine(data.clinic.address) }}<template v-if="data.site?.phone ?? data.clinic.phone"> · {{ data.site?.phone ?? data.clinic.phone }}</template></div>
        </div>
        <div class="text-right small">
          <div>{{ fmt.date(data.at) }}</div>
          <div class="muted">{{ data.prescription.number }} · {{ data.number }}</div>
        </div>
      </div>
      <div class="rule" />
      <div v-if="data.patient" class="patient">{{ data.patient.displayName }} <span class="muted small">{{ data.patient.mrn }}<template v-if="data.patient.dateOfBirth"> · {{ day(data.patient.dateOfBirth) }}</template></span></div>
      <div class="med">{{ l.medication }} <span class="qty">× {{ fmt.number(l.quantity) }} {{ l.unit }}</span></div>
      <div v-if="l.substitution" class="muted small">{{ t('pharmacy.label.substitutes', { item: l.prescribedAs }) }}</div>
      <div class="how">{{ howText(l.how) }}</div>
      <div class="muted small mt-1">
        <span v-for="b in l.batches" :key="b.batchNo" class="mr-3">{{ t('pharmacy.label.batch', { batch: b.batchNo, expiry: day(b.expiryDate) }) }}</span>
      </div>
      <div class="muted small">{{ t('pharmacy.label.prescriber', { name: data.prescription.prescriberName ?? '' }) }} · {{ t('pharmacy.label.dispensedBy', { name: data.dispensedByName }) }}</div>
    </section>
  </div>
</template>

<style scoped>
.label {
  border: 1px dashed #888;
  border-radius: 6px;
  padding: 8px 12px;
  margin-bottom: 10px;
  max-width: 105mm;
  page-break-inside: avoid;
}
.patient {
  font-weight: 600;
}
.med {
  font-size: 12.5pt;
  font-weight: 700;
  margin-top: 4px;
}
.qty {
  font-weight: 600;
}
.how {
  font-size: 12pt;
  margin-top: 4px;
}
.small {
  font-size: 9pt;
}
</style>
