<script setup lang="ts">
import { DISPENSE_STATUS_COLOR } from '~/composables/usePharmacy';
import type { Allergy, AllergyStatus, PrescriptionRef, RxItem } from '~/composables/useClinical';

/**
 * Prescriptions inside the encounter (FR-RX-001…009).
 *  · Lines come from the clinic's medication catalog or free text.
 *  · Signing passes the allergy check: a match, or allergies never asked, is a HARD warning —
 *    the prescriber must give a reason, which is kept with the prescription (FR-RX-005).
 *  · A signed prescription is never edited: it is cancelled and prescribed again (FR-RX-009).
 *  · On a SIGNED visit (`supplementable`) a forgotten medicine is added as a supplementary prescription: a reason is
 *    asked first, and signing it writes an addendum on the visit (the visit itself is never changed).
 */
const props = withDefaults(defineProps<{ encounterId: string; prescriptions: PrescriptionRef[]; editable: boolean; allergies: Allergy[]; allergyStatus: AllergyStatus; supplementable?: boolean }>(), { supplementable: false });
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
const canPrescribe = computed(() => auth.can('prescriptions.create'));
const canSupplement = computed(() => props.supplementable && canPrescribe.value && auth.can('clinical.amend'));
/** A draft is edited while its visit accepts it: an ordinary one while the visit is open, a supplementary one once it is signed. */
const canEdit = (p: PrescriptionRef) => (p.supplementary ? canSupplement.value : props.editable);
const me = computed(() => auth.me.value?.userId);

interface Medication { id: string; name: string; genericName: string | null; form: string | null; strength: string | null; dispenseUnit: string | null; defaultRoute: string | null }
interface Draft { id: string; rowVersion: number; items: RxItem[]; dirty: boolean }
const drafts = reactive<Record<string, Draft>>({});
const error = ref<string | null>(null);
const busy = ref<string | null>(null);

const blank = (): RxItem => ({ medicationId: null, medicationName: null, form: null, strength: null, dose: null, doseUnit: null, frequency: null, route: null, duration: null, durationUnit: 'day', quantity: null, quantityUnit: null, asNeeded: false, instructions: null });

/** Load full drafts (with rowVersion) for the prescriber's own open prescriptions. */
watch(() => props.prescriptions.map((p) => `${p.id}:${p.status}`).join(','), async () => {
  for (const p of props.prescriptions) {
    if (p.status !== 'draft' || p.prescriberUserId !== me.value) {
      delete drafts[p.id];
      continue;
    }
    if (drafts[p.id]?.dirty) continue;
    try {
      const full = await apiCall<{ id: string; rowVersion: number; items: RxItem[] }>(`/v1/prescriptions/${p.id}`);
      drafts[p.id] = { id: p.id, rowVersion: full.rowVersion, items: full.items.length ? full.items.map((i) => ({ ...i })) : [blank()], dirty: !full.items.length };
    } catch (e) {
      error.value = describe(e);
    }
  }
}, { immediate: true });

async function create() {
  error.value = null;
  busy.value = 'new';
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/prescriptions`, { method: 'POST', body: { items: [] } });
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = null;
  }
}

const supplementOpen = ref(false);
const supplementError = ref<string | null>(null);
async function createSupplementary(reason: string) {
  if (busy.value === 'supplement') return; // :loading does not disable the button
  error.value = null;
  supplementError.value = null;
  busy.value = 'supplement';
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/supplementary-prescriptions`, { method: 'POST', body: { reason, items: [] } });
    supplementOpen.value = false;
    emit('changed');
  } catch (e) {
    supplementError.value = describe(e);
  } finally {
    busy.value = null;
  }
}

// ---- medication search per line ----
const medOptions = ref<Medication[]>([]);
let medTimer: ReturnType<typeof setTimeout> | undefined;
function searchMeds(q: string | null) {
  clearTimeout(medTimer);
  const term = (q ?? '').trim();
  if (term.length < 2) return;
  medTimer = setTimeout(async () => {
    try {
      medOptions.value = await apiCall<Medication[]>('/v1/medications', { query: { q: term, limit: 20 } });
    } catch {
      medOptions.value = [];
    }
  }, 250);
}
function pickMedication(d: Draft, item: RxItem, v: Medication | string | null) {
  d.dirty = true;
  if (v && typeof v === 'object') {
    Object.assign(item, { medicationId: v.id, medicationName: v.name, form: v.form, strength: v.strength, route: item.route ?? v.defaultRoute, quantityUnit: item.quantityUnit ?? v.dispenseUnit });
  } else {
    Object.assign(item, { medicationId: null, medicationName: v ? String(v) : null });
  }
}
const lineLabel = (i: RxItem) => i.medicationName ?? '';
const num = (v: unknown) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const clean = (i: RxItem) => ({
  medicationId: i.medicationId,
  medicationName: text(i.medicationName),
  form: text(i.form),
  strength: text(i.strength),
  dose: num(i.dose),
  doseUnit: text(i.doseUnit),
  frequency: text(i.frequency),
  route: text(i.route),
  duration: num(i.duration),
  durationUnit: i.duration ? i.durationUnit : null,
  quantity: num(i.quantity),
  quantityUnit: text(i.quantityUnit),
  asNeeded: i.asNeeded,
  instructions: text(i.instructions),
});

async function saveLines(d: Draft): Promise<boolean> {
  if (!d.dirty) return true;
  const items = d.items.filter((i) => i.medicationId || text(i.medicationName)).map(clean);
  try {
    const r = await apiCall<{ rowVersion: number; items: RxItem[] }>(`/v1/prescriptions/${d.id}/items`, { method: 'PUT', body: { items, rowVersion: d.rowVersion } });
    d.rowVersion = r.rowVersion;
    d.items = r.items.length ? r.items.map((i) => ({ ...i })) : [blank()];
    d.dirty = false;
    return true;
  } catch (e) {
    error.value = describe(e);
    return false;
  }
}
async function onSave(d: Draft) {
  error.value = null;
  busy.value = d.id;
  await saveLines(d);
  busy.value = null;
}
function removeLine(d: Draft, idx: number) {
  d.items.splice(idx, 1);
  if (!d.items.length) d.items.push(blank());
  d.dirty = true;
}

// ---- sign with allergy check ----
interface Check { allergyStatus: AllergyStatus; activeAllergies: Allergy[]; matches: { allergyId: string; substance: string; item: string }[]; overrideRequired: boolean }
const signing = ref<{ draft: Draft; check: Check } | null>(null);
const overrideReason = ref('');
const signError = ref<string | null>(null);
const incomplete = ref<string[]>([]);

async function startSign(d: Draft) {
  error.value = null;
  incomplete.value = [];
  busy.value = d.id;
  try {
    if (!(await saveLines(d))) return;
    const check = await apiCall<Check>(`/v1/prescriptions/${d.id}/allergy-check`);
    overrideReason.value = '';
    signError.value = null;
    signing.value = { draft: d, check };
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = null;
  }
}
async function sign() {
  if (!signing.value) return;
  const { draft, check } = signing.value;
  busy.value = 'sign';
  signError.value = null;
  try {
    await apiCall(`/v1/prescriptions/${draft.id}/finalize`, { method: 'POST', body: { allergiesReviewed: true, rowVersion: draft.rowVersion, ...(check.overrideRequired ? { overrideReason: overrideReason.value.trim() } : {}) } });
    signing.value = null;
    emit('changed');
  } catch (e) {
    const err = e as Record<string, unknown>;
    if (err.code === 'ALLERGY_WARNING') {
      // The record changed since the check (an allergy was added): show the hard warning.
      signing.value = { draft, check: { ...check, overrideRequired: true, matches: (err.matches as Check['matches']) ?? check.matches } };
      signError.value = t('clinical.rx.recheck');
    } else if (err.code === 'PRESCRIPTION_INCOMPLETE') {
      signing.value = null;
      incomplete.value = ((err.missing as { item: number; field: string }[]) ?? []).map((m) => t('clinical.rx.missingLine', { item: m.item, field: t(`clinical.rx.missingField.${m.field}`) }));
    } else signError.value = describe(e);
  } finally {
    busy.value = null;
  }
}

// ---- cancel ----
const cancelling = ref<PrescriptionRef | null>(null);
const cancelBusy = ref(false);
const cancelError = ref<string | null>(null);
async function cancel(reason: string) {
  if (!cancelling.value) return;
  cancelBusy.value = true;
  cancelError.value = null;
  try {
    await apiCall(`/v1/prescriptions/${cancelling.value.id}/cancel`, { method: 'POST', body: { reason } });
    cancelling.value = null;
    emit('changed');
  } catch (e) {
    cancelError.value = describe(e);
  } finally {
    cancelBusy.value = false;
  }
}
const statusColor = { draft: 'clinical-draft', finalized: 'clinical-signed', cancelled: 'secondary' } as const;
const DISPENSED = ['partially_dispensed', 'dispensed', 'closed'];
const summaryLine = (i: RxItem) => [i.strength, i.dose ? `${fmt.value.number(i.dose)} ${i.doseUnit ?? ''}`.trim() : null, i.frequency, i.route, i.duration ? `${fmt.value.number(i.duration)} ${t(`clinical.rx.durationUnit.${i.durationUnit ?? 'day'}`)}` : null, i.asNeeded ? t('clinical.rx.asNeeded') : null, i.quantity ? t('clinical.rx.qty', { n: fmt.value.number(i.quantity), unit: i.quantityUnit ?? '' }) : null].filter(Boolean).join(' · ');
const DURATION_UNITS = ['day', 'week', 'month'] as const;
</script>

<template>
  <VCard>
    <VCardTitle class="d-flex align-center text-subtitle-1">
      {{ t('clinical.rx.title') }}
      <VSpacer />
      <VBtn v-if="editable && canPrescribe" size="small" color="primary" variant="tonal" prepend-icon="mdi-plus" :loading="busy === 'new'" data-testid="rx-new" @click="create">{{ t('clinical.rx.new') }}</VBtn>
      <VBtn v-else-if="canSupplement" size="small" color="primary" variant="tonal" prepend-icon="mdi-plus" data-testid="rx-supplement" @click="supplementError = null; supplementOpen = true">{{ t('clinical.rx.supplementNew') }}</VBtn>
    </VCardTitle>
    <VCardText>
      <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-3" :text="error" />
      <VAlert v-if="incomplete.length" type="error" variant="tonal" density="compact" class="mb-3" :title="t('clinical.rx.incompleteTitle')">
        <div v-for="m in incomplete" :key="m">{{ m }}</div>
      </VAlert>
      <p v-if="!prescriptions.length" class="text-body-2 text-medium-emphasis">{{ t('clinical.rx.none') }}</p>

      <VCard v-for="p in prescriptions" :key="p.id" variant="outlined" class="mb-3">
        <VCardItem>
          <VCardTitle class="text-body-1 d-flex align-center flex-wrap ga-2">
            <span class="font-weight-medium">{{ p.number }}</span>
            <VChip size="x-small" :color="statusColor[p.status]" variant="flat">{{ t(`clinical.rx.status.${p.status}`) }}</VChip>
            <VChip v-if="p.dispenseStatus && DISPENSED.includes(p.dispenseStatus)" size="x-small" :color="DISPENSE_STATUS_COLOR[p.dispenseStatus]" variant="tonal" :data-testid="`rx-dispense-${p.number}`">{{ t(`pharmacy.status.${p.dispenseStatus}`) }}</VChip>
            <VChip v-if="p.supplementary" size="x-small" color="clinical-amended" variant="tonal" :data-testid="`rx-supplementary-${p.number}`">{{ t('clinical.rx.supplementaryChip') }}</VChip>
            <span v-if="p.finalizedAt" class="text-caption text-medium-emphasis">{{ fmt.dateTime(p.finalizedAt) }}</span>
          </VCardTitle>
          <p v-if="p.supplementary && p.supplementaryReason" class="text-caption text-medium-emphasis mt-1">{{ t('clinical.rx.supplementaryBecause', { reason: p.supplementaryReason }) }}</p>
          <template #append>
            <VBtn v-if="p.status === 'finalized'" size="small" variant="text" prepend-icon="mdi-printer" :href="`/print/prescription/${p.id}`" target="_blank">{{ t('clinical.rx.print') }}</VBtn>
            <VBtn v-if="p.status !== 'cancelled' && !(p.dispenseStatus === 'dispensed' || p.dispenseStatus === 'closed') && p.prescriberUserId === me && canPrescribe" size="small" variant="text" color="error" @click="cancelling = p">{{ t('clinical.rx.cancel') }}</VBtn>
          </template>
        </VCardItem>
        <VCardText>
          <!-- Draft editor (the prescriber's own draft) -->
          <template v-if="drafts[p.id] && canEdit(p)">
            <div v-for="(item, idx) in drafts[p.id]!.items" :key="idx" class="rx-line mb-3 pa-3 rounded border">
              <VRow dense>
                <VCol cols="12" md="5">
                  <VCombobox
                    :model-value="lineLabel(item)"
                    :items="medOptions"
                    item-title="name"
                    :label="t('clinical.rx.medication')"
                    density="compact"
                    variant="outlined"
                    hide-details
                    no-filter
                    :data-testid="`rx-med-${idx}`"
                    @update:search="searchMeds"
                    @update:model-value="(v: Medication | string | null) => pickMedication(drafts[p.id]!, item, v)"
                  >
                    <template #item="{ props: ip, item: m }"><VListItem v-bind="ip" :subtitle="[m.strength, m.form].filter(Boolean).join(' · ')" /></template>
                  </VCombobox>
                </VCol>
                <VCol cols="6" md="2"><VTextField v-model="item.strength" :label="t('clinical.rx.strength')" density="compact" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="3" md="2"><VTextField v-model="item.dose" type="number" :label="t('clinical.rx.dose')" density="compact" hide-details :data-testid="`rx-dose-${idx}`" @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="3" md="1"><VTextField v-model="item.doseUnit" :label="t('clinical.rx.doseUnit')" density="compact" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="12" md="2"><VTextField v-model="item.frequency" :label="t('clinical.rx.frequency')" density="compact" hide-details :data-testid="`rx-frequency-${idx}`" @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="6" md="2"><VTextField v-model="item.route" :label="t('clinical.rx.route')" density="compact" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="3" md="2"><VTextField v-model="item.duration" type="number" :label="t('clinical.rx.duration')" density="compact" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="3" md="2"><VSelect v-model="item.durationUnit" :items="DURATION_UNITS.map((u) => ({ value: u, title: t(`clinical.rx.durationUnit.${u}`) }))" density="compact" variant="outlined" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="6" md="2"><VTextField v-model="item.quantity" type="number" :label="t('clinical.rx.quantity')" density="compact" hide-details :data-testid="`rx-quantity-${idx}`" @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="6" md="2"><VTextField v-model="item.quantityUnit" :label="t('clinical.rx.quantityUnit')" density="compact" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="12" md="2"><VCheckbox v-model="item.asNeeded" :label="t('clinical.rx.asNeeded')" density="compact" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="11"><VTextField v-model="item.instructions" :label="t('clinical.rx.instructions')" density="compact" hide-details @update:model-value="drafts[p.id]!.dirty = true" /></VCol>
                <VCol cols="1" class="d-flex align-center"><VBtn icon="mdi-delete-outline" size="small" variant="text" :title="t('actions.delete')" @click="removeLine(drafts[p.id]!, idx)" /></VCol>
              </VRow>
            </div>
            <div class="d-flex flex-wrap ga-2">
              <VBtn size="small" variant="text" prepend-icon="mdi-plus" @click="drafts[p.id]!.items.push(blank()); drafts[p.id]!.dirty = true">{{ t('clinical.rx.addLine') }}</VBtn>
              <VSpacer />
              <VBtn size="small" variant="tonal" :disabled="!drafts[p.id]!.dirty" :loading="busy === p.id" @click="onSave(drafts[p.id]!)">{{ t('clinical.rx.saveDraft') }}</VBtn>
              <VBtn size="small" color="primary" variant="flat" prepend-icon="mdi-draw-pen" :loading="busy === p.id" data-testid="rx-sign" @click="startSign(drafts[p.id]!)">{{ t('clinical.rx.sign') }}</VBtn>
            </div>
          </template>
          <!-- Read-only lines -->
          <template v-else>
            <div v-for="(i, idx) in p.items" :key="idx" class="mb-1">
              <span class="font-weight-medium">{{ i.medicationName }}</span>
              <span class="text-body-2 text-medium-emphasis"> — {{ summaryLine(i) }}</span>
              <div v-if="i.instructions" class="text-body-2">{{ i.instructions }}</div>
            </div>
            <p v-if="p.cancelReason" class="text-caption text-medium-emphasis mt-1">{{ t('clinical.rx.cancelledBecause', { reason: p.cancelReason }) }}</p>
          </template>
        </VCardText>
      </VCard>
    </VCardText>

    <!-- Allergy check before signing -->
    <VDialog :model-value="Boolean(signing)" max-width="560" persistent>
      <VCard v-if="signing" :class="{ 'hard-warning': signing.check.overrideRequired }" data-testid="rx-sign-dialog">
        <VCardItem>
          <template #prepend><VIcon :icon="signing.check.overrideRequired ? 'mdi-alert-octagon' : 'mdi-shield-check-outline'" :color="signing.check.overrideRequired ? 'clinical-allergy' : 'success'" size="32" /></template>
          <VCardTitle class="text-wrap">{{ signing.check.overrideRequired ? t('clinical.rx.warnTitle') : t('clinical.rx.confirmTitle') }}</VCardTitle>
        </VCardItem>
        <VCardText>
          <VAlert v-if="signError" type="error" variant="tonal" density="compact" class="mb-3" :text="signError" />
          <template v-if="signing.check.matches.length">
            <p class="text-body-2 mb-2">{{ t('clinical.rx.warnMatches') }}</p>
            <VList density="compact" class="mb-3">
              <VListItem v-for="m in signing.check.matches" :key="m.allergyId + m.item" prepend-icon="mdi-alert" :title="t('clinical.rx.matchLine', { item: m.item, substance: m.substance })" />
            </VList>
          </template>
          <VAlert v-else-if="signing.check.allergyStatus === 'unknown'" type="warning" variant="tonal" class="mb-3" :text="t('clinical.rx.warnUnknown')" />
          <template v-if="!signing.check.overrideRequired">
            <p class="text-body-2 mb-2">{{ signing.check.activeAllergies.length ? t('clinical.rx.reviewList') : t('clinical.rx.reviewNone') }}</p>
            <div class="d-flex flex-wrap ga-1"><VChip v-for="a in signing.check.activeAllergies" :key="a.id" size="small" color="clinical-allergy" variant="tonal">{{ a.substance }}</VChip></div>
          </template>
          <VTextarea v-if="signing.check.overrideRequired" v-model="overrideReason" :label="t('clinical.rx.overrideReason')" :hint="t('clinical.rx.overrideHint')" persistent-hint rows="2" auto-grow class="mt-2" data-testid="rx-override-reason" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="signing = null">{{ t('actions.cancel') }}</VBtn>
          <VBtn :color="signing.check.overrideRequired ? 'clinical-allergy' : 'primary'" variant="flat" :disabled="signing.check.overrideRequired && overrideReason.trim().length < 3" :loading="busy === 'sign'" data-testid="rx-sign-confirm" @click="sign">
            {{ signing.check.overrideRequired ? t('clinical.rx.signAnyway') : t('clinical.rx.signReviewed') }}
          </VBtn>
        </VCardActions>
      </VCard>
    </VDialog>

    <ClinicalReasonDialog v-model="supplementOpen" :title="t('clinical.rx.supplementTitle')" :body="t('clinical.rx.supplementBody')" :label="t('clinical.rx.supplementReason')" :confirm="t('clinical.rx.supplementConfirm')" :min-length="10" :busy="busy === 'supplement'" :error="supplementError" data-testid="rx-supplement-dialog" @confirm="createSupplementary" />

    <ClinicalReasonDialog :model-value="Boolean(cancelling)" :title="t('clinical.rx.cancelTitle', { number: cancelling?.number ?? '' })" :body="t('clinical.rx.cancelBody')" :label="t('clinical.reason')" :confirm="t('clinical.rx.cancel')" color="error" :busy="cancelBusy" :error="cancelError" @update:model-value="(v) => { if (!v) cancelling = null; }" @confirm="cancel" />
  </VCard>
</template>

<style scoped>
.hard-warning {
  border-top: 6px solid rgb(var(--v-theme-clinical-allergy));
}
</style>
