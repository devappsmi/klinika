<script setup lang="ts">
import { newIdempotencyKey, type BillingOptions, type Party } from '~/composables/useBilling';

/**
 * Record a payment (FR-BIL-006/007/012). The amount defaults to the balance; a payment on a
 * draft is a deposit. The request key is fixed for the life of the dialog, so a double click
 * or a lost response followed by a retry records ONE payment (UAT-012). The party is the
 * patient, or the guarantor paying its claim (FR-BIL-014) — each pays at most its own balance.
 */
const props = withDefaults(defineProps<{ invoiceId: string; currency: string; decimals: number; balanceMinor: number; draft: boolean; options: BillingOptions | null; party?: Party; payerName?: string }>(), { party: 'patient', payerName: '' });
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ paid: [payment: { id: string; receiptNumber: string }] }>();
const { t } = useI18n();
const { format } = useMoney();
const describe = useBillingErrors();
const amount = ref<number | null>(null);
const method = ref<string>('cash');
const reference = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
let key = newIdempotencyKey();
const methods = computed(() => props.options?.methods ?? []);
const current = computed(() => methods.value.find((m) => m.key === method.value));

watch(open, (v) => {
  if (!v) return;
  key = newIdempotencyKey();
  amount.value = props.draft ? null : props.balanceMinor;
  // A payer usually pays by transfer: a transfer method if the clinic has one, else the first
  // method that is not counted in the drawer.
  const payerMethod = methods.value.find((m) => m.key.includes('transfer'))?.key ?? methods.value.find((m) => !m.countedInDrawer)?.key;
  method.value = (props.party === 'payer' ? payerMethod : undefined) ?? methods.value[0]?.key ?? 'cash';
  reference.value = '';
  error.value = null;
});
// A different amount or method is a different payment: new key.
watch([amount, method], () => { key = newIdempotencyKey(); });

const over = computed(() => !props.draft && amount.value !== null && amount.value > props.balanceMinor);
const valid = computed(() => amount.value !== null && amount.value > 0 && !over.value && (!current.value?.requiresReference || reference.value.trim().length > 0));

async function submit() {
  if (!valid.value) return;
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<{ id: string; receiptNumber: string }>(`/v1/invoices/${props.invoiceId}/payments`, { method: 'POST', body: { amountMinor: amount.value, method: method.value, reference: reference.value.trim() || null, idempotencyKey: key, party: props.party } });
    open.value = false;
    emit('paid', r);
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VDialog v-model="open" max-width="480" persistent>
    <VCard :data-testid="party === 'payer' ? 'payer-payment-dialog' : 'payment-dialog'">
      <VCardTitle class="text-wrap">{{ party === 'payer' ? t('billing.payment.payerTitle', { payer: payerName }) : draft ? t('billing.payment.depositTitle') : t('billing.payment.title') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <p v-if="draft" class="text-body-2 mb-3">{{ t('billing.payment.depositBody') }}</p>
        <p v-else class="text-body-1 mb-3">{{ party === 'payer' ? t('billing.payment.payerBalance', { amount: format(balanceMinor, currency, decimals) }) : t('billing.payment.balance', { amount: format(balanceMinor, currency, decimals) }) }}</p>
        <BillingMoneyField v-model="amount" :currency="currency" :decimals="decimals" :label="t('billing.payment.amount')" autofocus testid="payment-amount" />
        <p v-if="over" class="text-caption text-error">{{ t('billing.payment.over') }}</p>
        <VBtnToggle v-model="method" mandatory color="primary" variant="outlined" divided class="flex-wrap mb-3" data-testid="payment-method">
          <VBtn v-for="m in methods" :key="m.key" :value="m.key" size="small">{{ m.label }}</VBtn>
        </VBtnToggle>
        <VTextField v-model="reference" :label="current?.requiresReference ? t('billing.payment.referenceRequired') : t('billing.payment.reference')" :hint="t('billing.payment.referenceHint')" persistent-hint data-testid="payment-reference" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" :disabled="busy" @click="open = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!valid" :loading="busy" data-testid="payment-submit" @click="submit">{{ t('billing.payment.record') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
