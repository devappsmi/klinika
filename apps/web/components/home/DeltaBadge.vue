<script setup lang="ts">
import { deltaParts } from '~/utils/home-metrics';

/**
 * "+18.2 %" with an arrow, green for good news and red for bad (a fall in visits is bad; a fall in
 * something to avoid would pass `good-when="down"`). Never colour alone: the arrow and the sign
 * carry the direction, and a full sentence names the periods compared, for screen readers and as a
 * tooltip. The sign and the percent format come from Intl, so they follow the locale.
 */
const props = withDefaults(defineProps<{ pct: number; days: number; goodWhen?: 'up' | 'down'; solid?: boolean }>(), { goodWhen: 'up', solid: false });
const { t } = useI18n();
const { bundle } = useLocalization();

const parts = computed(() => deltaParts(props.pct, props.goodWhen));
const percent = (v: number, signed: boolean) =>
  new Intl.NumberFormat(bundle.value.locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, ...(signed ? { signDisplay: 'exceptZero' as const } : {}) }).format(v / 100);
const text = computed(() => percent(parts.value.rounded, true));
const label = computed(() => t(`dashboard.delta.${parts.value.direction}`, { pct: percent(Math.abs(parts.value.rounded), false), days: props.days }));
</script>

<template>
  <span class="delta" :class="[`delta--${parts.tone}`, { 'delta--solid': solid }]" :title="label" data-testid="home-delta">
    <VIcon v-if="parts.direction !== 'flat'" :icon="parts.direction === 'up' ? 'mdi-arrow-top-right' : 'mdi-arrow-bottom-right'" size="14" aria-hidden="true" />
    <span aria-hidden="true">{{ text }}</span>
    <span class="delta__sr">{{ label }}</span>
  </span>
</template>

<style scoped>
.delta {
  --c: var(--v-theme-secondary);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 700;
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
.delta--solid {
  /* On the navy tile: the highlight with its navy ink; the arrow and the sign carry the direction. */
  background: rgb(var(--v-theme-highlight));
  color: rgb(var(--v-theme-on-highlight));
  font-weight: 800;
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
