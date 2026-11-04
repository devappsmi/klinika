<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import type { PaymentMethod, TaxRate } from '~/composables/useBilling';

/**
 * Billing settings (FR-BIL-005, 008, 012): tax rates (default none), payment methods, document
 * prefixes, whether prescriptions are charged. Effective-dated and audited like all configuration.
 */
const { t } = useI18n();
useHead({ title: t('nav.billingSettings') });
const auth = useAuth();
const canManage = computed(() => auth.can('config.manage'));
const cfg = useConfig(ref(null));

const draft = reactive({ taxes: [] as TaxRate[], methods: [] as PaymentMethod[], invoicePrefix: 'INV', receiptPrefix: 'RCP', prescriptionCharges: 'dispensed' as 'prescribed' | 'dispensed' | 'none' });
const current = computed(() => ({
  taxes: cfg.byKey.value['billing.tax_rates']?.value as TaxRate[] | undefined,
  methods: cfg.byKey.value['billing.payment_methods']?.value as PaymentMethod[] | undefined,
  invoicePrefix: cfg.byKey.value['billing.invoice_prefix']?.value as string | undefined,
  receiptPrefix: cfg.byKey.value['billing.receipt_prefix']?.value as string | undefined,
  prescriptionCharges: cfg.byKey.value['billing.prescription_charges']?.value as 'prescribed' | 'dispensed' | 'none' | undefined,
}));
watch(current, (c) => {
  if (!c.methods) return;
  draft.taxes = JSON.parse(JSON.stringify(c.taxes ?? []));
  draft.methods = JSON.parse(JSON.stringify(c.methods));
  draft.invoicePrefix = c.invoicePrefix ?? 'INV';
  draft.receiptPrefix = c.receiptPrefix ?? 'RCP';
  draft.prescriptionCharges = c.prescriptionCharges ?? 'dispensed';
}, { immediate: true });

function pending() {
  const c = current.value;
  const out: { key: string; value: unknown }[] = [];
  const taxes = draft.taxes.map((x) => ({ ...x, ratePercent: Number(x.ratePercent) }));
  if (JSON.stringify(taxes) !== JSON.stringify(c.taxes ?? [])) out.push({ key: 'billing.tax_rates', value: taxes });
  if (JSON.stringify(draft.methods) !== JSON.stringify(c.methods ?? [])) out.push({ key: 'billing.payment_methods', value: draft.methods });
  if (draft.invoicePrefix !== c.invoicePrefix) out.push({ key: 'billing.invoice_prefix', value: draft.invoicePrefix });
  if (draft.receiptPrefix !== c.receiptPrefix) out.push({ key: 'billing.receipt_prefix', value: draft.receiptPrefix });
  if (draft.prescriptionCharges !== c.prescriptionCharges) out.push({ key: 'billing.prescription_charges', value: draft.prescriptionCharges });
  return out;
}
const pendingCount = computed(() => pending().length);
const busy = ref(false);
const error = ref<string | null>(null);
const saved = ref<number | null>(null);
async function save() {
  busy.value = true;
  error.value = null;
  saved.value = null;
  try {
    const items = pending();
    for (const it of items) await cfg.set(it.key, it.value);
    saved.value = items.length;
  } catch (e) {
    error.value = cfg.describeError(e as ApiError, t);
  } finally {
    busy.value = false;
  }
}
const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'x$1').slice(0, 30) || 'item';
function addTax() {
  draft.taxes.push({ key: `tax_${draft.taxes.length + 1}`, label: '', ratePercent: 0, inclusive: false, active: true });
}
function addMethod() {
  draft.methods.push({ key: `method_${draft.methods.length + 1}`, label: '', requiresReference: false, countedInDrawer: false, active: true });
}
const isNew = (key: string, list: { key: string }[] | undefined) => !(list ?? []).some((x) => x.key === key);
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.billingSettings') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage" color="primary" :disabled="!pendingCount" :loading="busy" data-testid="billing-settings-save" @click="save">{{ t('config.applyNow') }}<template v-if="pendingCount"> ({{ pendingCount }})</template></VBtn>
  </div>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
  <VAlert v-if="saved !== null" type="success" variant="tonal" class="mb-4" closable :text="t('config.saved', { n: saved }, saved)" @click:close="saved = null" />

  <VRow>
    <VCol cols="12" lg="6">
      <VCard class="mb-4">
        <VCardTitle class="text-subtitle-1">{{ t('billing.tax.title') }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 text-medium-emphasis mb-3">{{ t('billing.tax.why') }}</p>
          <div v-for="(x, i) in draft.taxes" :key="i" class="d-flex flex-wrap ga-2 align-center mb-2">
            <VTextField v-model="x.label" :label="t('billing.tax.label')" density="compact" hide-details style="min-width: 160px" :disabled="!canManage" @update:model-value="(v) => { if (isNew(x.key, current.taxes)) x.key = slug(v); }" />
            <VTextField v-model.number="x.ratePercent" type="number" :label="t('billing.tax.rate')" suffix="%" density="compact" hide-details style="max-width: 110px" :disabled="!canManage" />
            <VCheckbox v-model="x.inclusive" :label="t('billing.tax.inclusive')" density="compact" hide-details :disabled="!canManage" />
            <VSwitch v-model="x.active" :label="t('billing.tax.active')" color="primary" density="compact" hide-details :disabled="!canManage" />
            <span class="text-caption text-medium-emphasis">{{ x.key }}</span>
          </div>
          <p v-if="!draft.taxes.length" class="text-body-2">{{ t('billing.tax.none') }}</p>
          <VBtn v-if="canManage" size="small" variant="text" prepend-icon="mdi-plus" @click="addTax">{{ t('billing.tax.add') }}</VBtn>
        </VCardText>
      </VCard>

      <VCard>
        <VCardTitle class="text-subtitle-1">{{ t('billing.numbering.title') }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 text-medium-emphasis mb-3">{{ t('billing.numbering.why') }}</p>
          <VRow dense>
            <VCol cols="6"><VTextField v-model="draft.invoicePrefix" :label="t('billing.numbering.invoice')" :hint="`${draft.invoicePrefix}-${new Date().getFullYear()}-000001`" persistent-hint :disabled="!canManage" /></VCol>
            <VCol cols="6"><VTextField v-model="draft.receiptPrefix" :label="t('billing.numbering.receipt')" :hint="`${draft.receiptPrefix}-${new Date().getFullYear()}-000001`" persistent-hint :disabled="!canManage" /></VCol>
          </VRow>
          <VRadioGroup v-model="draft.prescriptionCharges" :label="t('billing.rx.title')" class="mt-4" :disabled="!canManage">
            <VRadio value="dispensed" :label="t('billing.rx.dispensed')" data-testid="rx-charges-dispensed" />
            <VRadio value="prescribed" :label="t('billing.rx.prescribed')" />
            <VRadio value="none" :label="t('billing.rx.none')" />
          </VRadioGroup>
        </VCardText>
      </VCard>
    </VCol>

    <VCol cols="12" lg="6">
      <VCard>
        <VCardTitle class="text-subtitle-1">{{ t('billing.methods.title') }}</VCardTitle>
        <VCardText>
          <p class="text-body-2 text-medium-emphasis mb-3">{{ t('billing.methods.why') }}</p>
          <div v-for="(m, i) in draft.methods" :key="i" class="mb-3 pa-2 rounded border">
            <div class="d-flex flex-wrap ga-2 align-center">
              <VTextField v-model="m.label" :label="t('billing.methods.label')" density="compact" hide-details style="min-width: 180px" :disabled="!canManage" @update:model-value="(v) => { if (isNew(m.key, current.methods)) m.key = slug(v); }" />
              <VSwitch v-model="m.active" :label="t('billing.tax.active')" color="primary" density="compact" hide-details :disabled="!canManage" />
              <span class="text-caption text-medium-emphasis">{{ m.key }}</span>
            </div>
            <div class="d-flex flex-wrap ga-4">
              <VCheckbox v-model="m.requiresReference" :label="t('billing.methods.requiresReference')" density="compact" hide-details :disabled="!canManage" />
              <VCheckbox v-model="m.countedInDrawer" :label="t('billing.methods.countedInDrawer')" density="compact" hide-details :disabled="!canManage" />
            </div>
          </div>
          <VBtn v-if="canManage" size="small" variant="text" prepend-icon="mdi-plus" @click="addMethod">{{ t('billing.methods.add') }}</VBtn>
        </VCardText>
      </VCard>
    </VCol>
  </VRow>
</template>
