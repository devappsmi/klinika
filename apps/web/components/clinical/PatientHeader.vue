<script setup lang="ts">
import type { Allergy, AllergyStatus, PatientSummary } from '~/composables/useClinical';

/**
 * Patient band (Arah Design 02 "Patient Shell", "Bento" look): a navy identity tile (avatar, name,
 * identity facts as pills, the screen's actions) beside an allergy tile, and the patient's own
 * navigation as pill tabs underneath. It is the same on the patient record and inside an encounter, so
 * staff always see whose record they are writing in.
 *
 * The allergy tile keeps the four states of the old pill, never conflated: allergies recorded (a red
 * tile that lists them, with the reminder to review before prescribing) · none known (asked) · recorded
 * but none active · never asked. `status` undefined = this role may not see clinical content, so there
 * is no tile at all. The state is always said in words and an icon, never by colour alone.
 */
const props = defineProps<{ patient: PatientSummary & { allergyStatus?: AllergyStatus; consentAttention?: string[] }; allergies?: Allergy[]; allergyStatus?: AllergyStatus; tabs?: boolean }>();
const tab = defineModel<string>('tab', { default: 'overview' });
const { t } = useI18n();
const { fmt } = useLocalization();
const age = computed(() => ageOf(props.patient.dateOfBirth));
// Initials for the avatar: the first letters of the first two words of the name.
const initials = computed(() => props.patient.displayName.split(/\s+/).map((w) => w.match(/\p{L}/u)?.[0]).filter((c): c is string => !!c).slice(0, 2).join('').toLocaleUpperCase());
const status = computed(() => props.allergyStatus ?? props.patient.allergyStatus);
const active = computed(() => (props.allergies ?? []).filter((a) => !a.status || a.status === 'active'));
const severe = computed(() => active.value.some((a) => a.severity === 'severe'));
const kind = computed(() => (active.value.length ? 'danger' : status.value === 'no_known' ? 'ok' : status.value === 'recorded' ? 'plain' : 'unknown'));
const summary = computed(() => {
  if (active.value.length) return t(severe.value ? 'clinical.allergy.pillSevere' : 'clinical.allergy.pill', { list: active.value.map((a) => a.substance).join(', ') });
  return t(kind.value === 'ok' ? 'clinical.allergy.noneKnown' : kind.value === 'plain' ? 'clinical.allergy.noneActive' : 'clinical.allergy.notRecorded');
});
const KIND_ICON = { danger: 'mdi-alert-octagon', ok: 'mdi-check-circle-outline', plain: 'mdi-check-circle-outline', unknown: 'mdi-help-circle-outline' } as const;
const auth = useAuth();
const clinical = computed(() => auth.can('clinical.read'));
const rx = computed(() => auth.can('clinical.read') || auth.can('prescriptions.read'));
</script>

<template>
  <div class="patient-top mb-4">
    <section class="patient-id" :aria-label="patient.displayName">
      <VAvatar color="highlight" size="84" class="patient-id__avatar" aria-hidden="true"><template v-if="initials">{{ initials }}</template><VIcon v-else icon="mdi-account" /></VAvatar>
      <div class="patient-id__main">
        <h1 class="patient-id__name">
          <NuxtLink :to="`/patients/${patient.id}`" data-testid="patient-name">{{ patient.displayName }}</NuxtLink>
        </h1>
        <div v-if="patient.identityIncomplete || (patient.status && patient.status !== 'active') || patient.consentAttention?.length" class="d-flex flex-wrap ga-2 mt-2">
          <VChip v-if="patient.identityIncomplete" size="small" color="clinical-alert-surface" variant="flat" prepend-icon="mdi-account-question">{{ t('clinical.patient.identityIncomplete') }}</VChip>
          <VChip v-if="patient.status && patient.status !== 'active'" size="small" color="surface" variant="flat">{{ t(`clinical.patient.statuses.${patient.status}`) }}</VChip>
          <!-- FR-PAT-008: a required consent missing or given to an older form — flagged, never blocking. -->
          <VChip v-if="patient.consentAttention?.length" size="small" color="clinical-alert-surface" variant="flat" prepend-icon="mdi-file-sign" :to="`/patients/${patient.id}?tab=overview#consents`" data-testid="patient-consent-attention">{{ t('consent.attention', { kinds: patient.consentAttention.map((k) => t(`consent.kinds.${k}`)).join(', ') }) }}</VChip>
        </div>
        <div class="patient-facts mt-3">
          <span><span class="font-weight-bold">{{ t('clinical.patient.mrn') }}</span> {{ patient.mrn }}</span>
          <span>{{ t(`clinical.sex.${patient.sex}`) }}</span>
          <span v-if="age !== null">{{ t('clinical.patient.age', { n: age }) }}<template v-if="patient.birthDateEstimated"> {{ t('clinical.patient.estimatedShort') }}</template></span>
          <span v-if="patient.dateOfBirth">{{ fmt.date(`${patient.dateOfBirth}T12:00:00Z`) }}</span>
          <span v-if="patient.phone">{{ patient.phone }}</span>
        </div>
      </div>
      <div class="patient-id__actions"><slot name="actions" /></div>
    </section>

    <section v-if="status" class="patient-allergy" :class="`patient-allergy--${kind}`" role="group" :aria-label="summary" data-testid="allergy-pill">
      <div class="patient-allergy__head">
        <VIcon :icon="KIND_ICON[kind]" size="24" aria-hidden="true" />
        <span>{{ t('clinical.allergy.title') }}</span>
      </div>
      <template v-if="kind === 'danger'">
        <ul class="patient-allergy__list">
          <li v-for="a in active" :key="a.id" class="patient-allergy__item">
            <span class="patient-allergy__name">{{ a.substance }}</span>
            <span class="patient-allergy__sev">{{ t(`clinical.allergy.severity.${a.severity}`) }}</span>
          </li>
        </ul>
        <div class="patient-allergy__foot">{{ t('clinical.allergy.reviewBeforePrescribing') }}</div>
      </template>
      <div v-else class="patient-allergy__state">{{ summary }}</div>
    </section>
  </div>
  <VDefaultsProvider :defaults="{ VTab: { rounded: 'pill' } }">
    <VTabs v-if="tabs" v-model="tab" hide-slider class="mb-4 ucms-pill-tabs">
      <VTab value="overview">{{ t('clinical.patient.tabs.overview') }}</VTab>
      <VTab v-if="clinical" value="visits">{{ t('clinical.patient.tabs.visits') }}</VTab>
      <VTab v-if="rx" value="allergies">{{ t('clinical.patient.tabs.allergies') }}</VTab>
      <VTab v-if="clinical" value="history">{{ t('clinical.patient.tabs.history') }}</VTab>
      <VTab v-if="rx" value="prescriptions">{{ t('clinical.patient.tabs.prescriptions') }}</VTab>
      <VTab v-if="auth.can('appointments.read')" value="appointments">{{ t('clinical.patient.tabs.appointments') }}</VTab>
    </VTabs>
  </VDefaultsProvider>
</template>

<style scoped>
.patient-top {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: stretch;
}
/* ---- identity tile: navy, white text ---- */
.patient-id {
  box-sizing: border-box;
  display: flex;
  flex: 2 1 460px;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px 24px;
  min-width: 0;
  padding: 28px 32px;
  border-radius: 32px;
  background: rgb(var(--v-theme-clinical-patient-band));
  color: #fff;
}
.patient-id__avatar {
  flex: none;
  font-size: 1.9rem;
  font-weight: 800;
}
.patient-id__main {
  flex: 1 1 260px;
  min-width: 0;
}
.patient-id__name {
  margin: 0;
  font-size: clamp(1.9rem, 3.4vw, 2.7rem);
  font-weight: 800;
  line-height: 1.05;
  letter-spacing: -0.03em;
  overflow-wrap: anywhere;
}
.patient-id__name a {
  color: inherit;
  text-decoration: none;
}
.patient-id__name a:focus-visible {
  outline: 3px solid #fff;
  outline-offset: 3px;
  border-radius: 6px;
}
.patient-id__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
/* The screens' buttons were made for a light card: on the navy tile the tonal ones become white outlines and the
   primary one the highlight. The class names are Vuetify's, so :deep reaches into the slot content. */
.patient-id__actions :deep(.v-btn--variant-tonal),
.patient-id__actions :deep(.v-btn--variant-text),
.patient-id__actions :deep(.v-btn--variant-outlined) {
  border: 2px solid #fff;
  background: transparent;
  color: #fff;
}
.patient-id__actions :deep(.v-btn--variant-tonal .v-btn__underlay) {
  display: none;
}
.patient-id__actions :deep(.v-btn.bg-primary) {
  background: rgb(var(--v-theme-highlight)) !important;
  color: rgb(var(--v-theme-on-highlight)) !important;
}
.patient-id :deep(.v-chip) {
  /* A chip can be brand-coloured (navy) or a dark tint that melts into the navy tile: an edge keeps it a chip. */
  border: 1.5px solid rgba(255, 255, 255, 0.7);
}
/* Vuetify's faint focus overlay is invisible on the white edge of these buttons: draw a ring in the highlight colour. */
.patient-id :deep(.v-btn:focus-visible),
.patient-id :deep(.v-chip:focus-visible) {
  outline: 3px solid rgb(var(--v-theme-highlight));
  outline-offset: 3px;
}
.patient-id__actions :deep(.text-medium-emphasis) {
  color: rgba(255, 255, 255, 0.8) !important;
}
/* Identity facts as small pills (MRN, sex, age, birth date, phone). */
.patient-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.patient-facts > span {
  padding: 6px 14px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 0.87rem;
  font-weight: 700;
}
/* ---- allergy tile ---- */
.patient-allergy {
  box-sizing: border-box;
  display: flex;
  flex: 1 1 300px;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 26px 28px;
  border-radius: 32px;
}
.patient-allergy__head {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.88rem;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.patient-allergy__state {
  font-size: 1.35rem;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: -0.02em;
}
.patient-allergy--danger {
  background: rgb(var(--v-theme-clinical-allergy));
  /* Vuetify's own pick of black or white for that red: white on the dark red of the light theme, black on the coral of the dark one. */
  color: rgb(var(--v-theme-on-clinical-allergy));
}
.patient-allergy__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.patient-allergy__item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-radius: 18px;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-tone-red));
}
.patient-allergy__name {
  font-size: 1.35rem;
  font-weight: 800;
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
}
.patient-allergy__sev {
  flex: none;
  font-size: 0.82rem;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.patient-allergy__foot {
  margin-top: auto;
  font-size: 0.97rem;
  font-weight: 700;
}
.patient-allergy--ok {
  background: rgb(var(--v-theme-tone-green-surface));
  color: rgb(var(--v-theme-tone-green));
}
.patient-allergy--plain {
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
.patient-allergy--unknown {
  background: rgb(var(--v-theme-tone-amber-surface));
  color: rgb(var(--v-theme-tone-amber));
}
</style>
