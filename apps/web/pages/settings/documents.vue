<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import type { HistoryRow } from '~/composables/useConfig';
import type { ClinicIdentity } from '~/composables/usePrint';
import type { DocumentHeader, Paper } from '~/composables/useDocumentTemplates';

/**
 * Document templates (FR-ADM-011): the clinic's letterhead — logo, the lines it shows — and,
 * for the prescription, the receipt, the invoice and the visit summary, the title, the fields
 * printed, a footer and the paper. Each is effective-dated configuration (history kept,
 * ADM-017), for the whole clinic or one site; the preview shows the letterhead as it will print.
 */
const { t } = useI18n();
useHead({ title: t('nav.documents') });
const auth = useAuth();
const canManage = computed(() => auth.can('config.manage'));

interface Site { id: string; code: string; name: string; isDefault: boolean; address: Record<string, string | null> | null; phone: string | null }
const { data: sites } = useApi<Site[]>('/v1/sites');
const { data: org } = useApi<ClinicIdentity>('/v1/organization');
const siteId = ref<string | null>(null);
const cfg = useConfig(siteId);

type DocKey = 'header' | 'prescription' | 'receipt' | 'invoice' | 'visit_summary';
interface DocSpec { key: DocKey; toggles: string[]; papers: Paper[]; texts: { name: string; max: number; multiline?: boolean }[] }
/** What each document lets the clinic choose — the same fields the API validates. */
const DOCS: DocSpec[] = [
  { key: 'header', toggles: ['useLegalName', 'address', 'phone', 'email', 'facilityIdentifier'], papers: [], texts: [{ name: 'extraText', max: 300, multiline: true }] },
  { key: 'prescription', toggles: ['showPatientAge', 'showPatientAddress', 'showAllergies', 'showDiagnoses', 'showLicense'], papers: ['A5', 'A4'], texts: [{ name: 'title', max: 60 }, { name: 'footer', max: 500, multiline: true }] },
  { key: 'receipt', toggles: ['showCashier', 'showReference'], papers: ['A5', 'A4', '80mm'], texts: [{ name: 'title', max: 60 }, { name: 'footer', max: 500, multiline: true }] },
  { key: 'invoice', toggles: ['showPatientAddress', 'showTaxBreakdown'], papers: ['A4', 'A5'], texts: [{ name: 'title', max: 60 }, { name: 'paymentInstructions', max: 500, multiline: true }, { name: 'footer', max: 500, multiline: true }] },
  { key: 'visit_summary', toggles: ['showVitals', 'showDiagnoses', 'showProcedures', 'showPlan', 'showPrescriptions', 'showFollowUp'], papers: ['A4', 'A5'], texts: [{ name: 'title', max: 60 }, { name: 'footer', max: 500, multiline: true }] },
];
const tab = ref<DocKey>('header');
const spec = computed(() => DOCS.find((d) => d.key === tab.value)!);
const configKey = computed(() => `documents.${tab.value}`);
const entry = computed(() => cfg.byKey.value[configKey.value]);

/** The template being edited (a copy of the value in force for the scope shown). */
const draft = ref<Record<string, unknown>>({});
function reset() {
  draft.value = JSON.parse(JSON.stringify(entry.value?.value ?? {})) as Record<string, unknown>;
}
watch([entry, tab], reset, { immediate: true });
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(entry.value?.value ?? {}));
const extraLines = computed(() => String(draft.value.extraText ?? '').split('\n').length);

const effectiveFrom = ref<Date | null>(null);
const note = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const saved = ref(false);
async function save() {
  busy.value = true;
  error.value = null;
  saved.value = false;
  try {
    await cfg.set(configKey.value, draft.value, { effectiveFrom: effectiveFrom.value, note: note.value, siteScoped: Boolean(siteId.value) });
    saved.value = true;
    // The date and the note were for this change only.
    note.value = '';
    effectiveFrom.value = null;
  } catch (e) {
    error.value = cfg.describeError(e as ApiError, t);
  } finally {
    busy.value = false;
  }
}

// ---- the logo -------------------------------------------------------------------------------
const LOGO_MAX_CHARS = 200_000;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const logoError = ref<string | null>(null);
const logoInput = ref<HTMLInputElement | null>(null);
/** Scaled down in the browser (at most 600 × 240 px) so a letterhead stays light to print. */
async function pickLogo(ev: Event) {
  logoError.value = null;
  const file = (ev.target as HTMLInputElement).files?.[0];
  (ev.target as HTMLInputElement).value = '';
  if (!file) return;
  if (!LOGO_TYPES.includes(file.type)) {
    logoError.value = t('documents.logo.wrongType');
    return;
  }
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, 600 / img.naturalWidth, 240 / img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    // PNG keeps transparency; when it is too heavy, WebP then JPEG at decreasing quality.
    const candidates = [canvas.toDataURL('image/png'), canvas.toDataURL('image/webp', 0.9), canvas.toDataURL('image/jpeg', 0.85), canvas.toDataURL('image/jpeg', 0.7)];
    const fit = candidates.find((c) => LOGO_TYPES.some((type) => c.startsWith(`data:${type};base64,`)) && c.length <= LOGO_MAX_CHARS);
    if (!fit) {
      logoError.value = t('documents.logo.tooLarge');
      return;
    }
    draft.value = { ...draft.value, logo: fit };
  } catch {
    logoError.value = t('documents.logo.unreadable');
  }
}

// ---- preview --------------------------------------------------------------------------------
const site = computed(() => (siteId.value ? (sites.value ?? []).find((s) => s.id === siteId.value) ?? null : (sites.value ?? []).find((s) => s.isDefault) ?? null));
/** The letterhead in force for this scope, or the one being edited. */
const previewHeader = computed<DocumentHeader | null>(() => (tab.value === 'header' ? (Object.keys(draft.value).length ? (draft.value as unknown as DocumentHeader) : null) : ((cfg.byKey.value['documents.header']?.value as DocumentHeader | undefined) ?? null)));
const previewTitle = computed(() => {
  if (tab.value === 'header') return t('documents.preview.sampleTitle');
  return String(draft.value.title ?? '') || t(`documents.defaultTitles.${tab.value}`);
});
const previewPaper = computed(() => (draft.value.paper as Paper | undefined) ?? 'A4');
const shown = computed(() => spec.value.toggles.filter((k) => tab.value !== 'header' && draft.value[k] === true));

// ---- history --------------------------------------------------------------------------------
const historyOpen = ref(false);
const historyRows = ref<HistoryRow[] | null>(null);
const historyLoading = ref(false);
async function openHistory() {
  historyOpen.value = true;
  historyLoading.value = true;
  try {
    historyRows.value = await cfg.history(configKey.value, Boolean(siteId.value));
  } finally {
    historyLoading.value = false;
  }
}
</script>

<template>
  <div>
    <div class="d-flex align-center mb-1 flex-wrap ga-3">
      <h1 class="text-h5">{{ t('nav.documents') }}</h1>
      <VSpacer />
      <VSelect v-model="siteId" :items="[{ title: t('config.orgDefaults'), value: null }, ...(sites ?? []).map((s) => ({ title: `${s.name} (${s.code})`, value: s.id }))]" :label="t('config.scopeLabel')" density="compact" hide-details style="max-width: 320px" data-testid="documents-scope" />
    </div>
    <p class="text-body-2 text-medium-emphasis mb-4">{{ t('documents.intro') }}</p>
    <VAlert v-if="siteId" type="info" variant="tonal" density="compact" class="mb-4" :text="t('config.siteScopeNotice')" />
    <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" @click:close="error = null" />
    <VAlert v-if="saved" type="success" variant="tonal" class="mb-4" closable :text="t('documents.saved')" @click:close="saved = false" />

    <VTabs v-model="tab" class="mb-4" show-arrows>
      <VTab v-for="d in DOCS" :key="d.key" :value="d.key" :data-testid="`documents-tab-${d.key}`">{{ t(`documents.tabs.${d.key}`) }}</VTab>
    </VTabs>

    <VRow>
      <VCol cols="12" md="6">
        <ConfigParamCard :entry="entry" :title="t(`documents.tabs.${tab}`)" :consequence="t(`documents.explain.${tab}`)" :can-manage="canManage" @history="openHistory" @cancel-scheduled="cfg.cancelScheduled">
          <template v-if="tab === 'header'">
            <div class="d-flex align-center ga-4 mb-4">
              <div class="logo-box">
                <img v-if="draft.logo" :src="String(draft.logo)" alt="" data-testid="documents-logo-preview" />
                <span v-else class="text-caption text-medium-emphasis">{{ t('documents.logo.none') }}</span>
              </div>
              <div v-if="canManage" class="d-flex flex-column ga-2">
                <input ref="logoInput" type="file" accept="image/png,image/jpeg,image/webp" class="d-none" data-testid="documents-logo-input" @change="pickLogo" />
                <VBtn size="small" variant="tonal" prepend-icon="mdi-image-plus" @click="logoInput?.click()">{{ draft.logo ? t('documents.logo.replace') : t('documents.logo.upload') }}</VBtn>
                <VBtn v-if="draft.logo" size="small" variant="text" prepend-icon="mdi-close" data-testid="documents-logo-remove" @click="draft = { ...draft, logo: null }">{{ t('documents.logo.remove') }}</VBtn>
              </div>
            </div>
            <p class="text-caption text-medium-emphasis mb-2">{{ t('documents.logo.hint') }}</p>
            <VAlert v-if="logoError" type="error" variant="tonal" density="compact" class="mb-3" :text="logoError" />
          </template>

          <VSwitch v-for="k in spec.toggles" :key="k" v-model="draft[k]" :label="t(`documents.fields.${k}`)" color="primary" density="compact" hide-details :disabled="!canManage" :data-testid="`documents-${k}`" />

          <VSelect v-if="spec.papers.length" v-model="draft.paper" :items="spec.papers.map((p) => ({ title: t(`documents.papers.${p}`), value: p }))" :label="t('documents.fields.paper')" density="compact" class="mt-4" :disabled="!canManage" data-testid="documents-paper" />

          <template v-for="f in spec.texts" :key="f.name">
            <VTextarea v-if="f.multiline" v-model="draft[f.name]" :label="t(`documents.fields.${f.name}`)" :hint="f.name === 'extraText' ? t('documents.extraTextHint') : undefined" :persistent-hint="f.name === 'extraText'" :counter="f.max" :maxlength="f.max" rows="2" auto-grow density="compact" class="mt-3" :disabled="!canManage" :error-messages="f.name === 'extraText' && extraLines > 4 ? [t('documents.tooManyLines')] : []" :data-testid="`documents-${f.name}`" />
            <VTextField v-else v-model="draft[f.name]" :label="t(`documents.fields.${f.name}`)" :placeholder="t(`documents.defaultTitles.${tab}`)" persistent-placeholder :counter="f.max" :maxlength="f.max" density="compact" class="mt-3" :disabled="!canManage" :data-testid="`documents-${f.name}`" />
          </template>
        </ConfigParamCard>

        <VCard v-if="canManage" variant="tonal" class="mb-4">
          <VCardText>
            <ConfigEffectiveFromField v-model="effectiveFrom" />
            <VTextField v-model="note" :label="t('config.note')" :hint="t('config.noteHint')" persistent-hint density="compact" class="mt-3" />
          </VCardText>
          <VCardActions>
            <VBtn variant="text" :disabled="!dirty" @click="reset">{{ t('actions.cancel') }}</VBtn>
            <VSpacer />
            <VBtn color="primary" variant="flat" :loading="busy" :disabled="!dirty || extraLines > 4" data-testid="documents-save" @click="save">{{ effectiveFrom ? t('config.scheduleBtn') : t('actions.save') }}</VBtn>
          </VCardActions>
        </VCard>
      </VCol>

      <VCol cols="12" md="6">
        <VCard class="position-sticky" style="top: calc(var(--ucms-bar-h) + 16px)">
          <VCardTitle>{{ t('documents.preview.title') }}</VCardTitle>
          <VCardSubtitle class="text-wrap">{{ t('documents.preview.subtitle') }}</VCardSubtitle>
          <VCardText>
            <div class="doc-preview" :class="`paper-${previewPaper.toLowerCase()}`" data-testid="documents-preview">
              <PrintHeader v-if="org" :clinic="org" :site="site" :header="previewHeader" :title="previewTitle" :lines="[t('documents.preview.sampleNumber')]" />
              <div v-if="tab !== 'header'" class="text-caption">
                <div class="font-weight-bold mb-1">{{ t('documents.preview.prints') }}</div>
                <div v-if="!shown.length" class="muted">{{ t('documents.preview.basicsOnly') }}</div>
                <div v-for="k in shown" :key="k">✓ {{ t(`documents.fields.${k}`) }}</div>
                <template v-if="draft.paymentInstructions">
                  <div class="font-weight-bold mt-2">{{ t('documents.paymentInstructions') }}</div>
                  <div class="pre">{{ draft.paymentInstructions }}</div>
                </template>
                <div class="muted mt-2">{{ t('documents.preview.paperLine', { paper: t(`documents.papers.${previewPaper}`) }) }}</div>
              </div>
              <p v-if="draft.footer" class="print-footer">{{ draft.footer }}</p>
            </div>
          </VCardText>
        </VCard>
      </VCol>
    </VRow>

    <ConfigHistoryDialog v-model="historyOpen" :config-key="configKey" :rows="historyRows" :loading="historyLoading" />
  </div>
</template>

<style scoped>
.logo-box {
  width: 160px;
  height: 72px;
  border: 1px dashed rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.logo-box img {
  max-width: 150px;
  max-height: 64px;
  object-fit: contain;
}
/* The preview is a piece of paper: the same look as the print layout. */
.doc-preview {
  background: #fff;
  color: #111;
  border: 1px solid #ddd;
  padding: 16px;
  font-size: 10pt;
  line-height: 1.45;
  margin: 0 auto;
}
.doc-preview.paper-a5 { max-width: 420px; }
.doc-preview.paper-80mm { max-width: 260px; font-size: 8.5pt; }
.doc-preview :deep(h1) { font-size: 13pt; margin: 0; }
.doc-preview :deep(.muted), .doc-preview .muted { color: #555; }
.doc-preview :deep(.rule) { border-top: 1px solid #999; margin: 10px 0; }
.doc-preview .print-footer { margin-top: 14px; padding-top: 6px; border-top: 1px solid #ccc; font-size: 8.5pt; color: #444; white-space: pre-wrap; text-align: center; }
.doc-preview.paper-80mm :deep(.print-header) { flex-direction: column; align-items: center; text-align: center; }
.doc-preview.paper-80mm :deep(.print-header > div) { flex-direction: column; align-items: center; }
.doc-preview.paper-80mm :deep(.print-header .text-right) { text-align: center !important; }
.pre { white-space: pre-wrap; }
</style>
