<script setup lang="ts">
import type { CodeHit, Diagnosis, Procedure } from '~/composables/useClinical';

/**
 * Diagnoses (FR-CLN-004…006) or procedures (FR-CLN-015). Search by code or words across the
 * code sets bundled with UCMS that the clinic uses (ICD-10 WHO, ICD-10-CM; OD-05) and its own
 * imported sets; the practitioner's favourites sit one click away; free text is always
 * possible. A category (a code with more specific codes under it) is marked. One primary diagnosis.
 */
const props = defineProps<{ kind: 'diagnosis' | 'procedure'; encounterId: string; rows: (Diagnosis | Procedure)[]; editable: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const auth = useAuth();
const describe = useClinicalErrors();
const path = computed(() => (props.kind === 'diagnosis' ? 'diagnoses' : 'procedures'));

const search = ref('');
const hits = ref<CodeHit[]>([]);
const favourites = ref<CodeHit[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

async function loadFavourites() {
  if (!auth.can('clinical.write')) return;
  try {
    favourites.value = await apiCall<CodeHit[]>('/v1/codes/favourites', { query: { kind: props.kind } });
  } catch {
    favourites.value = [];
  }
}
watch(() => props.editable, (v) => { if (v) void loadFavourites(); }, { immediate: true });

watch(search, (q) => {
  clearTimeout(timer);
  const term = (q ?? '').trim();
  if (term.length < 2) {
    hits.value = [];
    return;
  }
  timer = setTimeout(async () => {
    const mine = ++seq;
    loading.value = true;
    try {
      const r = await apiCall<CodeHit[]>('/v1/codes', { query: { kind: props.kind, q: term, limit: 15 } });
      if (mine === seq) hits.value = r;
    } catch {
      if (mine === seq) hits.value = [];
    } finally {
      if (mine === seq) loading.value = false;
    }
  }, 250);
});

async function add(body: { codeId?: string; display?: string }) {
  error.value = null;
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/${path.value}`, { method: 'POST', body });
    search.value = '';
    hits.value = [];
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  }
}
const addFree = () => { if (search.value.trim()) void add({ display: search.value.trim() }); };
async function remove(id: string) {
  error.value = null;
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/${path.value}/${id}`, { method: 'DELETE' });
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  }
}
async function update(id: string, body: Record<string, unknown>) {
  error.value = null;
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/diagnoses/${id}`, { method: 'PATCH', body });
    emit('changed');
  } catch (e) {
    error.value = describe(e);
  }
}
/**
 * The favourite matching a recorded row: the same code id, or — for a bundled set — the same
 * set and code in another edition (favourites show the current edition).
 */
const favouriteOf = (r: Diagnosis | Procedure) =>
  r.codeId ? favourites.value.find((f) => f.id === r.codeId || (f.source === 'bundled' && f.code === r.code && r.codeSystem?.startsWith(`${f.system}@`))) : undefined;
async function toggleFavourite(r: Diagnosis | Procedure) {
  if (!r.codeId) return;
  const fav = favouriteOf(r);
  try {
    await apiCall(`/v1/codes/favourites/${fav?.id ?? r.codeId}`, { method: fav ? 'DELETE' : 'PUT' });
    await loadFavourites();
  } catch (e) {
    error.value = describe(e);
  }
}
const CERTAINTIES = ['confirmed', 'provisional', 'differential'] as const;
const asDx = (r: Diagnosis | Procedure) => r as Diagnosis;
</script>

<template>
  <VCard>
    <VCardTitle class="text-subtitle-1">{{ t(kind === 'diagnosis' ? 'clinical.dx.title' : 'clinical.proc.title') }}</VCardTitle>
    <VCardText>
      <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-3" :text="error" />
      <VList v-if="rows.length" density="compact" class="mb-2" border rounded>
        <VListItem v-for="r in rows" :key="r.id">
          <VListItemTitle class="text-wrap">
            <VChip v-if="kind === 'diagnosis' && asDx(r).rank === 'primary'" size="x-small" color="primary" variant="flat" class="mr-2">{{ t('clinical.dx.primary') }}</VChip>
            <span v-if="r.code" class="font-weight-medium mr-1 code">{{ r.code }}</span>{{ r.display }}
            <VChip v-if="kind === 'diagnosis' && asDx(r).certainty !== 'confirmed'" size="x-small" variant="tonal" class="ml-2">{{ t(`clinical.dx.certainty.${asDx(r).certainty}`) }}</VChip>
            <VChip v-if="!r.code" size="x-small" variant="outlined" class="ml-2">{{ t('clinical.dx.freeText') }}</VChip>
          </VListItemTitle>
          <VListItemSubtitle v-if="r.codeSystem">{{ r.codeSystem }}</VListItemSubtitle>
          <template v-if="editable" #append>
            <VBtn v-if="r.codeId" :icon="favouriteOf(r) ? 'mdi-star' : 'mdi-star-outline'" size="small" variant="text" color="warning" :title="t('clinical.dx.favourite')" @click="toggleFavourite(r)" />
            <VMenu v-if="kind === 'diagnosis'">
              <template #activator="{ props: p }"><VBtn v-bind="p" icon="mdi-dots-vertical" size="small" variant="text" /></template>
              <VList density="compact">
                <VListItem v-if="asDx(r).rank !== 'primary'" :title="t('clinical.dx.makePrimary')" @click="update(r.id, { rank: 'primary' })" />
                <VListItem v-for="c in CERTAINTIES.filter((x) => x !== asDx(r).certainty)" :key="c" :title="t(`clinical.dx.certainty.${c}`)" @click="update(r.id, { certainty: c })" />
              </VList>
            </VMenu>
            <VBtn icon="mdi-delete-outline" size="small" variant="text" :title="t('actions.delete')" @click="remove(r.id)" />
          </template>
        </VListItem>
      </VList>
      <p v-else class="text-body-2 text-medium-emphasis mb-2">{{ t(kind === 'diagnosis' ? 'clinical.dx.none' : 'clinical.proc.none') }}</p>

      <template v-if="editable">
        <div v-if="favourites.length" class="d-flex flex-wrap ga-1 mb-2">
          <VChip v-for="f in favourites" :key="f.id" size="small" prepend-icon="mdi-star" variant="tonal" @click="add({ codeId: f.id })">{{ f.code }} {{ f.display }}</VChip>
        </div>
        <VTextField v-model="search" :label="t(kind === 'diagnosis' ? 'clinical.dx.search' : 'clinical.proc.search')" prepend-inner-icon="mdi-magnify" :loading="loading" hide-details density="compact" :data-testid="`${kind}-search`" @keydown.enter.prevent="addFree" />
        <VList v-if="search.trim().length >= 2" density="compact" border rounded class="mt-1 hits">
          <VListItem v-for="h in hits" :key="h.id" :subtitle="`${h.systemName} ${h.version}`" :data-testid="`code-hit-${h.system}-${h.code}`" @click="add({ codeId: h.id })">
            <VListItemTitle class="text-wrap">
              <span class="font-weight-medium code mr-1">{{ h.code }}</span>{{ h.display }}
              <VChip v-if="h.leaf === false" size="x-small" variant="outlined" class="ml-2" :title="t('clinical.dx.categoryHint')">{{ t('clinical.dx.category') }}</VChip>
            </VListItemTitle>
          </VListItem>
          <VListItem prepend-icon="mdi-text" :title="t('clinical.dx.useFreeText', { text: search.trim() })" :data-testid="`${kind}-free-text`" @click="addFree" />
        </VList>
      </template>
    </VCardText>
  </VCard>
</template>

<style scoped>
.code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.hits {
  max-height: 280px;
  overflow-y: auto;
}
</style>
