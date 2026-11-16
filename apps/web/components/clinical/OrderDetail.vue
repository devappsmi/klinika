<script setup lang="ts">
import { downloadFile } from '~/composables/useDownload';
import { CATEGORY_ICON, FLAG_COLOR, MAX_REPORT_BYTES, ORDER_STATUS_COLOR, fileSize, rangeText, useResultNumber, type OrderDetail, type ResultFlag, type TestAnalyte } from '~/composables/useOrders';

/**
 * One order, with its steps and results (FR-ORD-004…008): who ordered what and when, the structured result against its
 * reference range with the flag, the outside reports attached to it, and — for a clinician — the steps to take: start,
 * enter the result or attach a PDF, cancel with a reason, and mark the result as read. A result is never edited; what
 * was reported stays as it was.
 */
const id = defineModel<string | null>({ required: true });
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const auth = useAuth();
const { fmt } = useLocalization();
const num = useResultNumber();
const describe = useClinicalErrors();
const canWrite = computed(() => auth.can('clinical.write'));
const canOpenPatient = computed(() => auth.can('patients.read') || auth.can('patients.read_limited'));

const detail = ref<OrderDetail | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const busy = ref<string | null>(null);
let seq = 0;

interface Row { analyte: TestAnalyte; value: string; abnormal: boolean | null }
interface Extra { name: string; text: string; abnormal: boolean }
const rows = ref<Row[]>([]);
const extras = ref<Extra[]>([]);
const file = ref<File | null>(null);
const reportIsResult = ref(false);
const cancelOpen = ref(false);
const cancelError = ref<string | null>(null);

const open = computed(() => detail.value?.order.status === 'ordered' || detail.value?.order.status === 'in_progress');
/** A measure with a numeric range takes a number; any other takes text. */
const isNumeric = (a: TestAnalyte) => a.refLow !== null || a.refHigh !== null;

async function load(keep = false) {
  const mine = ++seq; // also when closing: an answer still on its way must not fill a closed dialog
  if (!keep) detail.value = null;
  error.value = null;
  if (!id.value) {
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const d = await apiCall<OrderDetail>(`/v1/orders/${id.value}`);
    if (mine !== seq) return;
    detail.value = d;
    // Read again after a step (start, attach): what was typed for the same order stays.
    const typed = keep ? new Map(rows.value.map((r) => [r.analyte.id, r])) : new Map<string, Row>();
    rows.value = d.analytes.map((analyte) => ({ analyte, value: typed.get(analyte.id)?.value ?? '', abnormal: typed.get(analyte.id)?.abnormal ?? null }));
    if (!keep) extras.value = [];
    file.value = null;
    reportIsResult.value = false;
  } catch (e) {
    if (mine === seq) error.value = describe(e);
  } finally {
    if (mine === seq) loading.value = false;
  }
}
watch(id, () => { void load(); }, { immediate: true });

/** Runs one step; the order and the lists behind this dialog are read again afterwards. */
async function step(name: string, path: string, body?: unknown): Promise<boolean> {
  if (busy.value) return false;
  busy.value = name;
  error.value = null;
  try {
    await apiCall(path, { method: 'POST', body });
    await load(true);
    emit('changed');
    return true;
  } catch (e) {
    error.value = describe(e);
    return false;
  } finally {
    busy.value = null;
  }
}
const start = () => step('start', `/v1/orders/${id.value}/start`);
const acknowledge = () => step('read', `/v1/orders/${id.value}/acknowledge`);
async function cancel(reason: string) {
  cancelError.value = null;
  if (await step('cancel', `/v1/orders/${id.value}/cancel`, { reason })) cancelOpen.value = false;
  else cancelError.value = error.value;
}

const filled = computed(() => rows.value.filter((r) => r.value.trim() !== ''));
const lines = computed(() => [
  ...filled.value.map((r) => {
    const v = r.value.trim();
    const n = isNumeric(r.analyte) ? Number(v) : NaN;
    return Number.isFinite(n) ? { analyteId: r.analyte.id, valueNumeric: n } : { analyteId: r.analyte.id, valueText: v, ...(r.abnormal === null ? {} : { abnormal: r.abnormal }) };
  }),
  // Unticked states nothing: the line is stored without a flag, never as "normal" by default.
  ...extras.value.filter((x) => x.name.trim() && x.text.trim()).map((x) => ({ name: x.name.trim(), valueText: x.text.trim(), ...(x.abnormal ? { abnormal: true } : {}) })),
]);
/** A number measure typed as something that is not a number is a mistake to fix, not a text to save. */
const badNumbers = computed(() => filled.value.some((r) => isNumeric(r.analyte) && !Number.isFinite(Number(r.value.trim()))));
const canSave = computed(() => !badNumbers.value && (lines.value.length > 0 || (detail.value?.reports.length ?? 0) > 0));
const addExtra = () => extras.value.push({ name: '', text: '', abnormal: false });
const saveResults = () => step('results', `/v1/orders/${id.value}/results`, { lines: lines.value });

const fileProblem = computed(() => {
  const f = file.value;
  if (!f) return null;
  if (f.size > MAX_REPORT_BYTES) return t('orders.detail.fileTooLarge', { max: fileSize(MAX_REPORT_BYTES) });
  if (f.size === 0 || (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf')) return t('orders.detail.fileNotPdf');
  return null;
});
async function attach() {
  const f = file.value;
  if (!f || fileProblem.value || busy.value) return;
  busy.value = 'attach';
  error.value = null;
  try {
    await apiCall(`/v1/orders/${id.value}/attachments`, { method: 'POST', body: f, query: { fileName: f.name, markResulted: String(open.value && reportIsResult.value) }, headers: { 'content-type': 'application/octet-stream' } });
    await load(true);
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = null;
  }
}
async function download(r: OrderDetail['reports'][number]) {
  try {
    await downloadFile(`/v1/orders/${id.value}/attachments/${r.id}`, {}, r.fileName, { errorCode: 'NETWORK' });
  } catch (e) {
    error.value = describe(e);
  }
}

interface Step { key: string; at: string; text: string; by: string | null; tone: string; note?: string | null }
const steps = computed<Step[]>(() => {
  const o = detail.value?.order;
  if (!o) return [];
  const out: Step[] = [{ key: 'ordered', at: o.orderedAt, text: t('orders.detail.events.ordered'), by: o.orderedByName, tone: 'secondary' }];
  if (o.inProgressAt) out.push({ key: 'progress', at: o.inProgressAt, text: t('orders.detail.events.inProgress'), by: o.inProgressByName, tone: 'primary' });
  if (o.resultedAt) out.push({ key: 'resulted', at: o.resultedAt, text: t('orders.detail.events.resulted'), by: o.resultedByName, tone: 'clinical-signed' });
  if (o.acknowledgedAt) out.push({ key: 'read', at: o.acknowledgedAt, text: t('orders.detail.events.read'), by: o.acknowledgedByName, tone: 'success' });
  if (o.cancelledAt) out.push({ key: 'cancelled', at: o.cancelledAt, text: t('orders.detail.events.cancelled'), by: o.cancelledByName, tone: 'error', note: o.cancelReason });
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
});
const flagIcon = (f: ResultFlag) => (f === 'low' ? 'mdi-arrow-down' : f === 'high' ? 'mdi-arrow-up' : f === 'abnormal' ? 'mdi-alert-outline' : 'mdi-check');
const close = () => { id.value = null; };
</script>

<template>
  <VDialog :model-value="Boolean(id)" max-width="860" scrollable @update:model-value="(v) => { if (!v) close(); }">
    <VCard data-testid="order-detail">
      <VCardItem>
        <VCardTitle class="d-flex align-center flex-wrap ga-2 text-wrap">
          <VIcon v-if="detail" :icon="CATEGORY_ICON[detail.order.category]" size="small" />
          <span>{{ detail?.order.testName ?? t('orders.detail.title') }}</span>
          <span v-if="detail" class="text-body-medium text-medium-emphasis">{{ detail.order.number }}</span>
          <VChip v-if="detail" :color="ORDER_STATUS_COLOR[detail.order.status]" variant="flat" size="small" data-testid="order-status">{{ t(`orders.status.${detail.order.status}`) }}</VChip>
          <VChip v-if="detail?.order.unread" color="warning" variant="tonal" size="small" data-testid="order-unread">{{ t('orders.detail.unread') }}</VChip>
        </VCardTitle>
        <template #append><VBtn icon="mdi-close" variant="text" :title="t('actions.close')" :aria-label="t('actions.close')" @click="close" /></template>
      </VCardItem>
      <VCardText>
        <VProgressLinear v-if="loading" indeterminate class="mb-3" />
        <VAlert v-if="error && !cancelOpen" type="error" variant="tonal" density="compact" class="mb-3" :text="error" data-testid="order-error" />
        <template v-if="detail">
          <div class="d-flex flex-wrap ga-6 mb-4">
            <div v-if="detail.patient"><div class="text-label-medium text-medium-emphasis">{{ t('orders.detail.patient') }}</div>{{ detail.patient.displayName }} <span class="text-medium-emphasis">{{ detail.patient.mrn }}</span></div>
            <div><div class="text-label-medium text-medium-emphasis">{{ t('orders.detail.category') }}</div>{{ t(`orders.category.${detail.order.category}`) }}</div>
            <div v-if="detail.order.testLoinc"><div class="text-label-medium text-medium-emphasis">{{ t('orders.detail.loinc') }}</div>{{ detail.order.testLoinc }}</div>
            <div><div class="text-label-medium text-medium-emphasis">{{ t('orders.detail.destination') }}</div>{{ detail.order.destination === 'partner' ? t('orders.detail.partner', { lab: detail.order.partnerLabName ?? '' }) : t('orders.destination.internal') }}</div>
            <div v-if="detail.order.note"><div class="text-label-medium text-medium-emphasis">{{ t('orders.detail.note') }}</div>{{ detail.order.note }}</div>
          </div>

          <h3 class="text-title-small mb-2">{{ t('orders.detail.timeline') }}</h3>
          <VTimeline density="compact" side="end" align="start" class="mb-4" data-testid="order-timeline">
            <VTimelineItem v-for="s in steps" :key="s.key" size="x-small" :dot-color="s.tone">
              <div class="text-body-medium"><span class="font-weight-medium">{{ s.text }}</span> · {{ fmt.dateTime(s.at) }}<span v-if="s.by" class="text-medium-emphasis"> · {{ t('orders.detail.by', { name: s.by }) }}</span></div>
              <div v-if="s.note" class="text-body-small text-medium-emphasis">{{ s.note }}</div>
            </VTimelineItem>
          </VTimeline>

          <h3 class="text-title-small mb-2">{{ t('orders.detail.results') }}</h3>
          <VTable v-if="detail.results.length" density="compact" class="mb-4" data-testid="order-results">
            <thead>
              <tr>
                <th>{{ t('orders.columns.measure') }}</th>
                <th>{{ t('orders.columns.result') }}</th>
                <th>{{ t('orders.columns.reference') }}</th>
                <th>{{ t('orders.columns.flag') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in detail.results" :key="r.id" :data-testid="`result-${r.name}`">
                <td>
                  {{ r.name }}
                  <span v-if="r.loincCode" class="text-body-small text-medium-emphasis"> · {{ t('orders.detail.loincCode', { code: r.loincCode }) }}</span>
                </td>
                <td class="font-weight-medium">{{ r.valueNumeric !== null ? num(r.valueNumeric) : r.valueText }}<span v-if="r.unit && r.valueNumeric !== null" class="text-medium-emphasis font-weight-regular"> {{ r.unit }}</span></td>
                <td class="text-medium-emphasis">{{ rangeText(r, num) || '—' }}</td>
                <td>
                  <VChip v-if="r.flag" :color="FLAG_COLOR[r.flag]" :prepend-icon="flagIcon(r.flag)" size="small" :variant="r.flag === 'normal' ? 'tonal' : 'flat'" :data-testid="`flag-${r.flag}`">{{ t(`orders.flag.${r.flag}`) }}</VChip>
                </td>
              </tr>
            </tbody>
          </VTable>
          <p v-else class="text-body-medium text-medium-emphasis mb-4">{{ t('orders.detail.noResults') }}</p>

          <h3 class="text-title-small mb-2">{{ t('orders.detail.reports') }}</h3>
          <div v-if="detail.reports.length" class="mb-3" data-testid="order-reports">
            <div v-for="r in detail.reports" :key="r.id" class="d-flex align-center flex-wrap ga-2 mb-1">
              <VIcon icon="mdi-file-pdf-box" color="error" />
              <span class="font-weight-medium">{{ r.fileName }}</span>
              <span class="text-body-small text-medium-emphasis">{{ fileSize(r.sizeBytes) }} · {{ fmt.dateTime(r.uploadedAt) }}<template v-if="r.uploadedByName"> · {{ t('orders.detail.by', { name: r.uploadedByName }) }}</template></span>
              <VBtn size="small" variant="text" prepend-icon="mdi-download" :data-testid="`report-download-${r.fileName}`" @click="download(r)">{{ t('orders.detail.download') }}</VBtn>
            </div>
          </div>
          <p v-else class="text-body-medium text-medium-emphasis mb-3">{{ t('orders.detail.noReports') }}</p>

          <!-- Attach an outside report: while the order is open, or later for another page of the same report. -->
          <div v-if="canWrite && detail.order.status !== 'cancelled'" class="mb-4">
            <div class="d-flex align-center flex-wrap ga-3">
              <VFileInput v-model="file" accept=".pdf,application/pdf" :label="t('orders.detail.chooseFile')" prepend-icon="" prepend-inner-icon="mdi-paperclip" density="compact" hide-details style="min-width: 280px; max-width: 420px" :error-messages="fileProblem ?? undefined" data-testid="order-file" />
              <VBtn variant="tonal" prepend-icon="mdi-upload" :disabled="!file || Boolean(fileProblem)" :loading="busy === 'attach'" data-testid="order-attach" @click="attach">{{ t('orders.detail.attach') }}</VBtn>
            </div>
            <VCheckbox v-if="open" v-model="reportIsResult" :label="t('orders.detail.reportIsResult')" density="compact" hide-details color="primary" data-testid="order-report-is-result" />
          </div>

          <!-- Enter the result: the measures of the test, then any further finding. -->
          <template v-if="canWrite && open">
            <h3 class="text-title-small mb-2">{{ t('orders.detail.enter') }}</h3>
            <p class="text-body-small text-medium-emphasis mb-3">{{ t('orders.detail.enterHint') }}</p>
            <div v-for="(r, n) in rows" :key="r.analyte.id" class="d-flex align-center flex-wrap ga-3 mb-2" :data-testid="`entry-${n}`">
              <VTextField v-model="r.value" :type="isNumeric(r.analyte) ? 'number' : 'text'" :step="isNumeric(r.analyte) ? 'any' : undefined" :label="r.analyte.name" :suffix="r.analyte.unit ?? undefined" hide-details density="compact" style="min-width: 260px; max-width: 360px" :data-testid="`entry-value-${n}`" />
              <span v-if="rangeText(r.analyte, num)" class="text-body-small text-medium-emphasis">{{ t('orders.detail.reference', { range: rangeText(r.analyte, num) }) }}</span>
              <VCheckbox v-if="!isNumeric(r.analyte)" :model-value="r.abnormal === true" :label="t('orders.detail.abnormal')" density="compact" hide-details color="error" @update:model-value="(v) => { r.abnormal = v ? true : null; }" />
            </div>
            <div v-for="(x, n) in extras" :key="n" class="d-flex align-start flex-wrap ga-3 mb-2" :data-testid="`extra-${n}`">
              <VTextField v-model="x.name" :label="t('orders.detail.lineName')" density="compact" maxlength="200" style="min-width: 200px; max-width: 280px" />
              <VTextField v-model="x.text" :label="t('orders.detail.lineText')" density="compact" maxlength="4000" style="min-width: 260px; max-width: 420px" />
              <VCheckbox v-model="x.abnormal" :label="t('orders.detail.abnormal')" density="compact" hide-details color="error" />
              <VBtn icon="mdi-close" variant="text" size="small" :title="t('actions.remove')" :aria-label="t('actions.remove')" @click="extras.splice(n, 1)" />
            </div>
            <div class="d-flex align-center flex-wrap ga-3">
              <VBtn size="small" variant="text" prepend-icon="mdi-plus" data-testid="order-add-line" @click="addExtra">{{ t('orders.detail.addLine') }}</VBtn>
              <span v-if="badNumbers" class="text-body-small text-error">{{ t('orders.detail.badNumber') }}</span>
            </div>
          </template>
        </template>
      </VCardText>
      <VCardActions v-if="detail">
        <VBtn v-if="canOpenPatient && detail.patient" variant="text" :to="`/patients/${detail.patient.id}`">{{ t('orders.detail.openPatient') }}</VBtn>
        <VBtn variant="text" prepend-icon="mdi-stethoscope" :to="`/encounters/${detail.order.encounterId}`" data-testid="order-open-record">{{ t('orders.detail.openRecord') }}</VBtn>
        <VSpacer />
        <VBtn v-if="canWrite && open" color="error" variant="text" data-testid="order-cancel" @click="cancelOpen = true">{{ t('orders.detail.cancel') }}</VBtn>
        <VBtn v-if="canWrite && detail.order.status === 'ordered'" variant="tonal" prepend-icon="mdi-play-outline" :loading="busy === 'start'" data-testid="order-start" @click="start">{{ t('orders.detail.start') }}</VBtn>
        <VBtn v-if="canWrite && open" color="primary" variant="flat" prepend-icon="mdi-content-save-outline" :disabled="!canSave" :loading="busy === 'results'" data-testid="order-save" @click="saveResults">{{ lines.length ? t('orders.detail.save') : t('orders.detail.saveWithReport') }}</VBtn>
        <VBtn v-if="canWrite && detail.order.unread" color="primary" variant="flat" prepend-icon="mdi-check-all" :loading="busy === 'read'" data-testid="order-read" @click="acknowledge">{{ t('orders.detail.markRead') }}</VBtn>
        <VBtn variant="text" @click="close">{{ t('actions.close') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
  <ClinicalReasonDialog v-model="cancelOpen" :title="t('orders.detail.cancelTitle')" :label="t('orders.detail.cancelLabel')" :confirm="t('orders.detail.cancel')" color="error" :min-length="3" :busy="busy === 'cancel'" :error="cancelError" @confirm="cancel" />
</template>
