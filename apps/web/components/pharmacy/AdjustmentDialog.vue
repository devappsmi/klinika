<script setup lang="ts">
import { STALE_CODES, newRequestId, toMilli, type AdjustmentView, type Batch } from '~/composables/usePharmacy';

/**
 * FR-PHM-009: an adjustment (a change per batch, with a reason) or a stock count (what is
 * physically there per batch). The quantity the screen showed is sent along; if stock moved
 * since, the API refuses and the person counts again.
 */
const props = defineProps<{ kind: 'adjustment' | 'opname'; itemName: string; unit: string | null; batches: Batch[] }>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ posted: [adjustment: AdjustmentView]; stale: [] }>();
const { t } = useI18n();
const { fmt } = useLocalization();
const describe = usePharmacyErrors();

const reason = ref('');
const values = reactive<Record<string, string>>({});
const requestId = ref(newRequestId());
const busy = ref(false);
const error = ref<string | null>(null);
watch(open, (v) => {
  if (!v) return;
  reason.value = props.kind === 'opname' ? t('pharmacy.adjust.countDefaultReason') : '';
  for (const k of Object.keys(values)) delete values[k];
  for (const b of props.batches) values[b.id] = props.kind === 'opname' ? String(b.onHand) : '';
  requestId.value = newRequestId();
  error.value = null;
}, { immediate: true });

/** Adjustment: a signed change; count: zero or more. At most 3 decimals. */
const parsed = (b: Batch): { ok: boolean; value: string | null } => {
  const s = (values[b.id] ?? '').trim().replace(',', '.');
  if (!s) return { ok: true, value: null };
  const re = props.kind === 'opname' ? /^\d+(\.\d{1,3})?$/ : /^[+-]?\d+(\.\d{1,3})?$/;
  if (!re.test(s)) return { ok: false, value: null };
  if (props.kind === 'adjustment' && (Number(s) === 0 || toMilli(b.onHand) + toMilli(s) < 0)) return { ok: false, value: null };
  return { ok: true, value: s.replace(/^\+/, '') };
};
const lines = computed(() => props.batches.map((b) => ({ b, p: parsed(b) })).filter((x) => x.p.value !== null));
const valid = computed(() => reason.value.trim().length >= 3 && lines.value.length > 0 && props.batches.every((b) => parsed(b).ok));
const after = (b: Batch) => {
  const p = parsed(b);
  if (!p.ok || p.value === null) return null;
  return props.kind === 'opname' ? Number(p.value) : (toMilli(b.onHand) + toMilli(p.value)) / 1000;
};

async function post() {
  busy.value = true;
  error.value = null;
  try {
    const body = props.kind === 'opname'
      ? { requestId: requestId.value, kind: 'opname', reason: reason.value.trim(), lines: lines.value.map(({ b, p }) => ({ batchId: b.id, systemQuantity: b.onHand, countedQuantity: p.value })) }
      : { requestId: requestId.value, kind: 'adjustment', reason: reason.value.trim(), lines: lines.value.map(({ b, p }) => ({ batchId: b.id, systemQuantity: b.onHand, quantity: p.value })) };
    const r = await apiCall<AdjustmentView>('/v1/pharmacy/adjustments', { method: 'POST', body });
    open.value = false;
    emit('posted', r);
  } catch (e) {
    error.value = describe(e);
    // Stock moved since it was shown: the card reloads, the dialog keeps what was typed and
    // the next post compares with the new quantities.
    const code = (e as { code?: string }).code;
    if (code && STALE_CODES.includes(code)) {
      requestId.value = newRequestId();
      emit('stale');
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VDialog v-model="open" max-width="760" scrollable>
    <VCard>
      <VCardTitle>{{ kind === 'opname' ? t('pharmacy.adjust.countTitle', { item: itemName }) : t('pharmacy.adjust.title', { item: itemName }) }}</VCardTitle>
      <VCardText>
        <p class="text-body-2 text-medium-emphasis mb-4">{{ kind === 'opname' ? t('pharmacy.adjust.countIntro') : t('pharmacy.adjust.intro') }}</p>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" data-testid="adjust-error" />
        <VTable density="compact">
          <thead>
            <tr>
              <th>{{ t('pharmacy.batch.no') }}</th>
              <th>{{ t('pharmacy.batch.expiry') }}</th>
              <th class="text-end">{{ t('pharmacy.batch.system') }}</th>
              <th style="width: 180px">{{ kind === 'opname' ? t('pharmacy.adjust.counted') : t('pharmacy.adjust.change') }}</th>
              <th class="text-end">{{ t('pharmacy.adjust.after') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="b in batches" :key="b.id">
              <td>{{ b.batchNo }} <VChip v-if="b.expired" size="x-small" color="error" variant="tonal" class="ml-1">{{ t('pharmacy.batch.expired') }}</VChip></td>
              <td>{{ fmt.date(`${b.expiryDate}T12:00:00Z`) }}</td>
              <td class="text-end">{{ fmt.number(b.onHand) }}</td>
              <td>
                <VTextField v-model="values[b.id]" density="compact" hide-details inputmode="decimal" :placeholder="kind === 'opname' ? '' : t('pharmacy.adjust.changePlaceholder')" :error="!parsed(b).ok" :suffix="unit ?? ''" :data-testid="`adjust-${b.batchNo}`" />
              </td>
              <td class="text-end">{{ after(b) === null ? '' : fmt.number(after(b)!) }}</td>
            </tr>
          </tbody>
        </VTable>
        <VTextField v-model="reason" class="mt-4" :label="t('pharmacy.adjust.reason') + ' *'" :hint="t('pharmacy.adjust.reasonHint')" persistent-hint data-testid="adjust-reason" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="open = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!valid" :loading="busy" data-testid="adjust-post" @click="post">{{ t('pharmacy.adjust.post') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
