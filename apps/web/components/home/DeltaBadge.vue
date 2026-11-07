<script setup lang="ts">
/**
 * "+18.2 %" with an arrow, green for good news and red for bad (a fall in visits is bad; a fall in
 * something to avoid would pass `good-when="down"`). Never colour alone: the arrow and the sign
 * carry the direction, and a full sentence is there for screen readers and as a tooltip.
 */
const props = withDefaults(defineProps<{ pct: number; days: number; goodWhen?: 'up' | 'down' }>(), { goodWhen: 'up' });
const { t } = useI18n();
const { bundle } = useLocalization();

const rounded = computed(() => Math.round(Math.abs(props.pct) * 10) / 10);
const direction = computed<'up' | 'down' | 'flat'>(() => (rounded.value === 0 ? 'flat' : props.pct > 0 ? 'up' : 'down'));
const tone = computed(() => (direction.value === 'flat' ? 'flat' : direction.value === props.goodWhen ? 'good' : 'bad'));
const pctText = computed(() => new Intl.NumberFormat(bundle.value.locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(rounded.value / 100));
const label = computed(() => t(`dashboard.delta.${direction.value}`, { pct: pctText.value, days: props.days }));
</script>

<template>
  <span class="delta" :class="`delta--${tone}`" :title="label" data-testid="home-delta">
    <VIcon v-if="direction !== 'flat'" :icon="direction === 'up' ? 'mdi-arrow-top-right' : 'mdi-arrow-bottom-right'" size="14" aria-hidden="true" />
    <span aria-hidden="true">{{ direction === 'up' ? '+' : direction === 'down' ? '−' : '' }}{{ pctText }}</span>
    <span class="delta__sr">{{ label }}</span>
  </span>
</template>

<style scoped>
.delta {
  --c: var(--v-theme-secondary);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  background: rgba(var(--c), 0.12);
  color: rgb(var(--c));
}
.delta--good {
  --c: var(--v-theme-success);
}
.delta--bad {
  --c: var(--v-theme-error);
}
.delta__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
