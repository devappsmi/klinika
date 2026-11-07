<script setup lang="ts">
/**
 * A tinted figure card for the Home dashboard: icon, optional change badge, the figure, its
 * label, and (full size) a footnote with a small trend line. With `to` the whole card is a link
 * to the worklist or report the figure comes from. `compact` drops the footer for plain counts.
 */
import { hasSignal } from '~/utils/home-metrics';

type Tone = 'blue' | 'cyan' | 'green' | 'violet' | 'amber' | 'red';
const props = withDefaults(
  defineProps<{
    tone?: Tone;
    icon: string;
    value: string;
    label: string;
    note?: string;
    to?: string | Record<string, unknown>;
    spark?: number[];
    delta?: { pct: number; days: number } | null;
    goodWhen?: 'up' | 'down';
    compact?: boolean;
  }>(),
  { tone: 'blue', goodWhen: 'up', compact: false },
);
const NuxtLink = resolveComponent('NuxtLink');
// No trend line when there is nothing to show (every day zero).
const showSpark = computed(() => !!props.spark && hasSignal(props.spark));
</script>

<template>
  <component :is="to ? NuxtLink : 'div'" v-bind="to ? { to } : {}" class="kpi" :class="[`kpi--${tone}`, { 'kpi--compact': compact, 'kpi--link': !!to }]">
    <div class="kpi__top">
      <span class="kpi__icon" aria-hidden="true"><VIcon :icon="icon" /></span>
    </div>
    <div class="kpi__value">{{ value }}</div>
    <div class="kpi__label">{{ label }}</div>
    <div v-if="!compact && (note || showSpark)" class="kpi__foot">
      <span class="kpi__note">{{ note }}</span>
      <span v-if="showSpark" class="kpi__spark"><HomeSparkline :values="spark!" kind="line" :width="72" :height="28" /></span>
    </div>
    <!-- Last in the DOM so a screen reader reads the figure first; placed top-right by CSS. -->
    <HomeDeltaBadge v-if="delta" class="kpi__delta" :pct="delta.pct" :days="delta.days" :good-when="goodWhen" />
  </component>
</template>

<style scoped>
.kpi {
  position: relative;
  --tone: var(--v-theme-tone-blue);
  --tone-surface: var(--v-theme-tone-blue-surface);
  display: flex;
  flex-direction: column;
  gap: 6px;
  height: 100%;
  padding: 16px 18px;
  border: 1px solid rgba(var(--tone), 0.16);
  border-radius: 16px;
  background: rgb(var(--tone-surface));
  color: rgb(var(--tone));
  text-decoration: none;
}
.kpi--cyan {
  --tone: var(--v-theme-tone-cyan);
  --tone-surface: var(--v-theme-tone-cyan-surface);
}
.kpi--green {
  --tone: var(--v-theme-tone-green);
  --tone-surface: var(--v-theme-tone-green-surface);
}
.kpi--violet {
  --tone: var(--v-theme-tone-violet);
  --tone-surface: var(--v-theme-tone-violet-surface);
}
.kpi--amber {
  --tone: var(--v-theme-tone-amber);
  --tone-surface: var(--v-theme-tone-amber-surface);
}
.kpi--red {
  --tone: var(--v-theme-tone-red);
  --tone-surface: var(--v-theme-tone-red-surface);
}
.kpi--link:hover {
  box-shadow: 0 2px 10px rgba(var(--tone), 0.2);
}
.kpi--link:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}
.kpi__top {
  display: flex;
  align-items: center;
  margin-bottom: 8px;
}
.kpi__delta {
  position: absolute;
  top: 16px;
  inset-inline-end: 18px;
}
.kpi__icon {
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: rgba(var(--tone), 0.12);
}
.kpi__value {
  font-size: 1.75rem;
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.kpi__label {
  color: rgba(var(--tone), 0.85);
  font-size: 0.95rem;
}
.kpi__foot {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid rgba(var(--tone), 0.16);
  color: rgba(var(--tone), 0.85);
  font-size: 0.85rem;
}
.kpi__spark {
  flex: none;
  width: 72px;
  height: 28px;
  color: rgb(var(--tone));
}
.kpi--compact {
  gap: 2px;
  padding: 12px 14px;
}
.kpi--compact .kpi__top {
  margin-bottom: 4px;
}
.kpi--compact .kpi__delta {
  top: 12px;
  inset-inline-end: 14px;
}
.kpi--compact .kpi__icon {
  width: 32px;
  height: 32px;
}
.kpi--compact .kpi__value {
  font-size: 1.45rem;
}
.kpi--compact .kpi__label {
  font-size: 0.875rem;
}
</style>
