<script setup lang="ts">
import type { EffectiveValue } from '~/composables/useConfig';
import { configValueText } from '~/utils/config-value';

/**
 * One parameter: current value, where it comes from, its consequence text, a loosening
 * warning when relevant, the scheduled change (cancelable) and the history button.
 */
const props = defineProps<{
  entry: EffectiveValue | undefined;
  title: string;
  consequence: string;
  /** Message shown when the pending edit loosens control (ticket hpg AC-5). */
  loosenWarning?: string;
  loosening?: boolean;
  dirty?: boolean;
  canManage: boolean;
}>();
const emit = defineEmits<{ history: []; cancelScheduled: [id: string] }>();
const { t } = useI18n();
const { fmt } = useLocalization();
const render = (v: unknown) => (Array.isArray(v) ? v.join(', ') : typeof v === 'object' && v !== null ? configValueText(v) : v === null ? t('config.unlimited') : String(v));
</script>

<template>
  <VCard class="mb-4" :border="true" variant="flat">
    <VCardItem>
      <VCardTitle class="d-flex align-center">
        {{ title }}
        <VSpacer />
        <VChip v-if="entry" size="x-small" variant="tonal" class="mr-2" :color="entry.source === 'default' ? undefined : 'primary'">{{ t(`config.source.${entry.source}`) }}</VChip>
        <VBtn icon="mdi-history" variant="text" size="small" :title="t('config.history')" @click="emit('history')" />
      </VCardTitle>
      <VCardSubtitle class="text-wrap">{{ consequence }}</VCardSubtitle>
    </VCardItem>
    <VCardText>
      <slot />
      <VAlert v-if="loosening && loosenWarning" type="warning" variant="tonal" density="compact" class="mt-3" :text="loosenWarning" />
      <VAlert v-if="entry?.scheduled" type="info" variant="tonal" density="compact" class="mt-3">
        <div class="d-flex align-center">
          <span>{{ t('config.scheduledNotice', { value: render(entry.scheduled.value), when: fmt.dateTime(entry.scheduled.effectiveFrom) }) }}</span>
          <VSpacer />
          <VBtn v-if="canManage" size="small" variant="text" @click="emit('cancelScheduled', entry.scheduled!.id)">{{ t('config.cancelScheduled') }}</VBtn>
        </div>
      </VAlert>
    </VCardText>
  </VCard>
</template>
