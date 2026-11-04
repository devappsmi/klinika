<script setup lang="ts">
/**
 * "Apply now" vs "schedule for a date" (ticket hpg AC-3). Emits a Date or null (= now).
 */
const { t } = useI18n();
const model = defineModel<Date | null>({ default: null });
const mode = ref<'now' | 'scheduled'>(model.value ? 'scheduled' : 'now');
const local = ref(model.value ? toLocalInput(model.value) : toLocalInput(new Date(Date.now() + 24 * 3_600_000)));

function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
watch([mode, local], () => {
  model.value = mode.value === 'now' ? null : new Date(local.value);
});
</script>

<template>
  <div>
    <VRadioGroup v-model="mode" inline hide-details density="compact" class="mb-1">
      <VRadio value="now" :label="t('config.applyNow')" />
      <VRadio value="scheduled" :label="t('config.schedule')" />
    </VRadioGroup>
    <VTextField v-if="mode === 'scheduled'" v-model="local" type="datetime-local" density="compact" :label="t('config.effectiveFrom')" :hint="t('config.effectiveFromHint')" persistent-hint />
  </div>
</template>
