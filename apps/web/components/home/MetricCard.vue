<script setup lang="ts">
/** A white figure card with a trend drawn under it (bars or a soft area): "today" at a glance. */
import { hasSignal } from '~/utils/home-metrics';

type Tone = 'blue' | 'cyan' | 'green' | 'violet';
const props = withDefaults(
  defineProps<{
    tone?: Tone;
    value: string;
    label: string;
    spark: number[];
    kind?: 'area' | 'bars';
    delta?: { pct: number; days: number } | null;
    to?: string | Record<string, unknown>;
  }>(),
  { tone: 'green', kind: 'area' },
);
</script>

<template>
  <VCard :to="to" class="metric h-100" :class="`metric--${tone}`">
    <VCardText class="d-flex flex-column h-100">
      <div class="metric__value">{{ value }}</div>
      <div class="d-flex align-center flex-wrap justify-space-between gc-2 gr-1 mt-1">
        <span class="metric__label">{{ label }}</span>
        <HomeDeltaBadge v-if="delta" :pct="delta.pct" :days="delta.days" />
      </div>
      <div class="metric__spark"><HomeSparkline v-if="hasSignal(props.spark)" :values="spark" :kind="kind" :height="56" /></div>
    </VCardText>
  </VCard>
</template>

<style scoped>
.metric {
  --tone: var(--v-theme-tone-green);
}
.metric--blue {
  --tone: var(--v-theme-tone-blue);
}
.metric--cyan {
  --tone: var(--v-theme-tone-cyan);
}
.metric--violet {
  --tone: var(--v-theme-tone-violet);
}
.metric__value {
  color: rgb(var(--tone));
  font-size: 1.6rem;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.metric__label {
  font-size: 0.9rem;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}
.metric__spark {
  height: 56px;
  margin-top: auto;
  padding-top: 12px;
  color: rgb(var(--tone));
}
</style>
