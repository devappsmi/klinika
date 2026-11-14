<script setup lang="ts">
/**
 * A figure card for the Home dashboard ("Bento" look): a tinted icon on the left, the figure and its
 * label, an optional change badge, and (full size) a footnote with a small trend line. A card in
 * amber or red is tinted all over: those two tones mean "needs attention". With `to` the whole card
 * is a link to the worklist or report the figure comes from. `compact` drops the footer for plain counts.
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
    <span class="kpi__icon" aria-hidden="true"><VIcon :icon="icon" /></span>
    <div class="kpi__main">
      <div class="kpi__value">{{ value }}</div>
      <div class="kpi__label">{{ label }}</div>
      <!-- After the figure and its label in the DOM, so a screen reader reads the figure first. -->
      <HomeDeltaBadge v-if="delta" class="kpi__delta" :pct="delta.pct" :days="delta.days" :good-when="goodWhen" />
      <div v-if="!compact && (note || showSpark)" class="kpi__foot">
        <span class="kpi__note">{{ note }}</span>
        <span v-if="showSpark" class="kpi__spark"><HomeSparkline :values="spark!" kind="line" :width="72" :height="28" /></span>
      </div>
    </div>
  </component>
</template>

<style scoped>
.kpi {
  position: relative;
  --tone: var(--v-theme-tone-blue);
  --tone-surface: var(--v-theme-tone-blue-surface);
  display: flex;
  flex-wrap: wrap; /* the text drops under the icon when a long figure (money) needs the width */
  align-items: flex-start;
  gap: 12px 14px;
  height: 100%;
  padding: 18px 20px;
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 28px;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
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
/* Amber and red mean "needs attention": the whole card is tinted, not just the icon. */
.kpi--amber {
  --tone: var(--v-theme-tone-amber);
  --tone-surface: var(--v-theme-tone-amber-surface);
  border-color: rgba(var(--tone), 0.3);
  background: rgb(var(--tone-surface));
  color: rgb(var(--tone));
}
.kpi--red {
  --tone: var(--v-theme-tone-red);
  --tone-surface: var(--v-theme-tone-red-surface);
  border-color: rgba(var(--tone), 0.3);
  background: rgb(var(--tone-surface));
  color: rgb(var(--tone));
}
.kpi--amber .kpi__label,
.kpi--red .kpi__label,
.kpi--amber .kpi__foot,
.kpi--red .kpi__foot {
  color: rgba(var(--tone), 0.85);
}
.kpi--link:hover {
  box-shadow: var(--ucms-pop-shadow);
}
.kpi--link:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}
.kpi__delta {
  margin-top: 8px;
}
.kpi__icon {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: 18px;
  background: rgb(var(--tone-surface));
  color: rgb(var(--tone));
  font-size: 1.5rem;
}
.kpi--amber .kpi__icon,
.kpi--red .kpi__icon {
  background: rgba(var(--tone), 0.12);
}
.kpi__main {
  flex: 1 1 170px;
  min-width: 0;
}
.kpi__value {
  font-size: 1.85rem;
  font-weight: 800;
  line-height: 1.15;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.kpi__label {
  margin-top: 2px;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  font-size: 0.95rem;
  font-weight: 600;
}
.kpi__foot {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  font-size: 0.85rem;
}
.kpi__spark {
  flex: none;
  width: 72px;
  height: 28px;
  color: rgb(var(--tone));
}
.kpi--compact {
  gap: 12px;
  padding: 14px 16px;
  border-radius: 22px;
  background: rgb(var(--v-theme-surface-light));
}
.kpi--compact.kpi--amber,
.kpi--compact.kpi--red {
  background: rgb(var(--tone-surface));
}
.kpi--compact .kpi__icon {
  width: 42px;
  height: 42px;
  border-radius: 14px;
  font-size: 1.25rem;
}
.kpi--compact .kpi__main {
  /* A long figure (money) drops under the icon instead of breaking inside its digits. */
  flex-basis: 130px;
}
.kpi--compact .kpi__value {
  font-size: 1.5rem;
}
.kpi--compact .kpi__label {
  font-size: 0.875rem;
}
</style>
