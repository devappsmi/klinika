<script setup lang="ts">
interface IdentifierType { key: string; label: string; pattern: string | null; required: boolean; unique: boolean; active: boolean }
const model = defineModel<IdentifierType[]>({ default: () => [] });
defineProps<{ disabled: boolean }>();
const { t } = useI18n();
</script>

<template>
  <VTable density="compact">
    <thead>
      <tr>
        <th>{{ t('config.ids.key') }}</th>
        <th>{{ t('config.ids.label') }}</th>
        <th>{{ t('config.ids.pattern') }}</th>
        <th>{{ t('config.ids.required') }}</th>
        <th>{{ t('config.ids.unique') }}</th>
        <th>{{ t('config.ids.active') }}</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="(row, i) in model" :key="i">
        <td style="width: 160px"><VTextField v-model="row.key" density="compact" hide-details variant="plain" :disabled="disabled" /></td>
        <td><VTextField v-model="row.label" density="compact" hide-details variant="plain" :disabled="disabled" /></td>
        <td style="width: 220px"><VTextField :model-value="row.pattern ?? ''" density="compact" hide-details variant="plain" :placeholder="t('config.ids.patternPlaceholder')" :disabled="disabled" @update:model-value="(v) => (row.pattern = v || null)" /></td>
        <td><VCheckbox v-model="row.required" density="compact" hide-details :disabled="disabled" /></td>
        <td><VCheckbox v-model="row.unique" density="compact" hide-details :disabled="disabled" /></td>
        <td><VSwitch v-model="row.active" density="compact" hide-details color="primary" :disabled="disabled" /></td>
      </tr>
    </tbody>
  </VTable>
</template>
