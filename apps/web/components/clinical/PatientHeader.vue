<script setup lang="ts">
import type { Allergy, AllergyStatus, PatientSummary } from '~/composables/useClinical';

/**
 * Patient band (Arah Design 02 "Patient Shell", "Sky" look): identity, the allergy pill, and the
 * patient's own navigation as pill tabs. It is the same on the patient record and inside an encounter, so staff always
 * see whose record they are writing in.
 */
const props = defineProps<{ patient: PatientSummary & { allergyStatus?: AllergyStatus; consentAttention?: string[] }; allergies?: Allergy[]; allergyStatus?: AllergyStatus; tabs?: boolean }>();
const tab = defineModel<string>('tab', { default: 'overview' });
const { t } = useI18n();
const { fmt } = useLocalization();
const age = computed(() => ageOf(props.patient.dateOfBirth));
// Initials for the avatar: the first letters of the first two words of the name.
const initials = computed(() => props.patient.displayName.split(/\s+/).map((w) => w.match(/\p{L}/u)?.[0]).filter((c): c is string => !!c).slice(0, 2).join('').toLocaleUpperCase());
const status = computed(() => props.allergyStatus ?? props.patient.allergyStatus);
const auth = useAuth();
const clinical = computed(() => auth.can('clinical.read'));
const rx = computed(() => auth.can('clinical.read') || auth.can('prescriptions.read'));
</script>

<template>
  <VCard class="mb-4 patient-band" variant="flat" color="clinical-patient-band">
    <VCardText class="d-flex flex-wrap align-center ga-3 pb-2">
      <VAvatar color="primary" variant="tonal" size="56" class="font-weight-bold" aria-hidden="true"><template v-if="initials">{{ initials }}</template><VIcon v-else icon="mdi-account" /></VAvatar>
      <div class="flex-grow-1" style="min-width: 220px">
        <div class="text-headline-small font-weight-bold d-flex align-center flex-wrap ga-2">
          <NuxtLink :to="`/patients/${patient.id}`" class="text-decoration-none text-high-emphasis" data-testid="patient-name">{{ patient.displayName }}</NuxtLink>
          <VChip v-if="patient.identityIncomplete" size="small" color="clinical-alert" variant="tonal" prepend-icon="mdi-account-question">{{ t('clinical.patient.identityIncomplete') }}</VChip>
          <VChip v-if="patient.status && patient.status !== 'active'" size="small" color="secondary" variant="tonal">{{ t(`clinical.patient.statuses.${patient.status}`) }}</VChip>
          <!-- FR-PAT-008: a required consent missing or given to an older form — flagged, never blocking. -->
          <VChip v-if="patient.consentAttention?.length" size="small" color="clinical-alert" variant="tonal" prepend-icon="mdi-file-sign" :to="`/patients/${patient.id}?tab=overview#consents`" data-testid="patient-consent-attention">{{ t('consent.attention', { kinds: patient.consentAttention.map((k) => t(`consent.kinds.${k}`)).join(', ') }) }}</VChip>
        </div>
        <div class="patient-facts text-body-small mt-2">
          <span><span class="font-weight-medium">{{ t('clinical.patient.mrn') }}</span> {{ patient.mrn }}</span>
          <span>{{ t(`clinical.sex.${patient.sex}`) }}</span>
          <span v-if="age !== null">{{ t('clinical.patient.age', { n: age }) }}<template v-if="patient.birthDateEstimated"> {{ t('clinical.patient.estimatedShort') }}</template></span>
          <span v-if="patient.dateOfBirth">{{ fmt.date(`${patient.dateOfBirth}T12:00:00Z`) }}</span>
          <span v-if="patient.phone">{{ patient.phone }}</span>
        </div>
      </div>
      <ClinicalAllergyPill :status="status" :allergies="allergies" />
      <slot name="actions" />
    </VCardText>
    <VDefaultsProvider :defaults="{ VTab: { rounded: 'pill' } }">
      <VTabs v-if="tabs" v-model="tab" hide-slider class="px-4 ucms-pill-tabs">
        <VTab value="overview">{{ t('clinical.patient.tabs.overview') }}</VTab>
        <VTab v-if="clinical" value="visits">{{ t('clinical.patient.tabs.visits') }}</VTab>
        <VTab v-if="rx" value="allergies">{{ t('clinical.patient.tabs.allergies') }}</VTab>
        <VTab v-if="clinical" value="history">{{ t('clinical.patient.tabs.history') }}</VTab>
        <VTab v-if="rx" value="prescriptions">{{ t('clinical.patient.tabs.prescriptions') }}</VTab>
        <VTab v-if="auth.can('appointments.read')" value="appointments">{{ t('clinical.patient.tabs.appointments') }}</VTab>
      </VTabs>
    </VDefaultsProvider>
  </VCard>
</template>

<style scoped>
/* Identity facts as small pills (MRN, sex, age, birth date, phone). */
.patient-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 8px;
}
.patient-facts > span {
  padding: 3px 12px;
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 999px;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
</style>
