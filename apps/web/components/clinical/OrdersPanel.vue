<script setup lang="ts">
import { CATEGORY_ICON, ORDER_STATUS_COLOR, type DiagnosticTest, type OrderSummary, type PartnerLab } from '~/composables/useOrders';

/**
 * The tests ordered at this visit (FR-ORD-001, 003, 004): lab and radiology orders with where each stands, and — while the
 * visit takes orders — the dialog to order more from the clinic's catalog, to its own laboratory or to a partner lab.
 * A result opens in the order's own dialog, where it is read and marked as read.
 */
const props = defineProps<{ encounterId: string; orderable: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();

const orders = ref<OrderSummary[]>([]);
const loadError = ref<string | null>(null);
const detailId = ref<string | null>(null);

let seq = 0;
async function load(fresh = false) {
  const mine = ++seq; // an answer for a visit we have left must not fill this one
  loadError.value = null;
  if (fresh) orders.value = [];
  try {
    const rows = await apiCall<OrderSummary[]>(`/v1/encounters/${props.encounterId}/orders`);
    if (mine === seq) orders.value = rows;
  } catch (e) {
    if (mine === seq) {
      orders.value = [];
      loadError.value = describe(e);
    }
  }
}
watch(() => props.encounterId, () => load(true), { immediate: true });
const changed = async () => {
  await load();
  emit('changed');
};

// ---- ordering --------------------------------------------------------------------------------
const dialog = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const catalog = ref<DiagnosticTest[]>([]);
const labs = ref<PartnerLab[]>([]);
const form = reactive({ testIds: [] as string[], destination: 'internal' as 'internal' | 'partner', partnerLabId: null as string | null, note: '' });

async function openDialog() {
  error.value = null;
  Object.assign(form, { testIds: [], destination: 'internal', partnerLabId: null, note: '' });
  dialog.value = true;
  try {
    [catalog.value, labs.value] = await Promise.all([apiCall<DiagnosticTest[]>('/v1/diagnostic-tests'), apiCall<PartnerLab[]>('/v1/partner-labs')]);
  } catch (e) {
    error.value = describe(e);
  }
}
const items = computed(() =>
  catalog.value.map((c) => ({ value: c.id, title: c.name, subtitle: [c.code, t(`orders.category.${c.category}`), c.loincCode ? `LOINC ${c.loincCode}` : null].filter(Boolean).join(' · '), category: c.category })),
);
const canOrder = computed(() => form.testIds.length > 0 && (form.destination === 'internal' || Boolean(form.partnerLabId)));
watch(() => form.destination, (d) => { if (d === 'internal') form.partnerLabId = null; });

async function submit() {
  if (busy.value || !canOrder.value) return;
  busy.value = true;
  error.value = null;
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/orders`, { method: 'POST', body: { testIds: form.testIds, destination: form.destination, partnerLabId: form.partnerLabId, note: form.note.trim() || null } });
    dialog.value = false;
    await changed();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard data-testid="orders-panel">
    <VCardTitle class="d-flex align-center flex-wrap ga-2 text-subtitle-1">
      {{ t('orders.panel.title') }}
      <VSpacer />
      <VBtn v-if="orderable" size="small" variant="tonal" color="primary" prepend-icon="mdi-flask-plus-outline" data-testid="orders-add" @click="openDialog">{{ t('orders.panel.add') }}</VBtn>
    </VCardTitle>
    <VCardText>
      <VAlert v-if="loadError" type="error" variant="tonal" density="compact" class="mb-3" :text="loadError" />
      <p v-if="!orders.length && !loadError" class="text-body-medium text-medium-emphasis">{{ orderable ? t('orders.panel.none') : t('orders.panel.noneClosed') }}</p>
      <VTable v-else-if="orders.length" density="compact">
        <thead>
          <tr>
            <th>{{ t('orders.columns.test') }}</th>
            <th>{{ t('orders.columns.destination') }}</th>
            <th>{{ t('orders.columns.status') }}</th>
            <th>{{ t('orders.columns.result') }}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="o in orders" :key="o.id" :data-testid="`order-${o.number}`">
            <td>
              <VIcon :icon="CATEGORY_ICON[o.category]" size="small" class="mr-1" />
              <span class="font-weight-medium">{{ o.testName }}</span>
              <div class="text-body-small text-medium-emphasis">{{ o.number }} · {{ fmt.dateTime(o.orderedAt) }}</div>
            </td>
            <td>{{ o.destination === 'partner' ? (o.partnerLabName ?? t('orders.destination.partner')) : t('orders.destination.internal') }}</td>
            <td><VChip size="x-small" :color="ORDER_STATUS_COLOR[o.status]" variant="flat">{{ t(`orders.status.${o.status}`) }}</VChip></td>
            <td>
              <template v-if="o.status === 'resulted'">
                <VChip v-if="o.flaggedCount" size="x-small" color="error" variant="tonal" class="mr-1">{{ t('orders.panel.flagged', { n: o.flaggedCount }) }}</VChip>
                <VChip v-if="o.reportCount" size="x-small" variant="tonal" prepend-icon="mdi-file-pdf-box" class="mr-1">{{ o.reportCount }}</VChip>
                <VChip v-if="o.unread" size="x-small" color="warning" variant="tonal">{{ t('orders.detail.unread') }}</VChip>
                <VChip v-else size="x-small" color="success" variant="tonal">{{ t('orders.panel.read') }}</VChip>
              </template>
              <span v-else class="text-medium-emphasis">—</span>
            </td>
            <td class="text-right"><VBtn size="small" variant="text" :data-testid="`order-open-${o.number}`" @click="detailId = o.id">{{ t('orders.panel.open') }}</VBtn></td>
          </tr>
        </tbody>
      </VTable>
    </VCardText>
  </VCard>

  <VDialog v-model="dialog" max-width="560">
    <VCard>
      <VCardTitle>{{ t('orders.panel.dialogTitle') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-3" :text="error" />
        <p v-if="!items.length && !error" class="text-body-medium text-medium-emphasis mb-3" data-testid="orders-empty-catalog">
          {{ t('orders.panel.emptyCatalog') }}
          <VBtn v-if="auth.can('config.manage')" variant="text" size="small" to="/settings/diagnostics" data-testid="orders-open-catalog">{{ t('orders.panel.openCatalog') }}</VBtn>
        </p>
        <VAutocomplete v-model="form.testIds" :items="items" :label="t('orders.panel.tests')" multiple chips closable-chips density="comfortable" class="mb-3" data-testid="orders-tests">
          <template #item="{ props: p, item }"><VListItem v-bind="p" :subtitle="item.subtitle" :prepend-icon="CATEGORY_ICON[item.category]" /></template>
        </VAutocomplete>
        <VRadioGroup v-model="form.destination" inline density="compact" hide-details class="mb-2" :label="t('orders.panel.destination')">
          <VRadio value="internal" :label="t('orders.destination.internal')" data-testid="orders-dest-internal" />
          <VRadio value="partner" :label="t('orders.destination.partner')" :disabled="!labs.length" data-testid="orders-dest-partner" />
        </VRadioGroup>
        <VSelect v-if="form.destination === 'partner'" v-model="form.partnerLabId" :items="labs" item-title="name" item-value="id" :label="t('orders.panel.lab')" density="comfortable" class="mb-3" data-testid="orders-lab" />
        <VTextarea v-model="form.note" :label="t('orders.panel.note')" rows="2" auto-grow maxlength="500" :counter="500" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!canOrder" :loading="busy" data-testid="orders-submit" @click="submit">{{ t('orders.panel.submit', { n: form.testIds.length }) }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <ClinicalOrderDetail v-model="detailId" @changed="changed" />
</template>
