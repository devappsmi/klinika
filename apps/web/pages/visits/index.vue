<script setup lang="ts">
import { ENCOUNTER_STATUS_COLOR, type EncounterStatus } from '~/composables/useClinical';

/**
 * Visit register: the visits of all patients — search one box, period, status, or one patient's visits — and where each
 * stands. The filters live in the address, so the back button and a shared link bring the same list back.
 */
const { t } = useI18n();
useHead({ title: t('nav.visits') });
const route = useRoute();
const router = useRouter();
const { fmt } = useLocalization();

const PERIODS = ['today', '7d', '30d', 'month', 'all', 'custom'] as const;
type Period = (typeof PERIODS)[number];
const STATUSES: EncounterStatus[] = ['draft', 'in_progress', 'finalized', 'amended', 'closed', 'cancelled'];
const PAGE_SIZES = [10, 25, 50, 100];

interface State { search: string; patientId: string; from: string; to: string; period: Period; statuses: EncounterStatus[]; page: number; size: number }
const one = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');
/** The address → the filters. Anything odd (a bad page, an unknown status) falls back to the default. */
function parse(q: Record<string, unknown>): State {
  const patientId = one(q.patientId);
  const from = one(q.from);
  const to = one(q.to);
  const wanted = one(q.period);
  // Dates in the address mean "dates"; a patient's own list starts with all of their visits, the register with the last week.
  const period: Period = from || to ? 'custom' : (PERIODS as readonly string[]).includes(wanted) ? (wanted as Period) : patientId ? 'all' : '7d';
  const size = Number(one(q.size));
  return {
    search: one(q.q),
    patientId,
    from,
    to,
    period,
    statuses: one(q.status).split(',').filter((x) => (STATUSES as string[]).includes(x)) as EncounterStatus[],
    page: Math.max(1, Math.floor(Number(one(q.page))) || 1),
    size: PAGE_SIZES.includes(size) ? size : 25,
  };
}
/** The filters → the address (only what differs from the defaults, so the plain page has a plain address). */
function toUrl(s: State): Record<string, string> {
  const q: Record<string, string> = {};
  if (s.search.trim()) q.q = s.search.trim();
  if (s.patientId) q.patientId = s.patientId;
  if (s.period === 'custom') {
    q.period = 'custom';
    if (s.from) q.from = s.from;
    if (s.to) q.to = s.to;
  } else if (s.period !== (s.patientId ? 'all' : '7d')) q.period = s.period;
  if (s.statuses.length) q.status = s.statuses.join(',');
  if (s.page > 1) q.page = String(s.page);
  if (s.size !== 25) q.size = String(s.size);
  return q;
}

const initial = parse(route.query);
const search = ref(initial.search);
const patientId = ref(initial.patientId);
const from = ref(initial.from);
const to = ref(initial.to);
const period = ref<Period>(initial.period);
const statuses = ref<EncounterStatus[]>(initial.statuses);
const page = ref(initial.page);
const pageSize = ref(initial.size);

// The search is sent a moment after typing stops. (The field's clear button sets it to null.)
const term = ref(search.value.trim());
let timer: ReturnType<typeof setTimeout> | undefined;
watch(search, (v) => {
  clearTimeout(timer);
  timer = setTimeout(() => { term.value = (v ?? '').trim(); }, 350);
});
onBeforeUnmount(() => clearTimeout(timer));

interface Row { id: string; status: EncounterStatus; startedAt: string; finalizedAt: string | null; mrn: string; patientId: string; patientName: string; practitionerName: string; chiefComplaint: string | null; primaryDiagnosis: string | null; queueLabel: string | null; siteName: string }
interface Result { total: number; patients: number; page: number; pageSize: number; patient: { id: string; mrn: string; displayName: string } | null; range: { from: string | null; to: string | null } | null; rows: Row[] }

const query = computed(() => ({
  ...(term.value ? { q: term.value } : {}),
  ...(patientId.value ? { patientId: patientId.value } : {}),
  ...(period.value === 'custom' ? { ...(from.value ? { from: from.value } : {}), ...(to.value ? { to: to.value } : {}) } : period.value !== 'all' ? { period: period.value } : {}),
  ...(statuses.value.length ? { status: statuses.value.join(',') } : {}),
  page: page.value,
  pageSize: pageSize.value,
}));
const { data, pending, error, refresh } = useApi<Result>('/v1/visits', { query });

// Any filter change starts again from the first page. Synchronous, so the request that the change causes already says page 1.
watch([term, patientId, period, from, to, statuses, pageSize], () => { page.value = 1; }, { deep: true, flush: 'sync' });
const current = (): State => ({ search: term.value, patientId: patientId.value, from: from.value, to: to.value, period: period.value, statuses: statuses.value, page: page.value, size: pageSize.value });
// The address follows the filters (replace, so each keystroke is not a history step) ...
watch(query, () => { router.replace({ query: toUrl(current()) }); }, { deep: true });
// ... and the filters follow the address when it is changed from outside (the menu entry, a shared link, back and forward).
watch(() => route.query, (q) => {
  const want = parse(q);
  if (JSON.stringify(toUrl(want)) === JSON.stringify(toUrl(current()))) return;
  search.value = want.search;
  term.value = want.search.trim();
  patientId.value = want.patientId;
  from.value = want.from;
  to.value = want.to;
  period.value = want.period;
  statuses.value = want.statuses;
  pageSize.value = want.size;
  page.value = want.page; // last: the changes above reset it to 1
});
// A page beyond the last one (an old link, or the list shrank) shows the last page.
watch(data, (d) => { if (d && d.total > 0 && page.value > pages.value) page.value = pages.value; });

const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / pageSize.value)));
const headers = computed(() => [
  { title: t('visits.columns.when'), key: 'startedAt', sortable: false },
  { title: t('visits.columns.patient'), key: 'patientName', sortable: false },
  { title: t('visits.columns.practitioner'), key: 'practitionerName', sortable: false },
  { title: t('visits.columns.reason'), key: 'reason', sortable: false },
  { title: t('visits.columns.status'), key: 'status', sortable: false },
  { title: '', key: 'actions', sortable: false, align: 'end' as const },
]);
const reason = (r: Row) => [r.chiefComplaint, r.primaryDiagnosis].filter(Boolean).join(' — ');
const detailId = ref<string | null>(null);
const clearPatient = () => { patientId.value = ''; if (period.value === 'all') period.value = '7d'; };
const describe = useClinicalErrors();
const rangeInvalid = computed(() => period.value === 'custom' && Boolean(from.value) && Boolean(to.value) && from.value > to.value);
const failed = computed(() => (rangeInvalid.value ? t('visits.rangeInvalid') : error.value ? describe(error.value) : null));
// The days asked, as written (YYYY-MM-DD): a calendar day has no time zone to guess.
const rangeText = computed(() => {
  const r = data.value?.range;
  if (!r) return null;
  return r.from && r.to ? t('visits.rangeBoth', { from: r.from, to: r.to }) : r.from ? t('visits.rangeFrom', { from: r.from }) : t('visits.rangeTo', { to: r.to ?? '' });
});
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.visits') }}</h1>
    <VSpacer />
    <span v-if="rangeText" class="text-body-medium text-medium-emphasis" data-testid="visits-range">{{ rangeText }}</span>
    <span v-if="data" class="text-body-medium text-medium-emphasis" data-testid="visits-summary">{{ t('visits.summary', { total: fmt.number(data.total), patients: fmt.number(data.patients) }) }}</span>
    <VBtn icon="mdi-refresh" variant="text" :loading="pending" :title="t('actions.refresh')" :aria-label="t('actions.refresh')" @click="refresh()" />
  </div>

  <VCard class="mb-4">
    <VCardText class="d-flex flex-column ga-3">
      <VTextField v-model="search" prepend-inner-icon="mdi-magnify" :label="t('visits.search')" clearable hide-details density="comfortable" data-testid="visits-search" @click:clear="term = ''" />
      <div class="d-flex flex-wrap align-center ga-3">
        <div style="max-width: 100%; overflow-x: auto">
          <VBtnToggle v-model="period" mandatory density="comfortable" variant="outlined" divided color="primary" :aria-label="t('visits.period.label')" data-testid="visits-period">
            <VBtn v-for="p in PERIODS" :key="p" :value="p" size="small" :data-testid="`visits-period-${p}`">{{ t(`visits.period.${p}`) }}</VBtn>
          </VBtnToggle>
        </div>
        <template v-if="period === 'custom'">
          <VTextField v-model="from" type="date" :label="t('visits.from')" density="compact" hide-details style="max-width: 14rem" data-testid="visits-from" />
          <VTextField v-model="to" type="date" :label="t('visits.to')" density="compact" hide-details style="max-width: 14rem" data-testid="visits-to" />
        </template>
        <VChip v-if="patientId" closable color="primary" variant="tonal" data-testid="visits-patient" @click:close="clearPatient">
          {{ data?.patient ? t('visits.patientFilter', { name: data.patient.displayName, mrn: data.patient.mrn }) : t('visits.patientFilterShort') }}
        </VChip>
      </div>
      <VChipGroup v-model="statuses" multiple filter selected-class="text-primary" :aria-label="t('visits.statusLabel')" data-testid="visits-status">
        <VChip v-for="s in STATUSES" :key="s" :value="s" variant="outlined" size="small" :data-testid="`visits-status-${s}`">{{ t(`clinical.encounter.status.${s}`) }}</VChip>
      </VChipGroup>
    </VCardText>
  </VCard>

  <VAlert v-if="failed" type="error" variant="tonal" density="compact" class="mb-3" :text="failed" />
  <VCard>
    <VDataTable :headers="headers" :items="data?.rows ?? []" :loading="pending" item-value="id" density="comfortable" :items-per-page="-1" hide-default-footer :no-data-text="t('visits.none')" hover @click:row="(_: Event, { item }: { item: Row }) => (detailId = item.id)">
      <template #item.startedAt="{ item }">{{ fmt.dateTime(item.startedAt) }}</template>
      <template #item.patientName="{ item }">
        <div class="font-weight-medium">{{ item.patientName }}</div>
        <div class="text-body-small text-medium-emphasis">{{ item.mrn }}</div>
      </template>
      <template #item.reason="{ item }"><span class="text-body-medium">{{ reason(item) || '—' }}</span></template>
      <template #item.status="{ item }">
        <VChip size="x-small" :color="ENCOUNTER_STATUS_COLOR[item.status]" variant="flat">{{ t(`clinical.encounter.status.${item.status}`) }}</VChip>
      </template>
      <template #item.actions="{ item }">
        <VBtn icon="mdi-eye-outline" variant="text" size="small" :title="t('visits.view', { name: item.patientName })" :aria-label="t('visits.view', { name: item.patientName })" :data-testid="`visit-view-${item.id}`" @click.stop="detailId = item.id" />
      </template>
    </VDataTable>
    <VDivider />
    <div class="d-flex align-center flex-wrap ga-3 pa-3">
      <VSelect v-model="pageSize" :items="PAGE_SIZES" :label="t('visits.perPage')" density="compact" hide-details style="max-width: 12rem" />
      <VSpacer />
      <VPagination v-model="page" :length="pages" :total-visible="5" density="comfortable" data-testid="visits-pager" />
    </div>
  </VCard>

  <ClinicalVisitDetail v-model="detailId" />
</template>
