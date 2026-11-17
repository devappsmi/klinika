<script setup lang="ts">
/**
 * A LOINC code field (FR-ORD-002): type a code, or words of the name, and the LOINC Universal Lab Orders Value Set
 * bundled with UCMS offers its codes. Any code can still be typed — the clinic knows its tests — and one that is not in
 * the bundled list is said so, not refused. Radiology codes are not in that list: nothing is checked for them.
 */
const model = defineModel<string>({ required: true });
const props = defineProps<{ label: string; category?: 'laboratory' | 'radiology'; density?: 'compact' | 'comfortable' | 'default' }>();
const emit = defineEmits<{ pick: [hit: { code: string; display: string }] }>();
const { t } = useI18n();

interface Hit { code: string; display: string }
const items = ref<Hit[]>([]);
const search = ref('');
const known = ref<Hit | null>(null); // the bundled entry for the code that is in the field, when there is one
const checked = ref(false);

const SHAPE = /^[0-9]{1,7}-[0-9]$/;
const lookup = computed(() => props.category !== 'radiology');
let seqHits = 0; // suggestions
let seqCheck = 0; // the check of the code in the field (separate counters: neither drops the other's answer)
let timer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(timer));

async function fetchHits(q: string): Promise<Hit[]> {
  const r = await apiCall<{ rows: Hit[] }>('/v1/loinc/lab-orders', { query: { q } });
  return r.rows;
}

// Suggestions follow what is typed, a moment after typing stops; an answer for older text is dropped.
// (A single-value combobox makes the typed text its value at once, so the text is not compared with the value.)
let picked = '';
watch(search, (text) => {
  clearTimeout(timer);
  const q = (text ?? '').trim();
  if (!lookup.value || q.length < 2 || q === picked) {
    if (q.length < 2) items.value = [];
    return;
  }
  const mine = ++seqHits;
  timer = setTimeout(async () => {
    try {
      const rows = await fetchHits(q);
      if (mine === seqHits) items.value = rows;
    } catch {
      if (mine === seqHits) items.value = [];
    }
  }, 300);
});

// What the field holds, checked against the bundled list: its official name, or a note that it is not there.
async function check(code: string) {
  const mine = ++seqCheck;
  known.value = null;
  checked.value = false;
  if (!lookup.value || !SHAPE.test(code.trim())) return;
  try {
    const hit = (await fetchHits(code.trim())).find((r) => r.code === code.trim()) ?? null;
    if (mine !== seqCheck) return;
    known.value = hit;
    checked.value = true;
  } catch {
    /* no answer: no hint */
  }
}
watch([model, () => props.category], ([v]) => { void check(v ?? ''); }, { immediate: true });

function onPick(value: unknown) {
  const code = typeof value === 'string' ? value : ((value as Hit | null)?.code ?? '');
  model.value = code;
  const hit = items.value.find((h) => h.code === code);
  if (hit) {
    picked = code; // choosing a suggestion fills the text: that is no new search
    emit('pick', hit);
  }
}
const hint = computed(() => {
  const v = (model.value ?? '').trim();
  if (!v) return t('orders.catalog.loincHint');
  if (props.category === 'radiology') return t('orders.catalog.loincRadiology');
  if (!SHAPE.test(v) || !checked.value) return undefined;
  return known.value ? t('orders.catalog.loincOfficial', { name: known.value.display }) : t('orders.catalog.loincUnknown');
});
const rule = (v: string) => !v || SHAPE.test(v.trim()) || t('orders.catalog.loincInvalid');
</script>

<template>
  <VCombobox
    :model-value="model"
    v-model:search="search"
    :items="items"
    item-title="code"
    item-value="code"
    :label="label"
    :density="density ?? 'default'"
    :hint="hint"
    persistent-hint
    hide-details="auto"
    :rules="[rule]"
    no-filter
    hide-no-data
    clearable
    autocomplete="off"
    @update:model-value="onPick"
  >
    <template #item="{ props: p, item }">
      <VListItem v-bind="p" :title="(item as unknown as Hit).code" :subtitle="(item as unknown as Hit).display" />
    </template>
  </VCombobox>
</template>
