<script setup lang="ts">
import { DISPENSE_STATUS_COLOR } from '~/composables/usePharmacy';
import { ENCOUNTER_STATUS_COLOR, type EncounterStatus, type PatientDetail, type PrescriptionRef, type RxItem } from '~/composables/useClinical';
import { APPOINTMENT_STATUS_COLOR, type Appointment, type AppointmentList } from '~/composables/useAppointments';

/**
 * Patient Shell (Arah Design 02): the patient band with the allergy pill stays on top, and the
 * patient's own navigation sits under it — overview, visits, allergies, history, prescriptions.
 */
const { t } = useI18n();
const route = useRoute();
const auth = useAuth();
const { fmt, bundle } = useLocalization();
const describe = useClinicalErrors();
const id = computed(() => String(route.params.id));
const tab = ref(typeof route.query.tab === 'string' ? route.query.tab : 'overview');
watch(tab, (v) => { void navigateTo({ query: { ...route.query, tab: v } }, { replace: true }); });

const { data: patient, error, refresh } = useApi<PatientDetail>(() => `/v1/patients/${id.value}`);
useHead({ title: () => patient.value?.displayName ?? t('nav.patients') });

interface VisitRow { id: string; status: EncounterStatus; startedAt: string; finalizedAt: string | null; version: number; chiefComplaint: string | null; practitionerName: string; primaryDiagnosis: string | null }
const visits = ref<VisitRow[]>([]);
const prescriptions = ref<(PrescriptionRef & { prescriberName: string })[]>([]);
const appointments = ref<Appointment[]>([]);
async function loadTab(v: string) {
  try {
    if (v === 'visits' && auth.can('clinical.read')) visits.value = await apiCall<VisitRow[]>(`/v1/patients/${id.value}/encounters`);
    if (v === 'prescriptions') prescriptions.value = await apiCall(`/v1/patients/${id.value}/prescriptions`);
    if (v === 'appointments') appointments.value = (await apiCall<AppointmentList>('/v1/appointments', { query: { patientId: id.value } })).appointments;
  } catch (e) {
    actionError.value = describe(e);
  }
}
watch([tab, id], ([v]) => void loadTab(v), { immediate: true });

const edit = ref(false);
const checkIn = ref(false);
const snackbar = ref<string | null>(null);
const actionError = ref<string | null>(null);
const starting = ref(false);
const canStart = computed(() => auth.can('clinical.write') || auth.can('clinical.write_authorized_sections'));

async function startEncounter() {
  starting.value = true;
  actionError.value = null;
  try {
    const r = await apiCall<{ id: string }>('/v1/encounters', { method: 'POST', body: { patientId: id.value } });
    await navigateTo(`/encounters/${r.id}`);
  } catch (e) {
    actionError.value = describe(e);
  } finally {
    starting.value = false;
  }
}
function checkedIn(r: { label: string }) {
  snackbar.value = t('clinical.queue.checkedIn', { label: r.label });
}
const rxLine = (i: RxItem) => [i.medicationName, i.strength, i.frequency].filter(Boolean).join(' ');
const { data: rules } = useApi<{ identifierTypes: { key: string; label: string }[] }>('/v1/patients/rules');
const identifierLabel = (type: string) => rules.value?.identifierTypes.find((x) => x.key === type)?.label ?? type.replace(/_/g, ' ');
</script>

<template>
  <VAlert v-if="error" type="error" variant="tonal" :text="describe(error)" />
  <template v-else-if="patient">
    <ClinicalPatientHeader v-model:tab="tab" :patient="patient" :allergies="patient.allergies" :allergy-status="patient.allergyStatus" tabs>
      <template #actions>
        <VBtn v-if="auth.can('appointments.manage')" variant="tonal" prepend-icon="mdi-calendar-plus" :to="`/appointments?book=${patient.id}`" data-testid="patient-book">{{ t('appointments.book') }}</VBtn>
        <VBtn v-if="auth.can('queue.manage')" variant="tonal" prepend-icon="mdi-human-queue" data-testid="patient-checkin" @click="checkIn = true">{{ t('clinical.queue.checkIn') }}</VBtn>
        <VBtn v-if="canStart" color="primary" prepend-icon="mdi-stethoscope" :loading="starting" data-testid="patient-start-encounter" @click="startEncounter">{{ t('clinical.encounter.start') }}</VBtn>
      </template>
    </ClinicalPatientHeader>
    <VAlert v-if="actionError" type="error" variant="tonal" density="compact" class="mb-4" :text="actionError" />

    <VWindow v-model="tab">
      <VWindowItem value="overview">
        <VRow>
          <VCol cols="12" md="7">
            <VCard>
              <VCardTitle class="d-flex align-center text-subtitle-1">
                {{ t('clinical.patient.demographics') }}
                <VSpacer />
                <VBtn v-if="auth.can('patients.write')" size="small" variant="text" prepend-icon="mdi-pencil" @click="edit = true">{{ t('actions.edit') }}</VBtn>
              </VCardTitle>
              <VCardText>
                <VTable density="compact">
                  <tbody>
                    <tr><th class="w-33">{{ t('clinical.patient.fields.given_name') }}</th><td>{{ patient.givenName }}</td></tr>
                    <tr><th>{{ t('clinical.patient.fields.family_name') }}</th><td>{{ patient.familyName }}</td></tr>
                    <tr><th>{{ t('clinical.patient.fields.sex') }}</th><td>{{ t(`clinical.sex.${patient.sex}`) }}</td></tr>
                    <tr>
                      <th>{{ t('clinical.patient.fields.date_of_birth') }}</th>
                      <td><template v-if="patient.dateOfBirth">{{ fmt.date(`${patient.dateOfBirth}T12:00:00Z`) }}<span v-if="patient.birthDateEstimated" class="text-medium-emphasis"> ({{ t('clinical.patient.estimated') }})</span></template></td>
                    </tr>
                    <tr><th>{{ t('clinical.patient.fields.phone') }}</th><td>{{ patient.phone }}</td></tr>
                    <tr v-if="patient.email !== undefined"><th>{{ t('clinical.patient.fields.email') }}</th><td>{{ patient.email }}</td></tr>
                    <tr v-if="patient.address"><th>{{ t('clinical.patient.fields.address') }}</th><td>{{ [patient.address.line1, patient.address.city].filter(Boolean).join(', ') }}</td></tr>
                  </tbody>
                </VTable>
              </VCardText>
            </VCard>
          </VCol>
          <VCol cols="12" md="5">
            <VCard>
              <VCardTitle class="text-subtitle-1">{{ t('clinical.patient.identifiers') }}</VCardTitle>
              <VCardText>
                <p v-if="!patient.identifiers.length" class="text-body-2 text-medium-emphasis">{{ t('clinical.patient.noIdentifiers') }}</p>
                <VList v-else density="compact">
                  <VListItem v-for="i in patient.identifiers" :key="i.type" :title="i.value" :subtitle="identifierLabel(i.type)" />
                </VList>
              </VCardText>
            </VCard>
            <!-- FR-PAT-013: guarantors, for those who register patients or bill them. -->
            <BillingPatientPayers v-if="auth.can('patients.read') || auth.can('billing.invoice.read')" :patient-id="patient.id" class="mt-4" />
            <!-- FR-PAT-008: consents — recorded by registration, read by everyone who sees the record. -->
            <ClinicalPatientConsents :patient-id="patient.id" class="mt-4" @changed="refresh" />
          </VCol>
        </VRow>
      </VWindowItem>

      <VWindowItem value="visits">
        <VCard>
          <VList v-if="visits.length" lines="two">
            <VListItem v-for="v in visits" :key="v.id" :to="`/encounters/${v.id}`">
              <VListItemTitle>
                {{ fmt.dateTime(v.startedAt) }} · {{ v.practitionerName }}
                <VChip size="x-small" :color="ENCOUNTER_STATUS_COLOR[v.status]" variant="flat" class="ml-2">{{ t(`clinical.encounter.status.${v.status}`) }}</VChip>
              </VListItemTitle>
              <VListItemSubtitle>{{ [v.chiefComplaint, v.primaryDiagnosis].filter(Boolean).join(' — ') }}</VListItemSubtitle>
            </VListItem>
          </VList>
          <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('clinical.patient.noVisits') }}</VCardText>
          <VDivider v-if="visits.length" />
          <VCardActions v-if="visits.length"><VBtn variant="text" prepend-icon="mdi-text-box-search-outline" :to="`/visits?patientId=${id}`" data-testid="patient-all-visits">{{ t('visits.allVisits') }}</VBtn></VCardActions>
        </VCard>
      </VWindowItem>

      <VWindowItem value="allergies">
        <VCard><VCardText><ClinicalAllergyList :patient-id="id" @changed="refresh()" /></VCardText></VCard>
      </VWindowItem>

      <VWindowItem value="history">
        <VCard><VCardText><ClinicalHistoryList :patient-id="id" /></VCardText></VCard>
      </VWindowItem>

      <VWindowItem value="prescriptions">
        <VCard>
          <VList v-if="prescriptions.length" lines="two">
            <VListItem v-for="p in prescriptions" :key="p.id">
              <VListItemTitle>
                <span class="font-weight-medium">{{ p.number }}</span> · {{ p.prescriberName }}
                <VChip size="x-small" class="ml-2" variant="tonal">{{ t(`clinical.rx.status.${p.status}`) }}</VChip>
                <VChip v-if="p.dispenseStatus === 'partially_dispensed' || p.dispenseStatus === 'dispensed' || p.dispenseStatus === 'closed'" size="x-small" class="ml-1" :color="DISPENSE_STATUS_COLOR[p.dispenseStatus]" variant="tonal">{{ t(`pharmacy.status.${p.dispenseStatus}`) }}</VChip>
              </VListItemTitle>
              <VListItemSubtitle>{{ p.items.map(rxLine).join('; ') }}</VListItemSubtitle>
              <template #append>
                <VBtn v-if="p.status === 'finalized'" size="small" variant="text" prepend-icon="mdi-printer" :href="`/print/prescription/${p.id}`" target="_blank">{{ t('clinical.rx.print') }}</VBtn>
              </template>
            </VListItem>
          </VList>
          <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('clinical.rx.none') }}</VCardText>
        </VCard>
      </VWindowItem>

      <VWindowItem value="appointments">
        <VCard>
          <VList v-if="appointments.length" lines="two">
            <VListItem v-for="a in appointments" :key="a.id" :to="`/appointments?date=${new Intl.DateTimeFormat('en-CA', { timeZone: bundle.timezone }).format(new Date(a.startsAt))}&practitioner=${a.practitionerUserId}`">
              <VListItemTitle>
                {{ fmt.dateTime(a.startsAt) }} · {{ a.practitionerName }}
                <VChip size="x-small" :color="APPOINTMENT_STATUS_COLOR[a.displayStatus]" variant="tonal" class="ml-2">{{ t(`appointments.status.${a.displayStatus}`) }}</VChip>
              </VListItemTitle>
              <VListItemSubtitle>{{ [a.reason, a.status === 'cancelled' ? a.cancelReason : null].filter(Boolean).join(' — ') }}</VListItemSubtitle>
            </VListItem>
          </VList>
          <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('appointments.noneForPatient') }}</VCardText>
        </VCard>
      </VWindowItem>
    </VWindow>

    <ClinicalPatientFormDialog v-model="edit" :patient="patient" @saved="refresh()" />
    <ClinicalWalkInDialog v-model="checkIn" :patient="patient" @saved="checkedIn" />
  </template>
  <VSkeletonLoader v-else type="card, article" />
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
