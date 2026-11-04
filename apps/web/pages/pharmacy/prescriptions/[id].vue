<script setup lang="ts">
import { DISPENSE_STATUS_COLOR, STALE_CODES, newRequestId, parseQuantity, toMilli, type Batch, type DispenseItem, type DispenseResult, type DispenseReview, type PickedMedication } from '~/composables/usePharmacy';

/**
 * UC-04 dispensing: review the prescription and the patient's allergies, take the batches the
 * system suggests (first expiry first) or others, hand out all or part, substitute with the
 * prescriber's approval, or close what will not be dispensed. The API re-checks everything.
 */
const { t } = useI18n();
const route = useRoute();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = usePharmacyErrors();
const howText = useRxHow();
const id = computed(() => String(route.params.id));
const canDispense = computed(() => auth.can('pharmacy.dispense'));

const review = ref<DispenseReview | null>(null);
const loadError = ref<string | null>(null);
useHead({ title: () => review.value?.prescription.number ?? t('nav.pharmacy') });

interface Draft {
  mode: 'prescribed' | 'choose' | 'substitute';
  medication: PickedMedication | null;
  batches: Batch[];
  qty: Record<string, string>;
  approvedBy: string | null;
  reason: string;
  loading: boolean;
}
const drafts = reactive<Record<string, Draft>>({});

/** Thousandths of a batch already taken by the other lines on this screen. */
function takenElsewhere(batchId: string, exceptItem: string): number {
  return Object.entries(drafts).reduce((sum, [itemId, d]) => (itemId === exceptItem ? sum : sum + (parseQuantity(d.qty[batchId] ?? '') ? toMilli(d.qty[batchId]!.replace(',', '.')) : 0)), 0);
}

/** First expiry first: fill what remains from the usable batches, after the other lines' share. */
function fefo(batches: Batch[], remaining: number, itemId: string): Record<string, string> {
  let left = toMilli(remaining);
  const out: Record<string, string> = {};
  for (const b of batches) {
    if (b.expired || left <= 0) continue;
    const take = Math.min(Math.max(toMilli(b.onHand) - takenElsewhere(b.id, itemId), 0), left);
    if (take > 0) out[b.id] = String(take / 1000);
    left -= take;
  }
  return out;
}

function resetDrafts() {
  for (const k of Object.keys(drafts)) delete drafts[k];
  for (const i of review.value?.items ?? []) {
    if (!i.open) continue;
    drafts[i.id] = i.medication
      ? { mode: 'prescribed', medication: null, batches: i.batches, qty: Object.fromEntries(i.plan.map((p) => [p.batchId, String(p.quantity)])), approvedBy: null, reason: '', loading: false }
      : { mode: 'choose', medication: null, batches: [], qty: {}, approvedBy: null, reason: '', loading: false };
  }
}

async function load() {
  loadError.value = null;
  try {
    review.value = await apiCall<DispenseReview>(`/v1/pharmacy/prescriptions/${id.value}`);
    resetDrafts();
  } catch (e) {
    loadError.value = describe(e);
  }
}
onMounted(load);

async function pick(item: DispenseItem, m: PickedMedication | null) {
  const d = drafts[item.id]!;
  d.medication = m;
  d.batches = [];
  d.qty = {};
  if (!m) return;
  d.loading = true;
  try {
    const r = await apiCall<{ batches: Batch[] }>('/v1/pharmacy/batches', { query: { medicationId: m.id } });
    d.batches = r.batches;
    d.qty = fefo(r.batches, item.remaining, item.id);
  } catch (e) {
    error.value = describe(e);
  } finally {
    d.loading = false;
  }
}
function substitute(item: DispenseItem, on: boolean) {
  const d = drafts[item.id]!;
  if (on) Object.assign(d, { mode: 'substitute', medication: null, batches: [], qty: {}, approvedBy: null, reason: '' });
  else Object.assign(d, { mode: 'prescribed', medication: null, batches: item.batches, qty: Object.fromEntries(item.plan.map((p) => [p.batchId, String(p.quantity)])), approvedBy: null, reason: '' });
}

const takenOf = (item: DispenseItem) => {
  const d = drafts[item.id];
  if (!d) return 0;
  return Object.values(d.qty).reduce((s, v) => s + (parseQuantity(v) ? toMilli(v.replace(',', '.')) : 0), 0) / 1000;
};
const isPartial = (item: DispenseItem) => takenOf(item) > 0 && toMilli(takenOf(item)) < toMilli(item.remaining);
function problem(item: DispenseItem): string | null {
  const d = drafts[item.id];
  if (!d) return null;
  for (const b of d.batches) {
    const v = (d.qty[b.id] ?? '').trim();
    if (!v) continue;
    const q = parseQuantity(v);
    if (!q) return t('pharmacy.quantityInvalid');
    if (b.expired) return t('pharmacy.errors.BATCH_EXPIRED', { batchNo: b.batchNo, expiryDate: b.expiryDate });
    // Every line of the screen together: two lines of one item share its batches.
    if (toMilli(q) + takenElsewhere(b.id, item.id) > toMilli(b.onHand)) return t('pharmacy.errors.STOCK_INSUFFICIENT', { batchNo: b.batchNo, onHand: fmt.value.number(b.onHand) });
  }
  if (toMilli(takenOf(item)) > toMilli(item.remaining)) return t('pharmacy.errors.DISPENSE_EXCEEDS_PRESCRIBED', { remaining: fmt.value.number(item.remaining) });
  if (d.mode === 'substitute' && takenOf(item) > 0 && (!d.approvedBy || d.reason.trim().length < 3)) return t('pharmacy.dispense.substituteNeeds');
  return null;
}

const reviewed = ref(false);
const closeRest = ref(false);
const closeReason = ref('');
const note = ref('');
const allergyMatches = ref<{ substance: string; item: string }[] | null>(null);
const overrideReason = ref('');
const requestId = ref(newRequestId());
const busy = ref(false);
const error = ref<string | null>(null);
const done = ref<DispenseResult | null>(null);

const lines = computed(() =>
  (review.value?.items ?? []).flatMap((i) => {
    const d = drafts[i.id];
    if (!d) return [];
    return d.batches
      .filter((b) => parseQuantity(d.qty[b.id] ?? ''))
      .map((b) => ({
        prescriptionItemId: i.id,
        batchId: b.id,
        quantity: parseQuantity(d.qty[b.id]!)!,
        ...(d.mode !== 'prescribed' && d.medication ? { medicationId: d.medication.id } : {}),
        ...(d.mode === 'substitute' && d.approvedBy ? { substitution: { approvedBy: d.approvedBy, reason: d.reason.trim() } } : {}),
      }));
  }),
);
// An allergy warning answers the lines it was raised for: changing them asks again.
watch(() => JSON.stringify(lines.value), () => {
  allergyMatches.value = null;
  overrideReason.value = '';
});
const leftAfter = computed(() => (review.value?.items ?? []).some((i) => i.open && toMilli(i.remaining) > toMilli(takenOf(i))));
const canSubmit = computed(() =>
  reviewed.value
  && (lines.value.length > 0 || (closeRest.value && closeReason.value.trim().length >= 3))
  && (!closeRest.value || (closeReason.value.trim().length >= 3 && leftAfter.value))
  && (review.value?.items ?? []).every((i) => !problem(i))
  && (!allergyMatches.value || overrideReason.value.trim().length >= 3));

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<DispenseResult>(`/v1/pharmacy/prescriptions/${id.value}/dispense`, {
      method: 'POST',
      body: {
        requestId: requestId.value,
        allergiesReviewed: true,
        ...(allergyMatches.value ? { allergyOverrideReason: overrideReason.value.trim() } : {}),
        note: note.value.trim() || null,
        lines: lines.value,
        ...(closeRest.value ? { closeRemainder: { reason: closeReason.value.trim() } } : {}),
      },
    });
    requestId.value = newRequestId();
    reviewed.value = false;
    closeRest.value = false;
    closeReason.value = '';
    note.value = '';
    allergyMatches.value = null;
    overrideReason.value = '';
    // Show the result once the screen shows the new state (status, remaining, history).
    try {
      await load();
    } finally {
      done.value = r;
    }
  } catch (e) {
    const err = e as { code?: string; matches?: { substance: string; item: string }[] };
    const message = describe(e);
    if (err.code && STALE_CODES.includes(err.code)) {
      // Someone else moved the stock or the prescription (or this form was already posted):
      // show what is true now, with a fresh request id, before anything is posted again.
      requestId.value = newRequestId();
      await load();
    }
    if (err.code === 'ALLERGY_WARNING') allergyMatches.value = err.matches ?? [];
    error.value = message;
  } finally {
    busy.value = false;
  }
}

const p = computed(() => review.value?.prescription);
const day = (d: string) => fmt.value.date(`${d}T12:00:00Z`);
</script>

<template>
  <VAlert v-if="loadError" type="error" variant="tonal" :text="loadError" />
  <div v-else-if="review && p">
    <div class="d-flex align-center flex-wrap ga-3 mb-2">
      <VBtn icon="mdi-arrow-left" variant="text" to="/pharmacy" :title="t('actions.back')" />
      <h1 class="text-h5">{{ p.number }}</h1>
      <VChip :color="DISPENSE_STATUS_COLOR[p.dispenseStatus]" variant="tonal" data-testid="rx-dispense-status">{{ t(`pharmacy.status.${p.dispenseStatus}`) }}</VChip>
      <VSpacer />
      <span class="text-body-2 text-medium-emphasis">{{ t('pharmacy.dispense.prescribedBy', { name: p.prescriberName, time: p.finalizedAt ? fmt.dateTime(p.finalizedAt) : '' }) }}</span>
    </div>

    <VCard v-if="review.patient" class="mb-4">
      <VCardText class="d-flex flex-wrap align-center ga-4">
        <div>
          <div class="text-subtitle-1 font-weight-bold">{{ review.patient.displayName }}</div>
          <div class="text-body-2 text-medium-emphasis">{{ review.patient.mrn }}<template v-if="review.patient.dateOfBirth"> · {{ day(review.patient.dateOfBirth) }}</template> · {{ t(`clinical.sex.${review.patient.sex}`) }}</div>
        </div>
        <VSpacer />
        <div data-testid="rx-allergies">
          <div class="text-caption text-medium-emphasis mb-1">{{ t('pharmacy.dispense.allergies') }}</div>
          <div v-if="review.allergies.length" class="d-flex flex-wrap ga-1">
            <VChip v-for="a in review.allergies" :key="a.id" size="small" color="clinical-allergy" variant="flat" prepend-icon="mdi-alert-octagon">{{ a.substance }}<template v-if="a.severity"> · {{ t(`clinical.allergy.severity.${a.severity}`) }}</template></VChip>
          </div>
          <div v-else class="text-body-2">{{ t(`pharmacy.dispense.allergyStatus.${review.patient.allergyStatus}`) }}</div>
        </div>
      </VCardText>
      <VCardText v-if="p.allergyReview?.overrideReason" class="pt-0 text-body-2">
        <VIcon icon="mdi-comment-alert-outline" size="small" class="mr-1" />{{ t('pharmacy.dispense.prescriberOverride', { reason: p.allergyReview.overrideReason }) }}
      </VCardText>
    </VCard>

    <VAlert v-if="p.status === 'cancelled'" type="warning" variant="tonal" class="mb-4" :text="t('pharmacy.dispense.cancelled', { reason: p.cancelReason ?? '' })" data-testid="rx-cancelled" />
    <VAlert v-if="p.closeReason" type="info" variant="tonal" class="mb-4" :text="t('pharmacy.dispense.closed', { reason: p.closeReason })" />
    <VAlert v-if="done" type="success" variant="tonal" class="mb-4" closable data-testid="dispense-done" @click:close="done = null">
      <div>{{ t('pharmacy.dispense.done', { number: done.number }) }}</div>
      <div v-if="done.invoice" class="text-body-2">{{ done.invoice.followUp ? t('pharmacy.dispense.chargedFollowUp') : t('pharmacy.dispense.charged') }}</div>
      <template #append>
        <VBtn v-if="done.lines.length" variant="flat" color="success" size="small" prepend-icon="mdi-label-outline" :href="`/print/label/${done.id}`" target="_blank" data-testid="print-label">{{ t('pharmacy.label.print') }}</VBtn>
      </template>
    </VAlert>
    <VAlert v-if="p.dispensable" :type="review.chargesMode === 'dispensed' ? 'info' : 'warning'" variant="tonal" density="compact" class="mb-4" :text="t(`pharmacy.dispense.charges.${review.chargesMode}`)" />
    <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" data-testid="dispense-error" @click:close="error = null" />

    <VCard v-for="i in review.items" :key="i.id" class="mb-3" :data-testid="`item-${i.id}`">
      <VCardItem>
        <VCardTitle class="text-body-1 font-weight-medium">{{ i.medicationName }} <span class="text-medium-emphasis">{{ [i.strength, i.form].filter(Boolean).join(' · ') }}</span></VCardTitle>
        <VCardSubtitle>{{ howText(i.how) }}</VCardSubtitle>
        <template #append>
          <div class="text-right text-body-2">
            <div>{{ t('pharmacy.dispense.prescribed') }}: <b>{{ i.prescribed === null ? '—' : fmt.number(i.prescribed) }}</b> {{ i.quantityUnit }}</div>
            <div>{{ t('pharmacy.dispense.dispensed') }}: {{ fmt.number(i.dispensed) }} · {{ t('pharmacy.dispense.remaining') }}: <b :data-testid="`remaining-${i.id}`">{{ fmt.number(i.remaining) }}</b></div>
          </div>
        </template>
      </VCardItem>
      <VCardText v-if="drafts[i.id] && canDispense">
        <template v-if="drafts[i.id]!.mode === 'choose'">
          <p class="text-body-2 mb-2">{{ t('pharmacy.dispense.chooseIntro') }}</p>
          <PharmacyMedicationPicker :model-value="drafts[i.id]!.medication" density="compact" :testid="`choose-${i.id}`" @update:model-value="(m: PickedMedication | null) => pick(i, m)" />
        </template>
        <template v-else-if="drafts[i.id]!.mode === 'substitute'">
          <VAlert type="warning" variant="tonal" density="compact" class="mb-3" :text="t('pharmacy.dispense.substituteIntro')" />
          <VRow dense>
            <VCol cols="12" md="5"><PharmacyMedicationPicker :model-value="drafts[i.id]!.medication" density="compact" :label="t('pharmacy.dispense.substituteWith')" :testid="`sub-item-${i.id}`" @update:model-value="(m: PickedMedication | null) => pick(i, m)" /></VCol>
            <VCol cols="12" md="3"><VSelect v-model="drafts[i.id]!.approvedBy" :items="review.approvers" item-title="name" item-value="id" density="compact" :label="t('pharmacy.dispense.approvedBy')" :data-testid="`sub-approver-${i.id}`" /></VCol>
            <VCol cols="12" md="4"><VTextField v-model="drafts[i.id]!.reason" density="compact" :label="t('pharmacy.dispense.substituteReason')" :data-testid="`sub-reason-${i.id}`" /></VCol>
          </VRow>
        </template>

        <VProgressLinear v-if="drafts[i.id]!.loading" indeterminate class="my-2" />
        <VTable v-if="drafts[i.id]!.batches.length" density="compact" class="mt-2">
          <thead>
            <tr>
              <th>{{ t('pharmacy.batch.no') }}</th>
              <th>{{ t('pharmacy.batch.expiry') }}</th>
              <th class="text-end">{{ t('pharmacy.batch.onHand') }}</th>
              <th style="width: 160px">{{ t('pharmacy.dispense.take') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(b, n) in drafts[i.id]!.batches" :key="b.id" :class="{ 'text-disabled': b.expired }">
              <td>
                {{ b.batchNo }}
                <VChip v-if="n === 0 && !b.expired" size="x-small" color="primary" variant="tonal" class="ml-1">{{ t('pharmacy.batch.fefo') }}</VChip>
                <VChip v-if="b.expired" size="x-small" color="error" variant="tonal" class="ml-1">{{ t('pharmacy.batch.expired') }}</VChip>
                <VChip v-else-if="b.nearExpiry" size="x-small" color="warning" variant="tonal" class="ml-1">{{ t('pharmacy.batch.nearExpiry', { n: b.daysToExpiry }) }}</VChip>
              </td>
              <td class="text-no-wrap">{{ day(b.expiryDate) }}</td>
              <td class="text-end">{{ fmt.number(b.onHand) }}</td>
              <td><VTextField v-model="drafts[i.id]!.qty[b.id]" density="compact" hide-details inputmode="decimal" :disabled="b.expired" :data-testid="`take-${b.batchNo}`" /></td>
            </tr>
          </tbody>
        </VTable>
        <p v-else-if="!drafts[i.id]!.loading && (drafts[i.id]!.mode === 'prescribed' || drafts[i.id]!.medication)" class="text-body-2 text-warning mt-2">{{ t('pharmacy.dispense.noStock') }}</p>
        <div class="d-flex flex-wrap align-center ga-3 mt-2">
          <span class="text-body-2">{{ t('pharmacy.dispense.toHandOut', { n: fmt.number(takenOf(i)), of: fmt.number(i.remaining) }) }}</span>
          <span v-if="problem(i)" class="text-body-2 text-error">{{ problem(i) }}</span>
          <span v-else-if="isPartial(i)" class="text-body-2 text-warning">{{ t('pharmacy.dispense.partial') }}</span>
          <VSpacer />
          <VBtn v-if="i.medicationId && drafts[i.id]!.mode === 'prescribed'" size="small" variant="text" prepend-icon="mdi-swap-horizontal" :data-testid="`substitute-${i.id}`" @click="substitute(i, true)">{{ t('pharmacy.dispense.substitute') }}</VBtn>
          <VBtn v-if="drafts[i.id]!.mode === 'substitute'" size="small" variant="text" @click="substitute(i, false)">{{ t('pharmacy.dispense.substituteCancel') }}</VBtn>
        </div>
      </VCardText>
    </VCard>

    <VCard v-if="p.dispensable && canDispense" class="mb-4">
      <VCardText>
        <VCheckbox v-model="reviewed" color="primary" hide-details :label="t('pharmacy.dispense.reviewed')" data-testid="dispense-reviewed" />
        <VAlert v-if="allergyMatches" type="error" variant="tonal" class="my-3" :title="t('pharmacy.dispense.allergyMatch')" data-testid="dispense-allergy">
          <div v-for="(m, n) in allergyMatches" :key="n">{{ t('pharmacy.dispense.allergyMatchLine', { item: m.item, substance: m.substance }) }}</div>
          <VTextField v-model="overrideReason" class="mt-2" density="compact" :label="t('pharmacy.dispense.overrideReason')" data-testid="dispense-override" />
        </VAlert>
        <VSwitch v-model="closeRest" color="primary" hide-details :label="t('pharmacy.dispense.closeRest')" data-testid="dispense-close" />
        <VTextField v-if="closeRest" v-model="closeReason" density="compact" :label="t('pharmacy.dispense.closeReason')" :hint="leftAfter ? '' : t('pharmacy.errors.NOTHING_TO_CLOSE')" persistent-hint data-testid="dispense-close-reason" />
        <VTextField v-model="note" density="compact" class="mt-3" :label="t('pharmacy.note')" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn color="primary" variant="flat" prepend-icon="mdi-pill" :disabled="!canSubmit" :loading="busy" data-testid="dispense-submit" @click="submit">{{ lines.length ? t('pharmacy.dispense.submit') : t('pharmacy.dispense.submitClose') }}</VBtn>
      </VCardActions>
    </VCard>

    <VCard v-if="review.dispenses.length">
      <VCardTitle class="text-subtitle-1">{{ t('pharmacy.dispense.history') }}</VCardTitle>
      <VList lines="two" density="compact">
        <VListItem v-for="d in review.dispenses" :key="d.id">
          <VListItemTitle>{{ d.number }} · {{ fmt.dateTime(d.at) }} · {{ d.dispensedByName }}</VListItemTitle>
          <VListItemSubtitle>
            <span v-for="l in d.lines" :key="l.id" class="mr-3">{{ l.name }} {{ l.strength }} × {{ fmt.number(l.quantity) }} ({{ l.batchNo }})<template v-if="l.substitution"> — {{ t('pharmacy.dispense.substitutedLine', { by: l.approvedByName ?? '', reason: l.substitutionReason ?? '' }) }}</template></span>
            <span v-if="d.closesRemainder">{{ t('pharmacy.dispense.restClosedBecause', { reason: d.closeReason ?? '' }) }}</span>
          </VListItemSubtitle>
          <template #append>
            <VBtn v-if="d.lines.length" size="small" variant="text" prepend-icon="mdi-label-outline" :href="`/print/label/${d.id}`" target="_blank">{{ t('pharmacy.label.print') }}</VBtn>
          </template>
        </VListItem>
      </VList>
    </VCard>
  </div>
</template>
