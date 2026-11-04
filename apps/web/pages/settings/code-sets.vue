<script setup lang="ts">
/**
 * Coding catalogs (FR-CLN-011, FR-ADM-016).
 * - Bundled with UCMS (OD-05): ICD-10 (WHO) and ICD-10-CM, shared by every clinic. The clinic
 *   switches on the ones it codes with (configuration clinical.bundled_code_sets).
 * - Its own sets, imported from a CSV file: one code and one description per row. The file is
 *   read in the browser and sent in batches; re-importing updates descriptions.
 * A set switched off is no longer offered; diagnoses already recorded keep their code and text.
 */
const { t } = useI18n();
useHead({ title: t('nav.codeSets') });
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
const canManage = computed(() => auth.can('config.manage'));

interface CodeSystem { id: string; kind: 'diagnosis' | 'procedure'; key: string; name: string; version: string; active: boolean; codeCount: number; importedAt: string | null }
const { data: systems, refresh } = useApi<CodeSystem[]>('/v1/code-systems');
const error = ref<string | null>(null);

interface BundledSystem { id: string; kind: 'diagnosis' | 'procedure'; key: string; name: string; version: string; publisher: string; licence: string; codeCount: number; enabled: boolean; position: number | null }
const { data: bundled, refresh: refreshBundled, error: bundledError } = useApi<BundledSystem[]>('/v1/code-systems/bundled');
const switching = ref<string | null>(null);
/**
 * One change at a time (every switch waits while one is saved), built from the list as the
 * server last returned it. The clinic's order is kept — it breaks ties in search — and a set
 * switched on goes last.
 */
async function setBundled(s: BundledSystem, on: boolean) {
  if (switching.value) return;
  const current = (bundled.value ?? []).filter((b) => b.enabled).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((b) => b.key);
  const keys = on ? [...current.filter((k) => k !== s.key), s.key] : current.filter((k) => k !== s.key);
  switching.value = s.key;
  error.value = null;
  try {
    await apiCall('/v1/config/clinical.bundled_code_sets', { method: 'PUT', body: { value: keys } });
  } catch (e) {
    error.value = describe(e);
  } finally {
    switching.value = null;
    await refreshBundled();
  }
}

const createOpen = ref(false);
const draft = reactive({ kind: 'diagnosis' as CodeSystem['kind'], key: '', name: '', version: '' });
const busy = ref(false);
async function create() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall('/v1/code-systems', { method: 'POST', body: { ...draft } });
    createOpen.value = false;
    Object.assign(draft, { kind: 'diagnosis', key: '', name: '', version: '' });
    await refresh();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
async function setActive(s: CodeSystem, active: boolean) {
  try {
    await apiCall(`/v1/code-systems/${s.id}`, { method: 'PATCH', body: { active } });
    await refresh();
  } catch (e) {
    error.value = describe(e);
  }
}

// ---- CSV import ----------------------------------------------------------------------------
/** RFC 4180-ish: quotes, doubled quotes, commas or semicolons, CRLF. */
function parseCsv(text: string): string[][] {
  const sep = (text.split('\n', 1)[0] ?? '').includes(';') && !(text.split('\n', 1)[0] ?? '').includes(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

const importing = ref<CodeSystem | null>(null);
const file = ref<File | File[] | null>(null);
const hasHeader = ref(true);
const progress = ref<{ done: number; total: number; imported: number; rejected: number; errors: { row: number; message?: string; code?: string }[] } | null>(null);
async function runImport() {
  const f = Array.isArray(file.value) ? file.value[0] : file.value;
  if (!importing.value || !f) return;
  error.value = null;
  const text = (await f.text()).replace(/^﻿/, '');
  const all = parseCsv(text);
  const data = (hasHeader.value ? all.slice(1) : all).map((r) => ({ code: (r[0] ?? '').trim(), display: (r[1] ?? '').trim() }));
  const BATCH = 2000;
  progress.value = { done: 0, total: data.length, imported: 0, rejected: 0, errors: [] };
  try {
    for (let i = 0; i < data.length; i += BATCH) {
      const r = await apiCall<{ imported: number; rejected: number; errors: { row: number; message?: string; code?: string }[] }>(`/v1/code-systems/${importing.value.id}/codes`, { method: 'POST', body: { rows: data.slice(i, i + BATCH) } });
      progress.value.imported += r.imported;
      progress.value.rejected += r.rejected;
      // Row numbers in the file the person opened (1-based, counting the header).
      progress.value.errors.push(...r.errors.map((e) => ({ ...e, row: e.row + i + (hasHeader.value ? 1 : 0) })));
      progress.value.done = Math.min(data.length, i + BATCH);
    }
    await refresh();
  } catch (e) {
    error.value = describe(e);
  }
}
function openImport(s: CodeSystem) {
  importing.value = s;
  file.value = null;
  progress.value = null;
}
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.codeSets') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage" color="primary" prepend-icon="mdi-plus" @click="createOpen = true">{{ t('clinical.codes.add') }}</VBtn>
  </div>
  <VAlert type="info" variant="tonal" class="mb-4" :text="t('clinical.codes.intro')" />
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />

  <h2 class="text-subtitle-1 font-weight-medium mb-2">{{ t('clinical.codes.bundledTitle') }}</h2>
  <VCard class="mb-6">
    <VList v-if="bundled?.length" lines="three">
      <VListItem v-for="s in bundled" :key="s.id" :data-testid="`bundled-${s.key}`">
        <VListItemTitle>
          <span class="font-weight-medium">{{ s.name }}</span> · {{ s.version }}
          <VChip size="x-small" variant="outlined" class="ml-2">{{ t(`clinical.codes.kind.${s.kind}`) }}</VChip>
        </VListItemTitle>
        <VListItemSubtitle>{{ s.publisher }} · {{ t('clinical.codes.count', { n: fmt.number(s.codeCount) }) }}</VListItemSubtitle>
        <VListItemSubtitle class="text-caption">{{ s.enabled ? s.licence : t('clinical.codes.bundledOff') }}</VListItemSubtitle>
        <template #append>
          <VSwitch :model-value="s.enabled" :label="t('clinical.codes.use')" :disabled="!canManage || switching !== null" :loading="switching === s.key" color="primary" density="compact" hide-details inset @update:model-value="(v) => setBundled(s, Boolean(v))" />
        </template>
      </VListItem>
    </VList>
    <VCardText v-else-if="bundledError" class="text-body-2 text-medium-emphasis">{{ describe(bundledError) }}</VCardText>
    <VCardText v-else-if="bundled" class="text-body-2 text-medium-emphasis">{{ t('clinical.codes.bundledEmpty') }}</VCardText>
  </VCard>

  <h2 class="text-subtitle-1 font-weight-medium mb-2">{{ t('clinical.codes.ownTitle') }}</h2>
  <VCard>
    <VList v-if="systems?.length" lines="two">
      <VListItem v-for="s in systems" :key="s.id">
        <VListItemTitle>
          <span class="font-weight-medium">{{ s.name }}</span> · {{ s.version }}
          <VChip size="x-small" variant="outlined" class="ml-2">{{ t(`clinical.codes.kind.${s.kind}`) }}</VChip>
          <VChip v-if="!s.active" size="x-small" variant="tonal" class="ml-1">{{ t('clinical.codes.inactive') }}</VChip>
        </VListItemTitle>
        <VListItemSubtitle>{{ s.key }} · {{ t('clinical.codes.count', { n: fmt.number(s.codeCount) }) }}<template v-if="s.importedAt"> · {{ fmt.dateTime(s.importedAt) }}</template></VListItemSubtitle>
        <template v-if="canManage" #append>
          <VBtn size="small" variant="tonal" prepend-icon="mdi-file-upload-outline" @click="openImport(s)">{{ t('clinical.codes.import') }}</VBtn>
          <VBtn v-if="s.active" size="small" variant="text" @click="setActive(s, false)">{{ t('clinical.med.deactivate') }}</VBtn>
          <VBtn v-else size="small" variant="text" @click="setActive(s, true)">{{ t('clinical.med.activate') }}</VBtn>
        </template>
      </VListItem>
    </VList>
    <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('clinical.codes.empty') }}</VCardText>
  </VCard>

  <VDialog v-model="createOpen" max-width="520">
    <VCard>
      <VCardTitle>{{ t('clinical.codes.add') }}</VCardTitle>
      <VCardText>
        <VSelect v-model="draft.kind" :items="[{ value: 'diagnosis', title: t('clinical.codes.kind.diagnosis') }, { value: 'procedure', title: t('clinical.codes.kind.procedure') }]" :label="t('clinical.codes.kindLabel')" variant="outlined" density="comfortable" class="mb-2" />
        <VTextField v-model="draft.name" :label="t('clinical.codes.name')" :hint="t('clinical.codes.nameHint')" persistent-hint class="mb-3" />
        <VTextField v-model="draft.key" :label="t('clinical.codes.key')" :hint="t('clinical.codes.keyHint')" persistent-hint class="mb-3" />
        <VTextField v-model="draft.version" :label="t('clinical.codes.version')" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="createOpen = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!draft.name.trim() || !draft.key.trim() || !draft.version.trim()" :loading="busy" @click="create">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="Boolean(importing)" max-width="620" @update:model-value="(v) => { if (!v) importing = null; }">
    <VCard v-if="importing">
      <VCardTitle>{{ t('clinical.codes.importTitle', { name: importing.name }) }}</VCardTitle>
      <VCardText>
        <p class="text-body-2 mb-3">{{ t('clinical.codes.importBody') }}</p>
        <VFileInput v-model="file" accept=".csv,text/csv" :label="t('clinical.codes.file')" prepend-icon="" prepend-inner-icon="mdi-file-delimited-outline" class="mb-2" />
        <VCheckbox v-model="hasHeader" :label="t('clinical.codes.hasHeader')" density="compact" hide-details />
        <template v-if="progress">
          <VProgressLinear :model-value="progress.total ? (progress.done / progress.total) * 100 : 100" color="primary" height="8" rounded class="my-3" />
          <p class="text-body-2">{{ t('clinical.codes.result', { imported: progress.imported, rejected: progress.rejected, total: progress.total }) }}</p>
          <VList v-if="progress.errors.length" density="compact" class="errors" border rounded>
            <VListItem v-for="e in progress.errors.slice(0, 200)" :key="e.row" :title="t('clinical.codes.rowError', { row: e.row })" :subtitle="e.message ?? e.code" />
          </VList>
        </template>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="importing = null">{{ t('actions.done') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!file" @click="runImport">{{ t('clinical.codes.import') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>

<style scoped>
.errors {
  max-height: 220px;
  overflow-y: auto;
}
</style>
