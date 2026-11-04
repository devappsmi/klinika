<script setup lang="ts">
/**
 * Audit log viewer (FR-ADM-014, ticket hpf). Read-only by construction: the API has no route
 * that changes an entry. Searches are always time-bounded so the database only touches the
 * monthly partitions in range.
 */
import type { ApiError } from '~/composables/useApi';

const { t } = useI18n();
useHead({ title: t('nav.audit') });
const auth = useAuth();
const { fmt } = useLocalization();
const config = useRuntimeConfig();

interface AuditRow {
  id: string; occurredAt: string; actorUserId: string | null; actorType: string; actorEmail: string | null; actorName: string | null;
  action: string; category: string; resourceType: string | null; resourceId: string | null; outcome: 'success' | 'denied' | 'failure';
  oldValue: unknown; newValue: unknown; metadata: Record<string, unknown>; requestId: string | null; ip: string | null; breakGlassId: string | null;
}

const CATEGORIES = ['all', 'change', 'read', 'break_glass', 'auth', 'authz', 'legal', 'platform'] as const;
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const today = new Date();
const filters = reactive({
  category: 'all' as (typeof CATEGORIES)[number],
  from: isoDate(new Date(today.getTime() - 7 * 86_400_000)),
  to: isoDate(today),
  actorEmail: '',
  action: '',
  resourceType: '',
  resourceId: '',
  outcome: '' as '' | 'success' | 'denied' | 'failure',
});

/** Inclusive "to" date in the UI → exclusive next-midnight bound for the API. */
function query(extra: Record<string, unknown> = {}) {
  const q: Record<string, unknown> = { from: `${filters.from}T00:00:00`, to: new Date(new Date(`${filters.to}T00:00:00`).getTime() + 86_400_000).toISOString(), limit: 100, ...extra };
  if (filters.category !== 'all') q.category = filters.category;
  for (const k of ['actorEmail', 'action', 'resourceType', 'resourceId', 'outcome'] as const) if (filters[k]) q[k] = filters[k].trim();
  q.from = new Date(q.from as string).toISOString();
  return q;
}

const rows = ref<AuditRow[]>([]);
const nextCursor = ref<string | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);

async function fetchPage(before?: string) {
  const res = await $fetch.raw<AuditRow[]>('/v1/audit-events', { baseURL: config.public.apiBase as string, credentials: 'include', query: query(before ? { before } : {}) });
  nextCursor.value = res.headers.get('x-next-cursor');
  return res._data ?? [];
}
async function search() {
  loading.value = true;
  error.value = null;
  try {
    rows.value = await fetchPage();
  } catch (e) {
    const status = (e as { status?: number }).status;
    error.value = status === 400 ? t('audit.errors.range') : t('errors.generic');
    rows.value = [];
  } finally {
    loading.value = false;
  }
}
async function loadMore() {
  if (!nextCursor.value) return;
  loading.value = true;
  try {
    rows.value = [...rows.value, ...(await fetchPage(nextCursor.value))];
  } finally {
    loading.value = false;
  }
}
onMounted(search);
watch(() => filters.category, search);

// People picker when the viewer may list users; otherwise a plain e-mail field.
const people = ref<{ title: string; value: string }[]>([]);
onMounted(async () => {
  if (!auth.can('users.read') && !auth.can('users.manage')) return;
  try {
    const users = await apiCall<{ email: string; displayName: string }[]>('/v1/users');
    people.value = users.map((u) => ({ title: `${u.displayName} · ${u.email}`, value: u.email }));
  } catch {
    /* fall back to free text */
  }
});

const exporting = ref(false);
async function exportCsv() {
  exporting.value = true;
  try {
    const blob = await $fetch<Blob>('/v1/audit-events/export', { baseURL: config.public.apiBase as string, credentials: 'include', query: query(), responseType: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit-${filters.from}_${filters.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    error.value = (e as ApiError).statusCode === 400 ? t('audit.errors.range') : t('errors.generic');
  } finally {
    exporting.value = false;
  }
}

// ---- detail with side-by-side old / new values ------------------------------
const selected = ref<AuditRow | null>(null);
const render = (v: unknown) => (v === undefined ? '' : v === null ? '∅' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const diff = computed(() => {
  const r = selected.value;
  if (!r) return [];
  const o = (r.oldValue && typeof r.oldValue === 'object' ? r.oldValue : {}) as Record<string, unknown>;
  const n = (r.newValue && typeof r.newValue === 'object' ? r.newValue : {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(o), ...Object.keys(n)])].filter((k) => !['updatedAt', 'createdAt'].includes(k)).sort();
  return keys.map((k) => ({ key: k, before: render(o[k]), after: render(n[k]), changed: JSON.stringify(o[k]) !== JSON.stringify(n[k]) }));
});
const changedOnly = ref(true);

const headers = computed(() => [
  { title: t('audit.when'), key: 'occurredAt', sortable: false },
  { title: t('audit.actor'), key: 'actor', sortable: false },
  { title: t('audit.action'), key: 'action', sortable: false },
  { title: t('audit.resource'), key: 'resource', sortable: false },
  { title: t('audit.outcome'), key: 'outcome', sortable: false },
]);
const categoryColor = (c: string, outcome: string) => (c === 'break_glass' ? 'clinical-allergy' : c === 'read' ? 'info' : outcome !== 'success' ? 'warning' : undefined);
</script>

<template>
  <div class="d-flex align-center mb-1 flex-wrap ga-2">
    <h1 class="text-h5">{{ t('nav.audit') }}</h1>
    <VSpacer />
    <VBtn variant="tonal" prepend-icon="mdi-download" :loading="exporting" data-testid="audit-export" @click="exportCsv">{{ t('audit.export') }}</VBtn>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('audit.intro') }}</p>

  <VTabs v-model="filters.category" class="mb-3" show-arrows>
    <VTab v-for="c in CATEGORIES" :key="c" :value="c" :data-testid="`audit-tab-${c}`">{{ t(`audit.categories.${c}`) }}</VTab>
  </VTabs>

  <VCard class="mb-4">
    <VCardText>
      <VRow dense>
        <VCol cols="6" sm="3" md="2"><VTextField v-model="filters.from" type="date" :label="t('audit.from')" density="compact" hide-details /></VCol>
        <VCol cols="6" sm="3" md="2"><VTextField v-model="filters.to" type="date" :label="t('audit.to')" density="compact" hide-details /></VCol>
        <VCol cols="12" sm="6" md="3">
          <VAutocomplete v-if="people.length" v-model="filters.actorEmail" :items="people" :label="t('audit.person')" density="compact" hide-details clearable />
          <VTextField v-else v-model="filters.actorEmail" type="email" :label="t('audit.person')" density="compact" hide-details clearable />
        </VCol>
        <VCol cols="12" sm="6" md="2"><VTextField v-model="filters.action" :label="t('audit.action')" :placeholder="t('audit.actionPlaceholder')" density="compact" hide-details clearable /></VCol>
        <VCol cols="6" sm="3" md="2"><VTextField v-model="filters.resourceType" :label="t('audit.objectType')" density="compact" hide-details clearable /></VCol>
        <VCol cols="6" sm="3" md="2"><VTextField v-model="filters.resourceId" :label="t('audit.objectId')" density="compact" hide-details clearable /></VCol>
        <VCol cols="6" sm="3" md="2"><VSelect v-model="filters.outcome" :items="[{ title: t('audit.anyOutcome'), value: '' }, { title: t('audit.outcomes.success'), value: 'success' }, { title: t('audit.outcomes.denied'), value: 'denied' }, { title: t('audit.outcomes.failure'), value: 'failure' }]" :label="t('audit.outcome')" density="compact" hide-details /></VCol>
        <VCol cols="6" sm="3" md="2" class="d-flex align-center"><VBtn color="primary" block :loading="loading" data-testid="audit-search" @click="search">{{ t('audit.search') }}</VBtn></VCol>
      </VRow>
    </VCardText>
  </VCard>

  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
  <VCard>
    <VDataTable :headers="headers" :items="rows" :loading="loading" item-value="id" density="compact" :items-per-page="-1" hide-default-footer :no-data-text="t('audit.empty')" hover @click:row="(_e: unknown, { item }: { item: AuditRow }) => (selected = item)">
      <template #item.occurredAt="{ item }"><span class="text-caption">{{ fmt.dateTime(item.occurredAt) }}</span></template>
      <template #item.actor="{ item }">
        <div class="text-body-2">{{ item.actorName ?? t(`audit.actorTypes.${item.actorType}`) }}</div>
        <div v-if="item.actorEmail" class="text-caption text-medium-emphasis">{{ item.actorEmail }}</div>
      </template>
      <template #item.action="{ item }">
        <VChip size="x-small" :color="categoryColor(item.category, item.outcome)" variant="tonal" class="mr-1">{{ t(`audit.categories.${item.category}`) }}</VChip>
        <code class="text-caption">{{ item.action }}</code>
        <VChip v-if="item.breakGlassId" size="x-small" color="clinical-allergy" variant="flat" class="ml-1">{{ t('audit.breakGlass') }}</VChip>
      </template>
      <template #item.resource="{ item }"><span class="text-caption">{{ item.resourceType ?? '—' }} {{ item.resourceId ?? '' }}</span></template>
      <template #item.outcome="{ item }">
        <VIcon :icon="item.outcome === 'success' ? 'mdi-check' : 'mdi-close'" :color="item.outcome === 'success' ? 'success' : 'error'" size="small" :aria-label="t(`audit.outcomes.${item.outcome}`)" />
      </template>
    </VDataTable>
    <VCardActions v-if="nextCursor">
      <VSpacer /><VBtn variant="text" :loading="loading" data-testid="audit-more" @click="loadMore">{{ t('audit.loadMore') }}</VBtn><VSpacer />
    </VCardActions>
  </VCard>

  <VDialog :model-value="Boolean(selected)" max-width="900" scrollable @update:model-value="(v) => !v && (selected = null)">
    <VCard v-if="selected" :title="selected.action" :subtitle="`${fmt.dateTime(selected.occurredAt)} · ${selected.actorName ?? t(`audit.actorTypes.${selected.actorType}`)}${selected.actorEmail ? ' · ' + selected.actorEmail : ''}`">
      <VCardText>
        <VList density="compact" class="mb-2">
          <VListItem :title="t('audit.resource')" :subtitle="`${selected.resourceType ?? '—'} ${selected.resourceId ?? ''}`" />
          <VListItem :title="t('audit.outcome')" :subtitle="t(`audit.outcomes.${selected.outcome}`)" />
          <VListItem v-if="selected.ip || selected.requestId" :title="t('audit.origin')" :subtitle="[selected.ip, selected.requestId].filter(Boolean).join(' · ')" />
          <VListItem v-if="selected.breakGlassId" :title="t('audit.breakGlass')" :subtitle="selected.breakGlassId" />
        </VList>
        <template v-if="diff.length">
          <div class="d-flex align-center mb-1">
            <div class="text-subtitle-2">{{ t('audit.diffTitle') }}</div>
            <VSpacer />
            <VSwitch v-model="changedOnly" :label="t('audit.changedOnly')" density="compact" hide-details color="primary" />
          </div>
          <VTable density="compact" data-testid="audit-diff">
            <thead><tr><th>{{ t('audit.field') }}</th><th>{{ t('audit.before') }}</th><th>{{ t('audit.after') }}</th></tr></thead>
            <tbody>
              <tr v-for="d in diff.filter((x) => !changedOnly || x.changed)" :key="d.key" :class="{ 'diff-changed': d.changed }">
                <td><code>{{ d.key }}</code></td>
                <td :class="{ 'text-error': d.changed }" style="word-break: break-word">{{ d.before }}</td>
                <td :class="{ 'text-success': d.changed }" style="word-break: break-word">{{ d.after }}</td>
              </tr>
            </tbody>
          </VTable>
        </template>
        <template v-if="Object.keys(selected.metadata ?? {}).length">
          <div class="text-subtitle-2 mt-4 mb-1">{{ t('audit.metadata') }}</div>
          <pre class="text-caption" style="white-space: pre-wrap">{{ JSON.stringify(selected.metadata, null, 2) }}</pre>
        </template>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="selected = null">{{ t('actions.done') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
</template>

<style scoped>
.diff-changed {
  background: rgba(var(--v-theme-warning), 0.08);
}
</style>
