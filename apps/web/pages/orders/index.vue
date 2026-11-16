<script setup lang="ts">
import { CATEGORY_ICON, ORDER_CATEGORIES, ORDER_STATUSES, ORDER_STATUS_COLOR, type OrderCategory, type OrderRow, type OrderStatus, type OrderWorklist } from '~/composables/useOrders';

/**
 * Orders and results (FR-ORD-001, 004, 008): the lab and radiology orders of all patients — search, status, category — and
 * the results that are in but not yet marked as read, first. The filters live in the address, so the back button and a
 * shared link bring the same list back.
 */
const { t } = useI18n();
useHead({ title: t('nav.orders') });
const route = useRoute();
const router = useRouter();
const { fmt } = useLocalization();
const describe = useClinicalErrors();

const PAGE_SIZES = [10, 25, 50, 100];
interface State { search: string; patientId: string; statuses: OrderStatus[]; category: OrderCategory | ''; unread: boolean; page: number; size: number }
const one = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');
/** The address → the filters. Anything odd (a bad page, an unknown status) falls back to the default. */
function parse(q: Record<string, unknown>): State {
  const size = Number(one(q.size));
  const category = one(q.category);
  return {
    search: one(q.q),
    patientId: one(q.patientId),
    statuses: one(q.status).split(',').filter((x) => (ORDER_STATUSES as string[]).includes(x)) as OrderStatus[],
    category: (ORDER_CATEGORIES as string[]).includes(category) ? (category as OrderCategory) : '',
    unread: one(q.unread) === 'true',
    page: Math.max(1, Math.floor(Number(one(q.page))) || 1),
    size: PAGE_SIZES.includes(size) ? size : 25,
  };
}
/** The filters → the address (only what differs from the defaults). */
function toUrl(s: State): Record<string, string> {
  const q: Record<string, string> = {};
  if (s.search.trim()) q.q = s.search.trim();
  if (s.patientId) q.patientId = s.patientId;
  if (s.statuses.length) q.status = s.statuses.join(',');
  if (s.category) q.category = s.category;
  if (s.unread) q.unread = 'true';
  if (s.page > 1) q.page = String(s.page);
  if (s.size !== 25) q.size = String(s.size);
  return q;
}

const initial = parse(route.query);
const search = ref(initial.search);
const patientId = ref(initial.patientId);
const statuses = ref<OrderStatus[]>(initial.statuses);
const category = ref<OrderCategory | ''>(initial.category);
const unread = ref(initial.unread);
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

const query = computed(() => ({
  ...(term.value ? { q: term.value } : {}),
  ...(patientId.value ? { patientId: patientId.value } : {}),
  ...(statuses.value.length ? { status: statuses.value.join(',') } : {}),
  ...(category.value ? { category: category.value } : {}),
  ...(unread.value ? { unread: 'true' } : {}),
  page: page.value,
  pageSize: pageSize.value,
}));
const { data, pending, error, refresh } = useApi<OrderWorklist>('/v1/orders', { query });

// Any filter change starts again from the first page. Synchronous, so the request that the change causes already says page 1.
watch([term, patientId, statuses, category, unread, pageSize], () => { page.value = 1; }, { deep: true, flush: 'sync' });
const current = (): State => ({ search: term.value, patientId: patientId.value, statuses: statuses.value, category: category.value, unread: unread.value, page: page.value, size: pageSize.value });
watch(query, () => { router.replace({ query: toUrl(current()) }); }, { deep: true });
watch(() => route.query, (q) => {
  const want = parse(q);
  if (JSON.stringify(toUrl(want)) === JSON.stringify(toUrl(current()))) return;
  search.value = want.search;
  term.value = want.search.trim();
  patientId.value = want.patientId;
  statuses.value = want.statuses;
  category.value = want.category;
  unread.value = want.unread;
  pageSize.value = want.size;
  page.value = want.page; // last: the changes above reset it to 1
});
// A page beyond the last one (an old link, or the list shrank) shows the last page.
watch(data, (d) => { if (d && d.total > 0 && page.value > pages.value) page.value = pages.value; });

const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / pageSize.value)));
const headers = computed(() => [
  { title: t('orders.columns.ordered'), key: 'orderedAt', sortable: false },
  { title: t('orders.columns.patient'), key: 'patientName', sortable: false },
  { title: t('orders.columns.test'), key: 'testName', sortable: false },
  { title: t('orders.columns.destination'), key: 'destination', sortable: false },
  { title: t('orders.columns.status'), key: 'status', sortable: false },
  { title: t('orders.columns.result'), key: 'result', sortable: false },
  { title: '', key: 'actions', sortable: false, align: 'end' as const },
]);
const detailId = ref<string | null>(null);
const failed = computed(() => (error.value ? describe(error.value) : null));
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-headline-small">{{ t('nav.orders') }}</h1>
    <VSpacer />
    <span v-if="data" class="text-body-medium text-medium-emphasis" data-testid="orders-summary">{{ t('orders.summary', { total: fmt.number(data.total) }) }}</span>
    <VBtn icon="mdi-refresh" variant="text" :loading="pending" :title="t('actions.refresh')" :aria-label="t('actions.refresh')" @click="refresh()" />
  </div>

  <VCard class="mb-4">
    <VCardText class="d-flex flex-column ga-3">
      <VTextField v-model="search" prepend-inner-icon="mdi-magnify" :label="t('orders.search')" clearable hide-details density="comfortable" data-testid="orders-search" @click:clear="term = ''" />
      <div class="d-flex flex-wrap align-center ga-3">
        <VChip :color="unread ? 'warning' : undefined" :variant="unread ? 'flat' : 'outlined'" :prepend-icon="unread ? 'mdi-check' : 'mdi-email-mark-as-unread'" data-testid="orders-unread" @click="unread = !unread">
          {{ t('orders.unreadFilter', { n: fmt.number(data?.unreadTotal ?? 0) }) }}
        </VChip>
        <VBtnToggle v-model="category" density="comfortable" variant="outlined" divided color="primary" :aria-label="t('orders.categoryLabel')" data-testid="orders-category">
          <VBtn v-for="c in ORDER_CATEGORIES" :key="c" :value="c" size="small" :prepend-icon="CATEGORY_ICON[c]" :data-testid="`orders-category-${c}`">{{ t(`orders.category.${c}`) }}</VBtn>
        </VBtnToggle>
        <VChip v-if="patientId" closable color="primary" variant="tonal" data-testid="orders-patient" @click:close="patientId = ''">{{ t('orders.patientFilter') }}</VChip>
      </div>
      <VChipGroup v-model="statuses" multiple filter selected-class="text-primary" :aria-label="t('orders.statusLabel')" data-testid="orders-status">
        <VChip v-for="s in ORDER_STATUSES" :key="s" :value="s" variant="outlined" size="small" :data-testid="`orders-status-${s}`">{{ t(`orders.status.${s}`) }}</VChip>
      </VChipGroup>
    </VCardText>
  </VCard>

  <VAlert v-if="failed" type="error" variant="tonal" density="compact" class="mb-3" :text="failed" />
  <VCard>
    <VDataTable :headers="headers" :items="data?.rows ?? []" :loading="pending" item-value="id" density="comfortable" :items-per-page="-1" hide-default-footer :no-data-text="t('orders.none')" hover @click:row="(_: Event, { item }: { item: OrderRow }) => (detailId = item.id)">
      <template #item.orderedAt="{ item }">{{ fmt.dateTime(item.orderedAt) }}</template>
      <template #item.patientName="{ item }">
        <div class="font-weight-medium">{{ item.patientName }}</div>
        <div class="text-body-small text-medium-emphasis">{{ item.mrn }}</div>
      </template>
      <template #item.testName="{ item }">
        <VIcon :icon="CATEGORY_ICON[item.category]" size="small" class="mr-1" />{{ item.testName }}
        <div class="text-body-small text-medium-emphasis">{{ item.number }}</div>
      </template>
      <template #item.destination="{ item }">{{ item.destination === 'partner' ? (item.partnerLabName ?? t('orders.destination.partner')) : t('orders.destination.internal') }}</template>
      <template #item.status="{ item }">
        <VChip size="x-small" :color="ORDER_STATUS_COLOR[item.status]" variant="flat">{{ t(`orders.status.${item.status}`) }}</VChip>
      </template>
      <template #item.result="{ item }">
        <template v-if="item.status === 'resulted'">
          <VChip v-if="item.flaggedCount" size="x-small" color="error" variant="tonal" class="mr-1">{{ t('orders.panel.flagged', { n: item.flaggedCount }) }}</VChip>
          <VChip v-if="item.unread" size="x-small" color="warning" variant="tonal">{{ t('orders.detail.unread') }}</VChip>
          <VChip v-else size="x-small" color="success" variant="tonal">{{ t('orders.panel.read') }}</VChip>
        </template>
        <span v-else class="text-medium-emphasis">—</span>
      </template>
      <template #item.actions="{ item }">
        <VBtn icon="mdi-eye-outline" variant="text" size="small" :title="t('orders.view', { test: item.testName })" :aria-label="t('orders.view', { test: item.testName })" :data-testid="`order-view-${item.number}`" @click.stop="detailId = item.id" />
      </template>
    </VDataTable>
    <VDivider />
    <div class="d-flex align-center flex-wrap ga-3 pa-3">
      <VSelect v-model="pageSize" :items="PAGE_SIZES" :label="t('orders.perPage')" density="compact" hide-details style="max-width: 12rem" />
      <VSpacer />
      <VPagination v-model="page" :length="pages" :total-visible="5" density="comfortable" data-testid="orders-pager" />
    </div>
  </VCard>

  <ClinicalOrderDetail v-model="detailId" @changed="refresh()" />
</template>
