<script setup lang="ts">
/**
 * Magnitude by category, largest first: one colour for every bar (the categories are names,
 * not a scale), the value at the bar's tip in text ink. A negative amount (a period with more
 * voided than billed in a category) hangs left of the zero line.
 */
const props = defineProps<{
  rows: { key: string; label: string; value: number }[];
  format: (v: number) => string;
  caption: string;
}>();

const scale = computed(() => {
  const max = Math.max(0, ...props.rows.map((r) => r.value));
  const min = Math.min(0, ...props.rows.map((r) => r.value));
  const span = max - min || 1;
  return { zero: (-min / span) * 100, pct: (v: number) => (Math.abs(v) / span) * 100 };
});
</script>

<template>
  <div class="viz viz-bars" role="list" :aria-label="caption">
    <div v-for="r in rows" :key="r.key" class="viz-bar-row" role="listitem" :title="`${r.label}: ${format(r.value)}`">
      <span class="viz-bar-label">{{ r.label }}</span>
      <span class="viz-bar-track">
        <span class="viz-bar-zero" :style="{ left: `${scale.zero}%` }" />
        <span
          class="viz-bar viz-bg-1"
          :class="{ 'viz-bar-neg': r.value < 0 }"
          :style="r.value >= 0 ? { left: `${scale.zero}%`, width: `${scale.pct(r.value)}%` } : { right: `${100 - scale.zero}%`, width: `${scale.pct(r.value)}%` }"
        />
      </span>
      <span class="viz-bar-value">{{ format(r.value) }}</span>
    </div>
  </div>
</template>
