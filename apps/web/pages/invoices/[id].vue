<script setup lang="ts">
import { CLAIM_STATUS_COLOR, INVOICE_STATUS_COLOR, newIdempotencyKey, taxLineLabel, type BillingOptions, type BillingService, type InvoiceLine, type InvoiceView, type PaymentRow } from '~/composables/useBilling';

/**
 * Invoice (UC-05). Draft: the visit's charges, reviewed and corrected by the cashier — a
 * missing price is shown and blocks finalization until someone authorized sets it. Final:
 * numbered, read-only; payments settle it; void or refund only with authorization and a reason.
 * With a guarantor (FR-BIL-014) each line is billed to the patient or the payer, as the contract
 * says or as the cashier records why; finalizing makes the payer's part a claim.
 */
const { t } = useI18n();
const route = useRoute();
const auth = useAuth();
const { fmt, bundle } = useLocalization();
const { format } = useMoney();
const describe = useBillingErrors();
const id = computed(() => String(route.params.id));

const view = ref<InvoiceView | null>(null);
const loadError = ref<string | null>(null);
const error = ref<string | null>(null);
const snackbar = ref<string | null>(null);
const { data: options } = useApi<BillingOptions>('/v1/billing/options');
async function load() {
  try {
    view.value = await apiCall<InvoiceView>(`/v1/invoices/${id.value}`);
    loadError.value = null;
  } catch (e) {
    loadError.value = describe(e);
  }
}
onMounted(load);
useHead({ title: () => view.value?.invoice.number ?? t('billing.invoice.title') });

const inv = computed(() => view.value?.invoice);
const money = (minor: number | null | undefined) => (inv.value ? format(minor, inv.value.currency, inv.value.currencyDecimals) : '');
const draft = computed(() => inv.value?.status === 'draft');
const canEdit = computed(() => draft.value && auth.can('billing.invoice.create'));
const canAuthorize = computed(() => auth.can('billing.void_refund.authorize'));
const problemFor = (lineId: string) => view.value?.problems.filter((p) => p.lineId === lineId).map((p) => t(`billing.problem.${p.code}`)) ?? [];
const blocking = computed(() => (view.value?.problems ?? []).length > 0);

const busy = ref<string | null>(null);
async function run(key: string, fn: () => Promise<unknown>, done?: string) {
  busy.value = key;
  error.value = null;
  try {
    await fn();
    await load();
    if (done) snackbar.value = done;
  } catch (e) {
    error.value = describe(e);
    if ((e as { code?: string }).code === 'STALE_RECORD') await load();
  } finally {
    busy.value = null;
  }
}
const rv = () => inv.value!.rowVersion;

// ---- lines ----
const qtyEdit = reactive<Record<string, string>>({});
function startQty(l: InvoiceLine) {
  qtyEdit[l.id] = String(l.quantity);
}
/** Enter and blur both end an edit: take the value once, and skip when nothing changed. */
async function saveQty(l: InvoiceLine) {
  const q = qtyEdit[l.id];
  if (q === undefined) return;
  delete qtyEdit[l.id];
  const quantity = q.replace(',', '.').trim();
  if (Number(quantity) === l.quantity) return;
  // Lowering a charge the visit generated is a discount: it is recorded with a reason.
  if (l.source !== 'manual' && Number(quantity) < l.quantity) {
    lowering.value = { line: l, quantity };
    return;
  }
  await run(`qty-${l.id}`, () => apiCall(`/v1/invoices/${id.value}/lines/${l.id}`, { method: 'PATCH', body: { quantity, rowVersion: rv() } }));
}
function removeLine(l: InvoiceLine) {
  if (l.source !== 'manual') {
    lowering.value = { line: l, quantity: null };
    return;
  }
  return run(`rm-${l.id}`, () => apiCall(`/v1/invoices/${id.value}/lines/${l.id}`, { method: 'DELETE', query: { rowVersion: rv() } }));
}
/** A visit charge being lowered (quantity) or removed (null), waiting for its reason. */
const lowering = ref<{ line: InvoiceLine; quantity: string | null } | null>(null);
const loweringError = ref<string | null>(null);
async function confirmLowering(reason: string) {
  const w = lowering.value;
  if (!w) return;
  loweringError.value = null;
  busy.value = 'lower';
  try {
    if (w.quantity === null) await apiCall(`/v1/invoices/${id.value}/lines/${w.line.id}`, { method: 'DELETE', query: { rowVersion: rv(), reason } });
    else await apiCall(`/v1/invoices/${id.value}/lines/${w.line.id}`, { method: 'PATCH', body: { quantity: w.quantity, reason, rowVersion: rv() } });
    lowering.value = null;
    await load();
  } catch (e) {
    loweringError.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const regenerate = () => run('regen', () => apiCall(`/v1/invoices/${id.value}/regenerate`, { method: 'POST', body: { rowVersion: rv() } }), t(inv.value?.encounterId ? 'billing.invoice.regenerated' : 'billing.invoice.refreshed'));

const services = ref<BillingService[]>([]);
interface MedPrice { id: string; name: string; strength: string | null; priceMinor: number | null }
const medications = ref<MedPrice[]>([]);
/** With a valid guarantor, the payer's prices are shown next to the self-pay ones (FR-BIL-002). */
const payerPrices = ref<Map<string, number | null>>(new Map());
const addOpen = ref(false);
const add = reactive({ kind: 'service' as 'service' | 'medication', itemId: null as string | null, quantity: '1' });
const replaceLine = ref<InvoiceLine | null>(null);
async function openAdd(replace: InvoiceLine | null = null) {
  replaceLine.value = replace;
  Object.assign(add, { kind: 'service', itemId: null, quantity: replace ? String(replace.quantity) : '1' });
  addOpen.value = true;
  try {
    const list = view.value?.guarantor?.valid && view.value.guarantor.priceList !== 'self_pay' ? view.value.guarantor.priceList : null;
    const [svc, meds, psvc, pmeds] = await Promise.all([
      apiCall<BillingService[]>('/v1/billing/services'),
      replace ? Promise.resolve([] as MedPrice[]) : apiCall<MedPrice[]>('/v1/billing/medication-prices'),
      list ? apiCall<BillingService[]>('/v1/billing/services', { query: { priceList: list } }) : Promise.resolve([] as BillingService[]),
      list && !replace ? apiCall<MedPrice[]>('/v1/billing/medication-prices', { query: { priceList: list } }) : Promise.resolve([] as MedPrice[]),
    ]);
    services.value = svc;
    medications.value = meds;
    payerPrices.value = new Map([...psvc, ...pmeds].map((x) => [x.id, x.priceMinor]));
  } catch (e) {
    error.value = describe(e);
  }
}
const priceLabel = (id: string, selfPay: number | null) => {
  const base = selfPay === null ? t('billing.price.none') : money(selfPay);
  const theirs = payerPrices.value.get(id);
  return theirs === null || theirs === undefined || theirs === selfPay ? base : `${base} · ${t('billing.payer.payerPrice', { price: money(theirs) })}`;
};
const addItems = computed(() =>
  add.kind === 'service'
    ? services.value.map((s) => ({ value: s.id, title: `${s.code} · ${s.name}`, subtitle: priceLabel(s.id, s.priceMinor) }))
    : medications.value.map((m) => ({ value: m.id, title: [m.name, m.strength].filter(Boolean).join(' '), subtitle: priceLabel(m.id, m.priceMinor) })),
);
async function submitAdd() {
  if (!add.itemId) return;
  await run('add', async () => {
    if (replaceLine.value) await apiCall(`/v1/invoices/${id.value}/lines/${replaceLine.value.id}`, { method: 'PATCH', body: { serviceId: add.itemId, quantity: add.quantity, rowVersion: rv() } });
    else await apiCall(`/v1/invoices/${id.value}/lines`, { method: 'POST', body: { [add.kind === 'service' ? 'serviceId' : 'medicationId']: add.itemId, quantity: add.quantity } });
    addOpen.value = false;
  });
}

// ---- price exception (authorized) ----
const exceptionFor = ref<InvoiceLine | null>(null);
const exception = reactive({ amount: null as number | null, reason: '' });
function openException(l: InvoiceLine) {
  exceptionFor.value = l;
  Object.assign(exception, { amount: l.unitPriceMinor, reason: '' });
}
async function submitException() {
  if (!exceptionFor.value || exception.amount === null) return;
  const l = exceptionFor.value;
  await run('exception', async () => {
    await apiCall(`/v1/invoices/${id.value}/lines/${l.id}/price-exception`, { method: 'POST', body: { unitPriceMinor: exception.amount, reason: exception.reason.trim(), rowVersion: rv() } });
    exceptionFor.value = null;
  });
}

// ---- finalize / void / pay / refund ----
const finalize = () => run('finalize', () => apiCall(`/v1/invoices/${id.value}/finalize`, { method: 'POST', body: { rowVersion: rv() } }), t('billing.invoice.finalizedMsg'));
const payOpen = ref(false);
async function paid(p: { receiptNumber: string; id: string }) {
  snackbar.value = t('billing.payment.recorded', { receipt: p.receiptNumber });
  lastReceipt.value = p.id;
  await load();
}
const lastReceipt = ref<string | null>(null);
const voidOpen = ref(false);
const voidError = ref<string | null>(null);
async function voidInvoice(reason: string) {
  voidError.value = null;
  busy.value = 'void';
  try {
    await apiCall(`/v1/invoices/${id.value}/void`, { method: 'POST', body: { reason } });
    voidOpen.value = false;
    await load();
  } catch (e) {
    voidError.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const refundFor = ref<PaymentRow | null>(null);
const refund = reactive({ amount: null as number | null, reason: '', key: '', paidOutBy: null as string | null });
const cashiers = computed(() => (options.value?.cashiers ?? []).map((c) => ({ value: c.id, title: c.displayName })));
const refundError = ref<string | null>(null);
function openRefund(p: PaymentRow) {
  refundFor.value = p;
  // The cashier who hands the money back: me when I close a drawer, otherwise chosen.
  const me = options.value?.cashiers.find((c) => c.id === auth.me.value?.userId)?.id ?? null;
  Object.assign(refund, { amount: p.amountMinor - p.refundedMinor, reason: '', key: newIdempotencyKey(), paidOutBy: me });
  refundError.value = null;
}
async function submitRefund() {
  if (!refundFor.value || !refund.amount) return;
  busy.value = 'refund';
  refundError.value = null;
  try {
    await apiCall(`/v1/payments/${refundFor.value.id}/refund`, { method: 'POST', body: { amountMinor: refund.amount, reason: refund.reason.trim(), idempotencyKey: refund.key, paidOutBy: refund.paidOutBy } });
    refundFor.value = null;
    await load();
  } catch (e) {
    refundError.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const methodLabel = (k: string) => options.value?.methods.find((m) => m.key === k)?.label ?? k;

// ---- guarantor & split (FR-BIL-014, UC-05) ----
/** The invoice has a guarantor, or a payer's part (shown even after the guarantor became invalid). */
const split = computed(() => Boolean(inv.value?.payerId) || (view.value?.payerPortionMinor ?? 0) > 0);
const showGuarantor = computed(() => split.value || (draft.value && (view.value?.enrolments.length ?? 0) > 0));
const generalProblems = computed(() => (view.value?.problems ?? []).filter((p) => p.lineId === null).map((p) => t(`billing.problem.${p.code}`)));
const payerDialog = ref(false);
const payerChoice = ref<string | null>(null);
function openPayer() {
  payerChoice.value = inv.value?.patientPayerId ?? null;
  payerDialog.value = true;
}
const choosePayer = () =>
  run('payer', async () => {
    await apiCall(`/v1/invoices/${id.value}/payer`, { method: 'PUT', body: { patientPayerId: payerChoice.value, rowVersion: rv() } });
    payerDialog.value = false;
  }, t('billing.payer.guarantorSet'));
const reallocate = () => run('allocate', () => apiCall(`/v1/invoices/${id.value}/allocate`, { method: 'POST', body: { rowVersion: rv() } }), t('billing.payer.reallocated'));
const coveredLabel = (c: string) => (c === 'medication' ? t('billing.invoice.kindMedication') : t(`billing.service.categories.${c}`));
/**
 * A line billed against the contract goes back without a reason; moving it away needs one, and
 * sending the payer a charge its contract does not cover needs an authorizer. With a guarantor
 * that does not cover the date, nothing moves (choose another guarantor or bill the patient).
 */
const canMove = (l: InvoiceLine) => Boolean(canEdit.value && inv.value?.payerId && view.value?.guarantor?.valid && (l.payerOverrideReason || l.payer === 'payer' || canAuthorize.value));
const moving = ref<InvoiceLine | null>(null);
/** Kept apart from `moving` so the dialog's title does not change while it closes. */
const movingOpen = ref(false);
const movingError = ref<string | null>(null);
async function moveLine(l: InvoiceLine) {
  const to = l.payer === 'payer' ? 'patient' : 'payer';
  movingError.value = null;
  moving.value = l;
  if (l.payerOverrideReason) {
    busy.value = `party-${l.id}`;
    try {
      await apiCall(`/v1/invoices/${id.value}/lines/${l.id}/payer`, { method: 'PUT', body: { payer: to, rowVersion: rv() } });
      await load();
    } catch (e) {
      // The contract changed meanwhile: going back is now itself against it — ask why.
      if ((e as { code?: string }).code === 'REASON_REQUIRED') movingOpen.value = true;
      else error.value = describe(e);
    } finally {
      busy.value = null;
    }
    return;
  }
  movingOpen.value = true;
}
async function confirmMove(reason: string) {
  const l = moving.value;
  if (!l) return;
  busy.value = 'move';
  movingError.value = null;
  try {
    await apiCall(`/v1/invoices/${id.value}/lines/${l.id}/payer`, { method: 'PUT', body: { payer: l.payer === 'payer' ? 'patient' : 'payer', reason, rowVersion: rv() } });
    movingOpen.value = false;
    await load();
  } catch (e) {
    movingError.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const payerPayOpen = ref(false);
/** Today on the clinic's calendar (a submission is never dated in the future). */
const today = new Intl.DateTimeFormat('en-CA', { timeZone: bundle.value.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const submitOpen = ref(false);
const submitForm = reactive({ date: today, reference: '' });
function openSubmit() {
  Object.assign(submitForm, { date: view.value?.claim?.submittedOn ?? today, reference: view.value?.claim?.submissionRef ?? '' });
  submitOpen.value = true;
}
const submitClaim = () =>
  run('submit', async () => {
    await apiCall(`/v1/billing/claims/${view.value!.claim!.id}/submit`, { method: 'POST', body: { submittedOn: submitForm.date, reference: submitForm.reference.trim() || null } });
    submitOpen.value = false;
  }, t('billing.claim.submittedMsg'));
const writeOffOpen = ref(false);
const writeOffError = ref<string | null>(null);
async function writeOff(reason: string) {
  busy.value = 'writeoff';
  writeOffError.value = null;
  try {
    await apiCall(`/v1/billing/claims/${view.value!.claim!.id}/write-off`, { method: 'POST', body: { reason } });
    writeOffOpen.value = false;
    await load();
  } catch (e) {
    writeOffError.value = describe(e);
  } finally {
    busy.value = null;
  }
}
const sourceIcon: Record<InvoiceLine['source'], string> = { encounter_default: 'mdi-stethoscope', procedure: 'mdi-medical-bag', prescription: 'mdi-pill', dispense: 'mdi-pill-multiple', manual: 'mdi-pencil-plus-outline' };
const ratePct = (bp: number) => `${(bp / 100).toLocaleString()}%`;
</script>

<template>
  <VAlert v-if="loadError" type="error" variant="tonal" :text="loadError" />
  <template v-else-if="view && inv">
    <div class="d-flex align-center flex-wrap ga-3 mb-4">
      <VBtn icon="mdi-arrow-left" variant="text" to="/cashier" :title="t('actions.back')" />
      <h1 class="text-h5" data-testid="invoice-title">{{ inv.number ?? t('billing.invoice.draftTitle') }}</h1>
      <VChip :color="INVOICE_STATUS_COLOR[inv.status]" variant="flat" data-testid="invoice-status">{{ t(`billing.invoice.statuses.${inv.status}`) }}</VChip>
      <VSpacer />
      <VBtn v-if="inv.status !== 'draft'" variant="text" prepend-icon="mdi-printer" :href="`/print/invoice/${inv.id}`" target="_blank" data-testid="invoice-print">{{ t('billing.invoice.print') }}</VBtn>
      <VBtn v-if="inv.status !== 'void' && canAuthorize" variant="text" color="error" @click="voidOpen = true">{{ t('billing.invoice.void') }}</VBtn>
    </div>

    <VCard v-if="view.patient" class="mb-4 patient-band" variant="flat" color="clinical-patient-band">
      <VCardText class="d-flex flex-wrap align-center ga-4">
        <div>
          <div class="text-h6">{{ view.patient.displayName }}</div>
          <div class="text-body-2 text-medium-emphasis">{{ t('clinical.patient.mrn') }} {{ view.patient.mrn }}<template v-if="view.patient.phone"> · {{ view.patient.phone }}</template></div>
        </div>
        <VSpacer />
        <div class="text-body-2 text-right">
          <div>{{ t('billing.invoice.serviceDate') }}: {{ fmt.date(`${inv.serviceDate}T12:00:00Z`) }}</div>
          <div v-if="inv.encounterId"><NuxtLink v-if="auth.can('clinical.read')" :to="`/encounters/${inv.encounterId}`">{{ t('billing.invoice.fromVisit') }}</NuxtLink><span v-else>{{ t('billing.invoice.fromVisit') }}</span></div>
        </div>
      </VCardText>
    </VCard>

    <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-4" closable :text="error" @click:close="error = null" />
    <VAlert v-if="draft && view.pendingDispense > 0" type="info" variant="tonal" class="mb-4" :text="t('billing.invoice.pendingDispense', { n: view.pendingDispense })" data-testid="invoice-pending-dispense" />
    <VAlert v-if="inv.status === 'void'" type="info" variant="tonal" class="mb-4" :text="t('billing.invoice.voidedBecause', { reason: inv.voidReason ?? '' })" />
    <VAlert v-if="draft && blocking" type="warning" variant="tonal" class="mb-4" :title="t('billing.invoice.needsAttention')" data-testid="invoice-problems">
      {{ canAuthorize ? t('billing.invoice.needsAttentionAdmin') : t('billing.invoice.needsAttentionCashier') }}
      <div v-for="p in generalProblems" :key="p" class="mt-1">{{ p }}</div>
    </VAlert>

    <VRow>
      <VCol cols="12" lg="8">
        <VCard>
          <VCardTitle class="d-flex align-center flex-wrap ga-2 text-subtitle-1">
            {{ t('billing.invoice.lines') }}
            <VSpacer />
            <template v-if="canEdit">
              <VBtn size="small" variant="text" prepend-icon="mdi-refresh" :loading="busy === 'regen'" data-testid="invoice-regenerate" @click="regenerate">{{ inv.encounterId ? t('billing.invoice.regenerate') : t('billing.invoice.refresh') }}</VBtn>
              <VBtn size="small" variant="tonal" color="primary" prepend-icon="mdi-plus" data-testid="line-add" @click="openAdd()">{{ t('billing.invoice.addLine') }}</VBtn>
            </template>
          </VCardTitle>
          <VTable density="comfortable">
            <thead>
              <tr>
                <th style="min-width: 240px">{{ t('billing.invoice.item') }}</th>
                <th class="text-right">{{ t('billing.invoice.qty') }}</th>
                <th class="text-right">{{ t('billing.invoice.unitPrice') }}</th>
                <th class="text-right">{{ t('billing.invoice.tax') }}</th>
                <th class="text-right">{{ t('billing.invoice.lineTotal') }}</th>
                <th v-if="split">{{ t('billing.payer.billedTo') }}</th>
                <th v-if="canEdit" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="l in view.lines" :key="l.id" :class="{ 'line-problem': problemFor(l.id).length }" :data-testid="`line-${l.description}`">
                <td>
                  <VIcon :icon="sourceIcon[l.source]" size="small" class="mr-1 text-medium-emphasis" :title="t(`billing.invoice.source.${l.source}`)" />
                  <span v-if="l.code" class="text-caption text-medium-emphasis mr-1">{{ l.code }}</span>{{ l.description }}
                  <VChip v-if="l.priceSource === 'exception'" size="x-small" color="warning" variant="tonal" class="ml-1" :title="l.priceExceptionReason ?? undefined">{{ t('billing.invoice.exceptionPrice') }}</VChip>
                  <div v-for="p in problemFor(l.id)" :key="p" class="text-caption text-error">{{ p }}</div>
                </td>
                <td class="text-right" style="width: 120px">
                  <VTextField v-if="qtyEdit[l.id] !== undefined" v-model="qtyEdit[l.id]" density="compact" hide-details autofocus inputmode="decimal" @keydown.enter="saveQty(l)" @blur="saveQty(l)" />
                  <span v-else :class="{ 'editable': canEdit }" @click="canEdit && startQty(l)">{{ l.quantity.toLocaleString() }}</span>
                </td>
                <td class="text-right">{{ l.unitPriceMinor === null ? '—' : money(l.unitPriceMinor) }}</td>
                <td class="text-right text-caption">{{ l.taxRateBp ? `${ratePct(l.taxRateBp)}${l.taxInclusive ? ` ${t('billing.tax.inclusiveShort')}` : ''}` : '' }}</td>
                <td class="text-right font-weight-medium">{{ l.unitPriceMinor === null ? '—' : money(l.totalMinor) }}</td>
                <td v-if="split" class="text-no-wrap" :data-testid="`line-party-${l.description}`">
                  <VChip size="small" :color="l.payer === 'payer' ? 'primary' : undefined" variant="tonal" :prepend-icon="l.payer === 'payer' ? 'mdi-shield-check-outline' : 'mdi-account-outline'">{{ l.payer === 'payer' ? t('billing.payer.partyPayer') : t('billing.payer.partyPatient') }}</VChip>
                  <VBtn v-if="canMove(l)" icon="mdi-swap-horizontal" size="x-small" variant="text" :title="l.payerOverrideReason ? t('billing.payer.backToContract') : t('billing.payer.moveLine')" :loading="busy === `party-${l.id}`" :data-testid="`line-move-${l.description}`" @click="moveLine(l)" />
                  <div v-if="l.payerOverrideReason" class="text-caption text-medium-emphasis text-wrap" style="max-width: 180px">{{ t('billing.payer.overridden', { reason: l.payerOverrideReason }) }}</div>
                </td>
                <td v-if="canEdit" class="text-right text-no-wrap">
                  <VBtn v-if="l.unitPriceMinor === null && l.itemKind === 'other'" size="small" variant="tonal" :data-testid="`line-replace-${l.description}`" @click="openAdd(l)">{{ t('billing.invoice.chooseService') }}</VBtn>
                  <VBtn v-if="canAuthorize" size="small" variant="text" :data-testid="`line-exception-${l.description}`" @click="openException(l)">{{ t('billing.invoice.setPrice') }}</VBtn>
                  <VBtn icon="mdi-delete-outline" size="small" variant="text" :title="t('actions.delete')" :loading="busy === `rm-${l.id}`" @click="removeLine(l)" />
                </td>
              </tr>
              <tr v-if="!view.lines.length"><td :colspan="5 + (canEdit ? 1 : 0) + (split ? 1 : 0)" class="text-medium-emphasis">{{ t('billing.invoice.noLines') }}</td></tr>
            </tbody>
          </VTable>
        </VCard>
      </VCol>

      <VCol cols="12" lg="4">
        <VCard v-if="showGuarantor" class="mb-4" data-testid="invoice-guarantor">
          <VCardTitle class="d-flex align-center text-subtitle-1">
            {{ t('billing.payer.guarantor') }}
            <VSpacer />
            <VBtn v-if="canEdit" size="small" variant="text" prepend-icon="mdi-shield-edit-outline" data-testid="guarantor-change" @click="openPayer">{{ t('billing.payer.change') }}</VBtn>
          </VCardTitle>
          <VCardText>
            <template v-if="view.guarantor">
              <div class="font-weight-medium" data-testid="guarantor-name">{{ view.guarantor.payerName }}</div>
              <!-- Once final, the claim keeps the member and plan as they were at finalization. -->
              <div class="text-body-2">{{ t('billing.payer.member') }} {{ view.claim?.memberId ?? view.guarantor.memberId }}<template v-if="view.claim ? view.claim.plan : view.guarantor.plan"> · {{ view.claim ? view.claim.plan : view.guarantor.plan }}</template></div>
              <div v-if="view.guarantor.valid || !draft" class="text-caption text-medium-emphasis mt-1">{{ t('billing.payer.covers') }}: {{ view.guarantor.covered.map(coveredLabel).join(', ') || '—' }}</div>
              <VAlert v-else type="warning" variant="tonal" density="compact" class="mt-2" :text="t(`billing.payer.problems.${view.guarantor.problem}`)" data-testid="guarantor-invalid" />
              <VBtn v-if="canEdit" size="small" variant="text" class="mt-1 px-0" prepend-icon="mdi-swap-vertical" :loading="busy === 'allocate'" data-testid="guarantor-reallocate" @click="reallocate">{{ t('billing.payer.reallocate') }}</VBtn>
            </template>
            <template v-else>
              <div>{{ t('billing.payer.selfPay') }}</div>
              <div v-if="draft" class="text-caption text-medium-emphasis">{{ view.enrolments.some((e) => e.valid) ? t('billing.payer.chooseHint') : t('billing.payer.noneValid') }}</div>
            </template>
          </VCardText>
        </VCard>

        <VCard class="mb-4" data-testid="invoice-totals">
          <VCardText>
            <div class="d-flex mb-1"><span>{{ t('billing.invoice.subtotal') }}</span><VSpacer /><span>{{ money(inv.subtotalMinor) }}</span></div>
            <div v-for="tx in view.taxSummary" :key="`${tx.taxKey}-${tx.rateBp}`" class="d-flex mb-1 text-body-2">
              <span>{{ taxLineLabel(tx.label, tx.taxKey, tx.rateBp) }}<template v-if="tx.inclusive"> ({{ t('billing.tax.included') }})</template></span><VSpacer /><span>{{ money(tx.taxMinor) }}</span>
            </div>
            <VDivider class="my-2" />
            <div class="d-flex text-h6"><span>{{ t('billing.invoice.total') }}</span><VSpacer /><span data-testid="invoice-total">{{ money(inv.totalMinor) }}</span></div>
            <template v-if="split">
              <div class="d-flex mt-2 text-body-2"><span>{{ t('billing.payer.payerPart') }}</span><VSpacer /><span data-testid="invoice-payer-part">{{ money(view.payerPortionMinor) }}</span></div>
              <div class="d-flex text-body-2"><span>{{ t('billing.payer.patientPart') }}</span><VSpacer /><span data-testid="invoice-patient-part">{{ money(view.patientPortionMinor) }}</span></div>
            </template>
            <div class="d-flex mt-2"><span>{{ draft ? t('billing.invoice.deposits') : split ? t('billing.payer.patientPaid') : t('billing.invoice.paid') }}</span><VSpacer /><span>{{ money(split ? view.patientPaidMinor : view.paidMinor) }}</span></div>
            <div v-if="draft && split" class="d-flex text-body-2" :class="{ 'text-error': view.patientBalanceMinor < 0 }"><span>{{ t('billing.payer.patientToPay') }}</span><VSpacer /><span data-testid="invoice-patient-to-pay">{{ money(view.patientBalanceMinor) }}</span></div>
            <div v-if="inv.status === 'finalized'" class="d-flex text-subtitle-1 font-weight-medium" :class="view.patientBalanceMinor > 0 ? 'text-error' : 'text-success'"><span>{{ split ? t('billing.payer.patientBalance') : t('billing.invoice.balance') }}</span><VSpacer /><span data-testid="invoice-balance">{{ money(view.patientBalanceMinor) }}</span></div>
          </VCardText>
          <VCardActions class="flex-wrap ga-2">
            <VBtn v-if="canEdit" color="primary" variant="flat" block :disabled="blocking" :loading="busy === 'finalize'" data-testid="invoice-finalize" @click="finalize">{{ t('billing.invoice.finalize') }}</VBtn>
            <VBtn v-if="auth.can('billing.payment.record') && inv.status === 'finalized' && view.patientBalanceMinor > 0" color="success" variant="flat" block prepend-icon="mdi-cash" data-testid="invoice-pay" @click="payOpen = true">{{ t('billing.payment.record') }}</VBtn>
            <VBtn v-if="auth.can('billing.payment.record') && draft" variant="tonal" block prepend-icon="mdi-cash-plus" data-testid="invoice-deposit" @click="payOpen = true">{{ t('billing.payment.deposit') }}</VBtn>
            <VBtn v-if="lastReceipt" variant="text" block prepend-icon="mdi-printer" :href="`/print/receipt/${lastReceipt}`" target="_blank" data-testid="receipt-print-last">{{ t('billing.payment.printReceipt') }}</VBtn>
          </VCardActions>
        </VCard>

        <VCard v-if="view.claim" class="mb-4" data-testid="invoice-claim">
          <VCardTitle class="d-flex align-center text-subtitle-1">
            {{ t('billing.claim.title') }}
            <VSpacer />
            <VChip size="small" :color="CLAIM_STATUS_COLOR[view.claim.status]" variant="tonal" data-testid="claim-status">{{ t(`billing.claim.statuses.${view.claim.status}`) }}</VChip>
          </VCardTitle>
          <VCardText class="text-body-2">
            <div class="d-flex"><span>{{ t('billing.claim.amount') }}</span><VSpacer /><span>{{ money(view.claim.amountMinor) }}</span></div>
            <div class="d-flex"><span>{{ t('billing.claim.paid') }}</span><VSpacer /><span>{{ money(view.claim.paidMinor) }}</span></div>
            <div v-if="view.claim.writtenOffMinor" class="d-flex"><span>{{ t('billing.claim.writtenOff') }}</span><VSpacer /><span>{{ money(view.claim.writtenOffMinor) }}</span></div>
            <div class="d-flex font-weight-medium" :class="view.claim.outstandingMinor > 0 ? 'text-error' : 'text-success'"><span>{{ t('billing.claim.outstanding') }}</span><VSpacer /><span data-testid="claim-outstanding">{{ money(view.claim.outstandingMinor) }}</span></div>
            <div v-if="view.claim.submittedOn" class="text-caption text-medium-emphasis mt-1">{{ t('billing.claim.submittedOn', { date: fmt.date(`${view.claim.submittedOn}T12:00:00Z`) }) }}<template v-if="view.claim.submissionRef"> · {{ view.claim.submissionRef }}</template></div>
            <div v-if="view.claim.writeOffReason" class="text-caption text-medium-emphasis">{{ t('billing.claim.writeOffBecause', { reason: view.claim.writeOffReason }) }}</div>
          </VCardText>
          <VCardActions class="flex-wrap ga-1">
            <VBtn v-if="auth.can('billing.invoice.create')" size="small" variant="text" prepend-icon="mdi-file-document-multiple-outline" :href="`/print/claim/${view.claim.id}`" target="_blank" data-testid="claim-pack">{{ t('billing.claim.pack') }}</VBtn>
            <VBtn v-if="auth.can('billing.invoice.create') && view.claim.status !== 'void' && view.claim.status !== 'written_off'" size="small" variant="text" prepend-icon="mdi-send-check-outline" data-testid="claim-submit" @click="openSubmit">{{ view.claim.submittedOn ? t('billing.claim.editSubmission') : t('billing.claim.submit') }}</VBtn>
            <VBtn v-if="auth.can('billing.payment.record') && inv.status === 'finalized' && view.claim.outstandingMinor > 0" size="small" variant="tonal" color="success" prepend-icon="mdi-bank-transfer-in" data-testid="claim-pay" @click="payerPayOpen = true">{{ t('billing.claim.recordPayment') }}</VBtn>
            <VBtn v-if="canAuthorize && inv.status === 'finalized' && view.claim.outstandingMinor > 0" size="small" variant="text" color="error" data-testid="claim-write-off" @click="writeOffError = null; writeOffOpen = true">{{ t('billing.claim.writeOff') }}</VBtn>
          </VCardActions>
        </VCard>

        <VCard>
          <VCardTitle class="text-subtitle-1">{{ t('billing.payment.history') }}</VCardTitle>
          <VList v-if="view.payments.length" density="compact" lines="two">
            <VListItem v-for="p in view.payments" :key="p.id">
              <VListItemTitle>
                <span :class="p.kind === 'refund' ? 'text-error' : ''">{{ p.kind === 'refund' ? '−' : '' }}{{ money(p.amountMinor) }}</span>
                · {{ methodLabel(p.method) }}
                <VChip v-if="p.kind === 'refund'" size="x-small" color="error" variant="tonal" class="ml-1">{{ t('billing.payment.refund') }}</VChip>
                <VChip v-if="p.party === 'payer'" size="x-small" color="primary" variant="tonal" class="ml-1">{{ t('billing.payer.partyPayer') }}</VChip>
              </VListItemTitle>
              <VListItemSubtitle>{{ p.receiptNumber }} · {{ fmt.dateTime(p.receivedAt) }} · {{ p.receivedByName }}<template v-if="p.reference"> · {{ p.reference }}</template><template v-if="p.reason"> · {{ p.reason }}</template></VListItemSubtitle>
              <template #append>
                <VBtn icon="mdi-printer" size="small" variant="text" :href="`/print/receipt/${p.id}`" target="_blank" :title="t('billing.payment.printReceipt')" />
                <VBtn v-if="p.kind === 'payment' && canAuthorize && p.refundedMinor < p.amountMinor && inv.status !== 'void'" size="small" variant="text" color="error" @click="openRefund(p)">{{ t('billing.payment.refund') }}</VBtn>
              </template>
            </VListItem>
          </VList>
          <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('billing.payment.none') }}</VCardText>
        </VCard>
      </VCol>
    </VRow>

    <BillingPaymentDialog v-model="payOpen" :invoice-id="inv.id" :currency="inv.currency" :decimals="inv.currencyDecimals" :balance-minor="view.patientBalanceMinor" :draft="draft" :options="options ?? null" @paid="paid" />
    <BillingPaymentDialog v-if="view.claim" v-model="payerPayOpen" :invoice-id="inv.id" :currency="inv.currency" :decimals="inv.currencyDecimals" :balance-minor="view.claim.outstandingMinor" :draft="false" :options="options ?? null" party="payer" :payer-name="view.guarantor?.payerName ?? ''" @paid="paid" />

    <VDialog v-model="payerDialog" max-width="560">
      <VCard data-testid="guarantor-dialog">
        <VCardTitle>{{ t('billing.payer.chooseTitle') }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 mb-3">{{ t('billing.payer.chooseBody') }}</p>
          <VRadioGroup v-model="payerChoice" hide-details>
            <VRadio :value="null" :label="t('billing.payer.selfPay')" data-testid="guarantor-self" />
            <VRadio v-for="e in view.enrolments" :key="e.patientPayerId" :value="e.patientPayerId" :disabled="!e.valid" :data-testid="`guarantor-${e.payerCode}`">
              <template #label>
                <div>
                  <div>{{ e.payerName }} · {{ e.memberId }}<template v-if="e.plan"> · {{ e.plan }}</template></div>
                  <div class="text-caption" :class="e.valid ? 'text-medium-emphasis' : 'text-warning'">{{ e.valid ? `${t('billing.payer.covers')}: ${e.covered.map(coveredLabel).join(', ')}` : t(`billing.payer.problems.${e.problem}`) }}</div>
                </div>
              </template>
            </VRadio>
          </VRadioGroup>
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="payerDialog = false">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="primary" variant="flat" :loading="busy === 'payer'" data-testid="guarantor-save" @click="choosePayer">{{ t('actions.save') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>

    <VDialog v-model="submitOpen" max-width="440">
      <VCard>
        <VCardTitle>{{ t('billing.claim.submitTitle') }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 mb-3">{{ t('billing.claim.submitBody') }}</p>
          <VTextField v-model="submitForm.date" type="date" :max="today" :label="t('billing.claim.submittedDate')" data-testid="claim-submit-date" />
          <VTextField v-model="submitForm.reference" :label="t('billing.claim.reference')" :hint="t('billing.claim.referenceHint')" persistent-hint data-testid="claim-submit-ref" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="submitOpen = false">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="primary" variant="flat" :disabled="!submitForm.date" :loading="busy === 'submit'" data-testid="claim-submit-save" @click="submitClaim">{{ t('actions.save') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>

    <VDialog v-model="addOpen" max-width="560">
      <VCard>
        <VCardTitle>{{ replaceLine ? t('billing.invoice.chooseServiceFor', { item: replaceLine.description }) : t('billing.invoice.addLine') }}</VCardTitle>
        <VCardText>
          <VBtnToggle v-if="!replaceLine" v-model="add.kind" mandatory density="compact" color="primary" variant="outlined" class="mb-3">
            <VBtn value="service">{{ t('billing.invoice.kindService') }}</VBtn>
            <VBtn value="medication">{{ t('billing.invoice.kindMedication') }}</VBtn>
          </VBtnToggle>
          <VAutocomplete v-model="add.itemId" :items="addItems" item-title="title" item-value="value" :label="t('billing.invoice.item')" variant="outlined" density="comfortable" autofocus data-testid="line-item">
            <template #item="{ props: p, item }"><VListItem v-bind="p" :subtitle="item.subtitle" /></template>
          </VAutocomplete>
          <VTextField v-model="add.quantity" :label="t('billing.invoice.qty')" inputmode="decimal" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="addOpen = false">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="primary" variant="flat" :disabled="!add.itemId" :loading="busy === 'add'" data-testid="line-add-save" @click="submitAdd">{{ t('actions.save') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>

    <VDialog :model-value="Boolean(exceptionFor)" max-width="480" @update:model-value="(v) => { if (!v) exceptionFor = null; }">
      <VCard v-if="exceptionFor">
        <VCardTitle class="text-wrap">{{ t('billing.invoice.exceptionTitle', { item: exceptionFor.description }) }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 mb-3">{{ t('billing.invoice.exceptionBody') }}</p>
          <BillingMoneyField v-model="exception.amount" :currency="inv.currency" :decimals="inv.currencyDecimals" :label="t('billing.invoice.unitPrice')" autofocus testid="exception-amount" />
          <VTextField v-model="exception.reason" :label="t('clinical.reason')" data-testid="exception-reason" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="exceptionFor = null">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="warning" variant="flat" :disabled="exception.amount === null || exception.reason.trim().length < 3" :loading="busy === 'exception'" data-testid="exception-save" @click="submitException">{{ t('billing.invoice.setPrice') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>

    <VDialog :model-value="Boolean(refundFor)" max-width="480" @update:model-value="(v) => { if (!v) refundFor = null; }">
      <VCard v-if="refundFor">
        <VCardTitle>{{ t('billing.payment.refundTitle', { receipt: refundFor.receiptNumber }) }}</VCardTitle>
        <VCardText>
          <VAlert v-if="refundError" type="error" variant="tonal" class="mb-3" :text="refundError" />
          <p class="text-body-2 mb-3">{{ t('billing.payment.refundBody', { amount: money(refundFor.amountMinor - refundFor.refundedMinor) }) }}</p>
          <BillingMoneyField v-model="refund.amount" :currency="inv.currency" :decimals="inv.currencyDecimals" :label="t('billing.payment.amount')" />
          <VTextField v-model="refund.reason" :label="t('clinical.reason')" data-testid="refund-reason" />
          <VSelect v-model="refund.paidOutBy" :items="cashiers" :label="t('billing.payment.paidOutBy')" :hint="t('billing.payment.paidOutByHint')" persistent-hint data-testid="refund-paid-out-by" />
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" @click="refundFor = null">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="error" variant="flat" :disabled="!refund.amount || refund.reason.trim().length < 3 || !refund.paidOutBy" :loading="busy === 'refund'" data-testid="refund-save" @click="submitRefund">{{ t('billing.payment.refund') }}</VBtn>
        </VCardActions>
      </VCard>
    </VDialog>

    <ClinicalReasonDialog
      :model-value="Boolean(lowering)"
      :title="lowering?.quantity === null ? t('billing.invoice.removeTitle', { item: lowering?.line.description ?? '' }) : t('billing.invoice.lowerTitle', { item: lowering?.line.description ?? '', qty: lowering?.quantity ?? '' })"
      :body="t('billing.invoice.lowerBody')"
      :label="t('clinical.reason')"
      :confirm="lowering?.quantity === null ? t('actions.delete') : t('actions.save')"
      color="warning"
      :min-length="3"
      :busy="busy === 'lower'"
      :error="loweringError"
      @update:model-value="(v: boolean) => { if (!v) { lowering = null; loweringError = null; } }"
      @confirm="confirmLowering"
    />
    <ClinicalReasonDialog
      v-model="movingOpen"
      :title="moving?.payer === 'payer' ? t('billing.payer.toPatientTitle', { item: moving?.description ?? '' }) : t('billing.payer.toPayerTitle', { item: moving?.description ?? '' })"
      :body="t('billing.payer.moveBody')"
      :label="t('clinical.reason')"
      :confirm="t('billing.payer.moveConfirm')"
      color="warning"
      :min-length="3"
      :busy="busy === 'move'"
      :error="movingError"
      @confirm="confirmMove"
    />
    <ClinicalReasonDialog v-model="writeOffOpen" :title="t('billing.claim.writeOffTitle')" :body="t('billing.claim.writeOffBody', { amount: money(view.claim?.outstandingMinor ?? 0) })" :label="t('clinical.reason')" :confirm="t('billing.claim.writeOff')" color="error" :min-length="3" :busy="busy === 'writeoff'" :error="writeOffError" @confirm="writeOff" />
    <ClinicalReasonDialog v-model="voidOpen" :title="t('billing.invoice.voidTitle')" :body="t('billing.invoice.voidBody')" :label="t('clinical.reason')" :confirm="t('billing.invoice.void')" color="error" :min-length="3" :busy="busy === 'void'" :error="voidError" @confirm="voidInvoice" />
    <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
  </template>
  <VSkeletonLoader v-else type="card, table" />
</template>

<style scoped>
.line-problem {
  background: rgb(var(--v-theme-clinical-alert-surface));
}
.editable {
  cursor: pointer;
  border-bottom: 1px dashed currentColor;
}
</style>
