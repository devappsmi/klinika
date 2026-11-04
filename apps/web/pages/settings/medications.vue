<script setup lang="ts">
/** Medication catalog (FR-RX-001): what prescribers pick from. Entries are deactivated, never deleted. */
const { t } = useI18n();
useHead({ title: t('nav.medications') });
const auth = useAuth();
const describe = useClinicalErrors();
const canManage = computed(() => auth.can('pharmacy.catalog'));

interface Medication { id: string; name: string; genericName: string | null; form: string | null; strength: string | null; dispenseUnit: string | null; defaultRoute: string | null; externalCode: string | null; externalSystem: string | null; itemType: 'drug' | 'consumable'; minStock: number | null; active: boolean }
const q = ref('');
const showInactive = ref(false);
const { data: rows, refresh, pending } = useApi<Medication[]>('/v1/medications', { query: computed(() => ({ q: q.value || undefined, all: String(showInactive.value), limit: 200 })) });

const dialog = ref(false);
const editing = ref<Medication | null>(null);
const FIELDS = ['name', 'genericName', 'form', 'strength', 'dispenseUnit', 'defaultRoute', 'externalCode', 'externalSystem'] as const;
const form = reactive<Record<(typeof FIELDS)[number], string>>(Object.fromEntries(FIELDS.map((f) => [f, ''])) as Record<(typeof FIELDS)[number], string>);
const itemType = ref<'drug' | 'consumable'>('drug');
const minStock = ref('');
const minStockValid = computed(() => !minStock.value.trim() || /^\d+([.,]\d{1,3})?$/.test(minStock.value.trim()));
const busy = ref(false);
const error = ref<string | null>(null);
function openEdit(m: Medication | null) {
  editing.value = m;
  for (const f of FIELDS) form[f] = (m?.[f] as string | null) ?? '';
  itemType.value = m?.itemType ?? 'drug';
  minStock.value = m?.minStock === null || m?.minStock === undefined ? '' : String(m.minStock);
  error.value = null;
  dialog.value = true;
}
async function save() {
  busy.value = true;
  error.value = null;
  const body = { ...Object.fromEntries(FIELDS.map((f) => [f, form[f].trim() || null])), itemType: itemType.value, minStock: minStock.value.trim() ? Number(minStock.value.trim().replace(',', '.')) : null };
  try {
    if (editing.value) await apiCall(`/v1/medications/${editing.value.id}`, { method: 'PATCH', body });
    else await apiCall('/v1/medications', { method: 'POST', body });
    dialog.value = false;
    await refresh();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
async function setActive(m: Medication, active: boolean) {
  try {
    await apiCall(`/v1/medications/${m.id}`, { method: 'PATCH', body: { active } });
    await refresh();
  } catch (e) {
    error.value = describe(e);
  }
}
const headers = computed(() => [
  { title: t('clinical.med.name'), key: 'name' },
  { title: t('clinical.med.strength'), key: 'strength' },
  { title: t('clinical.med.form'), key: 'form' },
  { title: t('clinical.med.defaultRoute'), key: 'defaultRoute' },
  { title: t('clinical.med.code'), key: 'externalCode' },
  { title: t('clinical.med.minStock'), key: 'minStock', align: 'end' as const },
  { title: '', key: 'actions', sortable: false, align: 'end' as const },
]);
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.medications') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage" color="primary" prepend-icon="mdi-plus" @click="openEdit(null)">{{ t('clinical.med.add') }}</VBtn>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('clinical.med.intro') }}</p>
  <VCard>
    <VCardText class="d-flex flex-wrap ga-3 align-center">
      <VTextField v-model="q" :label="t('clinical.med.search')" prepend-inner-icon="mdi-magnify" hide-details clearable style="max-width: 420px" />
      <VSwitch v-model="showInactive" :label="t('clinical.med.showInactive')" color="primary" hide-details density="compact" />
    </VCardText>
    <VDataTable :headers="headers" :items="rows ?? []" :loading="pending" item-value="id" density="comfortable">
      <template #item.name="{ item }">
        <span :class="{ 'text-disabled': !item.active }">{{ item.name }}</span>
        <div v-if="item.genericName" class="text-caption text-medium-emphasis">{{ item.genericName }}</div>
        <VChip v-if="!item.active" size="x-small" variant="tonal" class="ml-1">{{ t('clinical.med.inactive') }}</VChip>
        <VChip v-if="item.itemType === 'consumable'" size="x-small" variant="tonal" color="info" class="ml-1">{{ t('pharmacy.itemType.consumable') }}</VChip>
      </template>
      <template #item.actions="{ item }">
        <template v-if="canManage">
          <VBtn icon="mdi-pencil" size="small" variant="text" :title="t('actions.edit')" @click="openEdit(item)" />
          <VBtn v-if="item.active" size="small" variant="text" @click="setActive(item, false)">{{ t('clinical.med.deactivate') }}</VBtn>
          <VBtn v-else size="small" variant="text" @click="setActive(item, true)">{{ t('clinical.med.activate') }}</VBtn>
        </template>
      </template>
    </VDataTable>
  </VCard>

  <VDialog v-model="dialog" max-width="620">
    <VCard>
      <VCardTitle>{{ editing ? t('clinical.med.edit') : t('clinical.med.add') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VRow dense>
          <VCol v-for="f in FIELDS" :key="f" cols="12" :sm="f === 'name' || f === 'genericName' ? 12 : 6">
            <VTextField v-model="form[f]" :label="t(`clinical.med.${f}`) + (f === 'name' ? ' *' : '')" />
          </VCol>
          <VCol cols="12" sm="6">
            <VSelect v-model="itemType" :items="(['drug', 'consumable'] as const).map((v) => ({ value: v, title: t(`pharmacy.itemType.${v}`) }))" :label="t('clinical.med.itemType')" data-testid="med-item-type" />
          </VCol>
          <VCol cols="12" sm="6">
            <VTextField v-model="minStock" inputmode="decimal" :label="t('clinical.med.minStock')" :hint="t('clinical.med.minStockHint')" persistent-hint :error="!minStockValid" data-testid="med-min-stock" />
          </VCol>
        </VRow>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!form.name.trim() || !minStockValid" :loading="busy" @click="save">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
