<script setup lang="ts">
import { MOVEMENT_ICON, toMilli, type AdjustmentView, type StockCard } from '~/composables/usePharmacy';

/** FR-PHM-006: the stock card of one item — batches and every movement, newest first. */
const { t } = useI18n();
const route = useRoute();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = usePharmacyErrors();
const id = computed(() => String(route.params.id));
const batchId = ref<string | null>(typeof route.query.batch === 'string' ? route.query.batch : null);
const from = ref('');
const to = ref('');
const card = ref<StockCard | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);
useHead({ title: () => card.value?.medication.name ?? t('nav.pharmacy') });

async function load() {
  loading.value = true;
  error.value = null;
  try {
    card.value = await apiCall<StockCard>(`/v1/pharmacy/stock/${id.value}`, { query: { batchId: batchId.value ?? undefined, from: from.value || undefined, to: to.value || undefined, limit: 500 } });
  } catch (e) {
    error.value = describe(e);
  } finally {
    loading.value = false;
  }
}
watch([batchId, from, to], () => {
  void navigateTo({ query: batchId.value ? { batch: batchId.value } : {} }, { replace: true });
  void load();
});
onMounted(load);

const adjusting = ref<'adjustment' | 'opname' | null>(null);
const posted = ref<string | null>(null);
async function onPosted(a: AdjustmentView) {
  posted.value = t('pharmacy.adjust.posted', { number: a.number });
  await load();
}

const headers = computed(() => [
  { title: t('pharmacy.when'), key: 'at' },
  { title: t('pharmacy.card.movement'), key: 'kind' },
  { title: t('pharmacy.batch.no'), key: 'batchNo' },
  { title: t('pharmacy.card.change'), key: 'quantity', align: 'end' as const },
  { title: t('pharmacy.card.batchBalance'), key: 'batchBalance', align: 'end' as const },
  { title: t('pharmacy.card.itemBalance'), key: 'itemBalance', align: 'end' as const },
  { title: t('pharmacy.card.reference'), key: 'reference', sortable: false },
  { title: t('pharmacy.by'), key: 'actorName' },
]);
const batchItems = computed(() => [{ value: null, title: t('pharmacy.card.allBatches') }, ...(card.value?.batches ?? []).map((b) => ({ value: b.id, title: `${b.batchNo} · ${fmt.value.date(`${b.expiryDate}T12:00:00Z`)}` }))]);
const day = (d: string) => fmt.value.date(`${d}T12:00:00Z`);
const usable = computed(() => (card.value?.batches ?? []).filter((b) => !b.expired).reduce((s, b) => s + toMilli(b.onHand), 0) / 1000);
</script>

<template>
  <VAlert v-if="error && !card" type="error" variant="tonal" :text="error" />
  <div v-else-if="card">
    <div class="d-flex align-center flex-wrap ga-3 mb-4">
      <VBtn icon="mdi-arrow-left" variant="text" to="/pharmacy?tab=stock" :title="t('actions.back')" />
      <div>
        <h1 class="text-h5">{{ card.medication.name }} <span class="text-medium-emphasis">{{ card.medication.strength }}</span></h1>
        <div class="text-body-2 text-medium-emphasis">{{ [card.medication.form, card.medication.dispenseUnit !== card.medication.form ? card.medication.dispenseUnit : null, card.medication.itemType === 'consumable' ? t('pharmacy.itemType.consumable') : null].filter(Boolean).join(' · ') }}</div>
      </div>
      <VSpacer />
      <template v-if="auth.can('pharmacy.stock') && card.batches.some((b) => b.onHand > 0)">
        <VBtn variant="tonal" prepend-icon="mdi-tune-variant" data-testid="open-adjust" @click="adjusting = 'adjustment'">{{ t('pharmacy.adjust.open') }}</VBtn>
        <VBtn variant="tonal" prepend-icon="mdi-clipboard-check-outline" data-testid="open-count" @click="adjusting = 'opname'">{{ t('pharmacy.adjust.openCount') }}</VBtn>
      </template>
    </div>
    <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" @click:close="error = null" />
    <VAlert v-if="posted" type="success" variant="tonal" class="mb-4" closable :text="posted" data-testid="adjust-posted" @click:close="posted = null" />

    <VRow class="mb-2">
      <VCol cols="12" sm="4"><VCard variant="tonal"><VCardText><div class="text-caption">{{ t('pharmacy.stock.onHand') }}</div><div class="text-h5" data-testid="card-onhand">{{ fmt.number(card.onHand) }}</div></VCardText></VCard></VCol>
      <VCol cols="12" sm="4"><VCard variant="tonal"><VCardText><div class="text-caption">{{ t('pharmacy.stock.usable') }}</div><div class="text-h5">{{ fmt.number(usable) }}</div></VCardText></VCard></VCol>
      <VCol cols="12" sm="4"><VCard variant="tonal" :color="card.medication.minStock !== null && usable <= card.medication.minStock ? 'warning' : undefined"><VCardText><div class="text-caption">{{ t('pharmacy.stock.minStock') }}</div><div class="text-h5">{{ card.medication.minStock === null ? '—' : fmt.number(card.medication.minStock) }}</div></VCardText></VCard></VCol>
    </VRow>

    <VCard class="mb-4">
      <VCardTitle class="text-subtitle-1">{{ t('pharmacy.card.batches') }}</VCardTitle>
      <VTable density="compact">
        <thead><tr><th>{{ t('pharmacy.batch.no') }}</th><th>{{ t('pharmacy.batch.expiry') }}</th><th class="text-end">{{ t('pharmacy.batch.onHand') }}</th><th /></tr></thead>
        <tbody>
          <tr v-for="b in card.batches" :key="b.id" :class="{ 'text-disabled': b.onHand === 0 }">
            <td>{{ b.batchNo }}</td>
            <td class="text-no-wrap">{{ day(b.expiryDate) }}
              <VChip v-if="b.expired && b.onHand > 0" size="x-small" color="error" variant="tonal" class="ml-1">{{ t('pharmacy.batch.expired') }}</VChip>
              <VChip v-else-if="b.nearExpiry && b.onHand > 0" size="x-small" color="warning" variant="tonal" class="ml-1">{{ t('pharmacy.batch.nearExpiry', { n: b.daysToExpiry }) }}</VChip>
            </td>
            <td class="text-end">{{ fmt.number(b.onHand) }}</td>
            <td class="text-end"><VBtn size="small" variant="text" @click="batchId = b.id">{{ t('pharmacy.card.showBatch') }}</VBtn></td>
          </tr>
        </tbody>
      </VTable>
    </VCard>

    <VCard>
      <VCardText class="d-flex flex-wrap ga-3 align-center">
        <VSelect v-model="batchId" :items="batchItems" density="compact" hide-details :label="t('pharmacy.batch.no')" style="max-width: 280px" />
        <VTextField v-model="from" type="date" density="compact" hide-details :label="t('pharmacy.card.from')" style="max-width: 180px" />
        <VTextField v-model="to" type="date" density="compact" hide-details :label="t('pharmacy.card.to')" style="max-width: 180px" />
      </VCardText>
      <VDataTable :headers="headers" :items="card.movements" item-value="seq" :loading="loading" density="compact" :items-per-page="50" :no-data-text="t('pharmacy.card.empty')" data-testid="stock-card">
        <template #item.at="{ item }"><span class="text-no-wrap">{{ fmt.dateTime(item.at) }}</span></template>
        <template #item.batchNo="{ item }"><span class="text-no-wrap">{{ item.batchNo }}</span></template>
        <template #item.kind="{ item }"><span class="text-no-wrap"><VIcon :icon="MOVEMENT_ICON[item.kind]" size="small" class="mr-1" />{{ t(`pharmacy.card.kinds.${item.kind}`) }}</span></template>
        <template #item.quantity="{ item }"><span :class="item.quantity < 0 ? 'text-error' : 'text-success'">{{ item.quantity > 0 ? '+' : '' }}{{ fmt.number(item.quantity) }}</span></template>
        <template #item.batchBalance="{ item }">{{ fmt.number(item.batchBalance) }}</template>
        <template #item.itemBalance="{ item }"><b>{{ fmt.number(item.itemBalance) }}</b></template>
        <template #item.reference="{ item }">
          <NuxtLink v-if="item.reference.type === 'dispense' && item.reference.prescriptionId" :to="`/pharmacy/prescriptions/${item.reference.prescriptionId}`">{{ item.reference.number }} · {{ item.reference.detail }}</NuxtLink>
          <span v-else>{{ item.reference.number }}<template v-if="item.reference.detail"> · {{ item.reference.detail }}</template></span>
        </template>
      </VDataTable>
    </VCard>

    <PharmacyAdjustmentDialog v-if="adjusting" :model-value="!!adjusting" :kind="adjusting" :item-name="[card.medication.name, card.medication.strength].filter(Boolean).join(' ')" :unit="card.medication.dispenseUnit" :batches="card.batches.filter((b) => b.onHand > 0)" @update:model-value="(v: boolean) => { if (!v) adjusting = null; }" @posted="onPosted" @stale="load" />
  </div>
</template>
