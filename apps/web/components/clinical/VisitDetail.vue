<script setup lang="ts">
import { INVOICE_STATUS_COLOR, useMoney, type InvoiceStatus } from '~/composables/useBilling';
import { ENCOUNTER_STATUS_COLOR, type EncounterStatus } from '~/composables/useClinical';
import { DISPENSE_STATUS_COLOR, type DispenseStatus } from '~/composables/usePharmacy';

/**
 * Where one visit stands (visit register): the status, the timeline from check-in to sign-off, corrections, addenda and
 * closing, the diagnoses, the prescriptions with their dispensing state, the invoice with its payment state. The text of
 * the record stays on the consultation screen, one button away.
 */
const id = defineModel<string | null>({ required: true });
const { t } = useI18n();
const auth = useAuth();
const { fmt } = useLocalization();
const money = useMoney();
const describe = useClinicalErrors();

interface Detail {
  visit: { id: string; status: EncounterStatus; version: number; siteName: string | null; practitionerName: string | null; chiefComplaint: string | null; startedAt: string; finalizedAt: string | null; finalizedByName: string | null; closedAt: string | null; cancelledAt: string | null; cancelReason: string | null };
  patient: { id: string; mrn: string; displayName: string; sex: string | null; dateOfBirth: string | null } | null;
  queue: { label: string; kind: string; status: string; arrivedAt: string; calledAt: string | null; completedAt: string | null } | null;
  diagnoses: { code: string | null; display: string; rank: 'primary' | 'secondary'; certainty: string }[];
  versions: { version: number; kind: 'final' | 'correction'; signedAt: string; signedByName: string | null }[];
  addenda: { id: string; createdAt: string; authorName: string | null; supplementaryPrescriptionId: string | null }[];
  prescriptions: { id: string; number: string; status: 'draft' | 'finalized' | 'cancelled'; supplementary: boolean; items: number; dispenseStatus: string }[];
  invoice: { id: string; number: string | null; status: InvoiceStatus; totalMinor: number; currency: string; currencyDecimals: number; paidMinor: number; balanceMinor: number } | null;
}

const detail = ref<Detail | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
let seq = 0;

watch(id, async (v) => {
  const mine = ++seq; // also when closing: an answer still on its way must not fill a closed dialog
  detail.value = null;
  error.value = null;
  if (!v) {
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const d = await apiCall<Detail>(`/v1/visits/${v}`);
    if (mine === seq) detail.value = d;
  } catch (e) {
    if (mine === seq) error.value = describe(e);
  } finally {
    if (mine === seq) loading.value = false;
  }
}, { immediate: true });

interface Step { at: string; key: string; text: string; by: string | null; tone: string; note?: string | null }
/** The visit's own steps, oldest first: what happened, when, and by whom. */
const steps = computed<Step[]>(() => {
  const d = detail.value;
  if (!d) return [];
  const v = d.visit;
  const out: Step[] = [];
  if (d.queue) out.push({ at: d.queue.arrivedAt, key: 'in', text: t('visits.detail.events.checkedIn', { label: d.queue.label }), by: null, tone: 'secondary' });
  if (d.queue?.calledAt) out.push({ at: d.queue.calledAt, key: 'called', text: t('visits.detail.events.called'), by: null, tone: 'secondary' });
  out.push({ at: v.startedAt, key: 'started', text: t('visits.detail.events.started'), by: v.practitionerName, tone: 'primary' });
  for (const x of d.versions) {
    out.push(x.kind === 'final'
      ? { at: x.signedAt, key: `v${x.version}`, text: t('visits.detail.events.signed', { n: x.version }), by: x.signedByName, tone: 'clinical-signed' }
      : { at: x.signedAt, key: `v${x.version}`, text: t('visits.detail.events.corrected', { n: x.version }), by: x.signedByName, tone: 'clinical-amended' });
  }
  for (const a of d.addenda) out.push({ at: a.createdAt, key: a.id, text: t(a.supplementaryPrescriptionId ? 'visits.detail.events.supplementary' : 'visits.detail.events.addendum'), by: a.authorName, tone: 'secondary' });
  if (v.closedAt) out.push({ at: v.closedAt, key: 'closed', text: t('visits.detail.events.closed'), by: null, tone: 'secondary' });
  if (v.cancelledAt) out.push({ at: v.cancelledAt, key: 'cancelled', text: t('visits.detail.events.cancelled'), by: null, tone: 'error', note: v.cancelReason });
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
});

const rxColor = { draft: 'clinical-draft', finalized: 'clinical-signed', cancelled: 'secondary' } as const;
/** A signed prescription says where the pharmacy stands: still to dispense, partly, done, or closed without handing out. */
const dispensed = (s: string) => ['finalized', 'partially_dispensed', 'dispensed', 'closed'].includes(s);
const payment = (i: NonNullable<Detail['invoice']>) => (i.status !== 'finalized' ? null : i.balanceMinor <= 0 ? 'paid' : i.paidMinor > 0 ? 'partial' : 'unpaid');
const canOpenPatient = computed(() => auth.can('patients.read') || auth.can('patients.read_limited'));
const close = () => { id.value = null; };
</script>

<template>
  <VDialog :model-value="Boolean(id)" max-width="760" scrollable @update:model-value="(v) => { if (!v) close(); }">
    <VCard data-testid="visit-detail">
      <VCardItem>
        <VCardTitle class="d-flex align-center flex-wrap ga-2 text-wrap">
          <span>{{ detail?.patient?.displayName ?? t('visits.detail.title') }}</span>
          <span v-if="detail?.patient" class="text-body-medium text-medium-emphasis">{{ detail.patient.mrn }}</span>
          <VChip v-if="detail" :color="ENCOUNTER_STATUS_COLOR[detail.visit.status]" variant="flat" size="small" data-testid="visit-status">{{ t(`clinical.encounter.status.${detail.visit.status}`) }}</VChip>
        </VCardTitle>
        <template #append><VBtn icon="mdi-close" variant="text" :title="t('actions.close')" :aria-label="t('actions.close')" @click="close" /></template>
      </VCardItem>
      <VCardText>
        <VProgressLinear v-if="loading" indeterminate class="mb-3" />
        <VAlert v-if="error" type="error" variant="tonal" density="compact" :text="error" />
        <template v-if="detail">
          <div class="d-flex flex-wrap ga-6 mb-4">
            <div><div class="text-label-medium text-medium-emphasis">{{ t('visits.detail.when') }}</div>{{ fmt.dateTime(detail.visit.startedAt) }}</div>
            <div><div class="text-label-medium text-medium-emphasis">{{ t('visits.detail.practitioner') }}</div>{{ detail.visit.practitionerName ?? '—' }}</div>
            <div v-if="detail.visit.siteName"><div class="text-label-medium text-medium-emphasis">{{ t('visits.detail.site') }}</div>{{ detail.visit.siteName }}</div>
            <div v-if="detail.visit.chiefComplaint"><div class="text-label-medium text-medium-emphasis">{{ t('visits.detail.complaint') }}</div>{{ detail.visit.chiefComplaint }}</div>
          </div>

          <h3 class="text-title-small mb-2">{{ t('visits.detail.timeline') }}</h3>
          <VTimeline density="compact" side="end" align="start" class="mb-4" data-testid="visit-timeline">
            <VTimelineItem v-for="s in steps" :key="s.key" size="x-small" :dot-color="s.tone">
              <div class="text-body-medium"><span class="font-weight-medium">{{ s.text }}</span> · {{ fmt.dateTime(s.at) }}<span v-if="s.by" class="text-medium-emphasis"> · {{ t('visits.detail.by', { name: s.by }) }}</span></div>
              <div v-if="s.note" class="text-body-small text-medium-emphasis">{{ s.note }}</div>
            </VTimelineItem>
          </VTimeline>

          <h3 class="text-title-small mb-2">{{ t('visits.detail.diagnoses') }}</h3>
          <div v-if="detail.diagnoses.length" class="mb-4">
            <div v-for="(d, n) in detail.diagnoses" :key="n" class="d-flex align-center ga-2">
              <VChip v-if="d.rank === 'primary'" size="x-small" color="primary" variant="flat">{{ t('clinical.dx.primary') }}</VChip>
              <span>{{ [d.code, d.display].filter(Boolean).join(' ') }}</span>
            </div>
          </div>
          <p v-else class="text-body-medium text-medium-emphasis mb-4">{{ t('visits.detail.noDiagnoses') }}</p>

          <h3 class="text-title-small mb-2">{{ t('visits.detail.prescriptions') }}</h3>
          <div v-if="detail.prescriptions.length" class="mb-4">
            <div v-for="r in detail.prescriptions" :key="r.id" class="d-flex align-center flex-wrap ga-2 mb-1" :data-testid="`visit-rx-${r.number}`">
              <span class="font-weight-medium">{{ r.number }}</span>
              <VChip size="x-small" :color="rxColor[r.status]" variant="flat">{{ t(`clinical.rx.status.${r.status}`) }}</VChip>
              <VChip v-if="dispensed(r.dispenseStatus)" size="x-small" :color="DISPENSE_STATUS_COLOR[r.dispenseStatus as DispenseStatus]" variant="tonal">{{ t(`pharmacy.status.${r.dispenseStatus}`) }}</VChip>
              <VChip v-if="r.supplementary" size="x-small" color="clinical-amended" variant="tonal">{{ t('clinical.rx.supplementaryChip') }}</VChip>
              <span class="text-body-small text-medium-emphasis">{{ t('visits.detail.lines', { n: r.items }) }}</span>
            </div>
          </div>
          <p v-else class="text-body-medium text-medium-emphasis mb-4">{{ t('visits.detail.noPrescriptions') }}</p>

          <template v-if="auth.can('billing.invoice.read')">
            <h3 class="text-title-small mb-2">{{ t('visits.detail.invoice') }}</h3>
            <div v-if="detail.invoice" class="d-flex align-center flex-wrap ga-3 mb-2" data-testid="visit-invoice">
              <span class="font-weight-medium">{{ detail.invoice.number ?? t('billing.invoice.draftNoNumber') }}</span>
              <VChip size="x-small" :color="INVOICE_STATUS_COLOR[detail.invoice.status]" variant="flat">{{ t(`billing.invoice.statuses.${detail.invoice.status}`) }}</VChip>
              <VChip v-if="payment(detail.invoice)" size="x-small" :color="payment(detail.invoice) === 'paid' ? 'success' : 'warning'" variant="tonal">{{ t(`visits.detail.payment.${payment(detail.invoice)}`) }}</VChip>
              <span class="text-body-medium">{{ t('visits.detail.total') }} {{ money.format(detail.invoice.totalMinor, detail.invoice.currency, detail.invoice.currencyDecimals) }}</span>
              <span v-if="detail.invoice.status === 'finalized'" class="text-body-medium text-medium-emphasis">{{ t('visits.detail.balance') }} {{ money.format(detail.invoice.balanceMinor, detail.invoice.currency, detail.invoice.currencyDecimals) }}</span>
              <VBtn size="small" variant="text" :to="`/invoices/${detail.invoice.id}`">{{ t('visits.detail.openInvoice') }}</VBtn>
            </div>
            <p v-else class="text-body-medium text-medium-emphasis">{{ t('visits.detail.noInvoice') }}</p>
          </template>
        </template>
      </VCardText>
      <VCardActions v-if="detail">
        <VBtn v-if="canOpenPatient && detail.patient" variant="text" :to="`/patients/${detail.patient.id}`">{{ t('visits.detail.openPatient') }}</VBtn>
        <VSpacer />
        <VBtn variant="text" @click="close">{{ t('actions.close') }}</VBtn>
        <VBtn color="primary" variant="flat" prepend-icon="mdi-stethoscope" :to="`/encounters/${detail.visit.id}`" data-testid="visit-open-record">{{ t('visits.detail.openRecord') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
