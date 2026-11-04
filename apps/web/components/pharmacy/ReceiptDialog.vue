<script setup lang="ts">
import { newRequestId, parseQuantity, type PickedMedication, type ReceiptView } from '~/composables/usePharmacy';

/** FR-PHM-002: goods receipt — supplier, and per line the item, batch, expiry, quantity and cost. */
const props = defineProps<{ currency: string; decimals: number; today: string }>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ posted: [receipt: ReceiptView] }>();
const { t } = useI18n();
const describe = usePharmacyErrors();

interface Line { medication: PickedMedication | null; batchNo: string; expiryDate: string; quantity: string; totalCostMinor: number | null }
const blank = (): Line => ({ medication: null, batchNo: '', expiryDate: '', quantity: '', totalCostMinor: null });
const form = reactive({ supplierName: '', supplierRef: '', receivedOn: '', note: '', lines: [blank()] as Line[] });
const requestId = ref(newRequestId());
const busy = ref(false);
const error = ref<string | null>(null);

watch(open, (v) => {
  if (!v) return;
  Object.assign(form, { supplierName: '', supplierRef: '', receivedOn: props.today, note: '', lines: [blank()] });
  requestId.value = newRequestId();
  error.value = null;
}, { immediate: true });

const lineProblem = (l: Line): string | null => {
  if (!l.medication) return t('pharmacy.receipt.needItem');
  if (!l.batchNo.trim()) return t('pharmacy.receipt.needBatch');
  if (!l.expiryDate) return t('pharmacy.receipt.needExpiry');
  if (l.expiryDate < props.today) return t('pharmacy.errors.BATCH_EXPIRED');
  if (!parseQuantity(l.quantity)) return t('pharmacy.quantityInvalid');
  if (l.totalCostMinor === null) return t('pharmacy.receipt.needCost');
  return null;
};
const valid = computed(() => form.supplierName.trim() && form.receivedOn && form.receivedOn <= props.today && form.lines.length > 0 && form.lines.every((l) => !lineProblem(l)));

async function post() {
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<ReceiptView>('/v1/pharmacy/receipts', {
      method: 'POST',
      body: {
        requestId: requestId.value,
        supplierName: form.supplierName.trim(),
        supplierRef: form.supplierRef.trim() || null,
        receivedOn: form.receivedOn,
        note: form.note.trim() || null,
        lines: form.lines.map((l) => ({ medicationId: l.medication!.id, batchNo: l.batchNo.trim(), expiryDate: l.expiryDate, quantity: parseQuantity(l.quantity), totalCostMinor: l.totalCostMinor })),
      },
    });
    open.value = false;
    emit('posted', r);
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VDialog v-model="open" max-width="980" scrollable>
    <VCard>
      <VCardTitle>{{ t('pharmacy.receipt.new') }}</VCardTitle>
      <VCardText>
        <p class="text-body-2 text-medium-emphasis mb-4">{{ t('pharmacy.receipt.intro') }}</p>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" data-testid="receipt-error" />
        <VRow dense>
          <VCol cols="12" md="5"><VTextField v-model="form.supplierName" :label="t('pharmacy.receipt.supplier') + ' *'" data-testid="receipt-supplier" /></VCol>
          <VCol cols="12" md="4"><VTextField v-model="form.supplierRef" :label="t('pharmacy.receipt.supplierRef')" :hint="t('pharmacy.receipt.supplierRefHint')" persistent-hint /></VCol>
          <VCol cols="12" md="3"><VTextField v-model="form.receivedOn" type="date" :max="today" :label="t('pharmacy.receipt.receivedOn') + ' *'" /></VCol>
        </VRow>
        <h3 class="text-subtitle-1 mt-4 mb-2">{{ t('pharmacy.receipt.lines') }}</h3>
        <div v-for="(l, i) in form.lines" :key="i" class="pa-3 mb-2 rounded border" :data-testid="`receipt-line-${i}`">
          <VRow dense align="center">
            <VCol cols="12" md="4"><PharmacyMedicationPicker v-model="l.medication" density="compact" :testid="`receipt-item-${i}`" /></VCol>
            <VCol cols="6" md="2"><VTextField v-model="l.batchNo" density="compact" :label="t('pharmacy.batch.no')" :data-testid="`receipt-batch-${i}`" /></VCol>
            <VCol cols="6" md="2"><VTextField v-model="l.expiryDate" density="compact" type="date" :min="today" :label="t('pharmacy.batch.expiry')" :data-testid="`receipt-expiry-${i}`" /></VCol>
            <VCol cols="6" md="1"><VTextField v-model="l.quantity" density="compact" inputmode="decimal" :label="t('pharmacy.qty')" :suffix="l.medication?.dispenseUnit ?? ''" :data-testid="`receipt-qty-${i}`" /></VCol>
            <VCol cols="6" md="2"><BillingMoneyField v-model="l.totalCostMinor" :currency="currency" :decimals="decimals" :label="t('pharmacy.receipt.lineCost')" :testid="`receipt-cost-${i}`" /></VCol>
            <VCol cols="12" md="1" class="text-right">
              <VBtn icon="mdi-delete-outline" variant="text" size="small" :disabled="form.lines.length === 1" :title="t('actions.remove')" @click="form.lines.splice(i, 1)" />
            </VCol>
          </VRow>
          <div v-if="lineProblem(l) && (l.medication || l.batchNo || l.quantity)" class="text-caption text-warning">{{ lineProblem(l) }}</div>
        </div>
        <VBtn variant="text" prepend-icon="mdi-plus" :disabled="form.lines.length >= 100" data-testid="receipt-add-line" @click="form.lines.push(blank())">{{ t('pharmacy.receipt.addLine') }}</VBtn>
        <VTextarea v-model="form.note" :label="t('pharmacy.note')" rows="2" auto-grow class="mt-3" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="open = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!valid" :loading="busy" data-testid="receipt-post" @click="post">{{ t('pharmacy.receipt.post') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
