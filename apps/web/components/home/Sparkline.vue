<script setup lang="ts">
import { areaPath, barRects, isFlat, linePath, sparkPoints } from '~/utils/home-metrics';

/**
 * A tiny trend shape in the colour of its parent (currentColor). Decorative: the figures it
 * accompanies are always in text next to it, and the full series is in the big chart.
 */
const props = withDefaults(defineProps<{ values: number[]; kind?: 'line' | 'area' | 'bars'; width?: number; height?: number }>(), { kind: 'area', width: 100, height: 32 });

const pts = computed(() => sparkPoints(props.values, props.width, props.height));
const line = computed(() => linePath(pts.value));
const area = computed(() => areaPath(pts.value, props.height));
const bars = computed(() => barRects(props.values, props.width, props.height));
// A flat series gets its line only: the soft fill under it would be a slab.
const fill = computed(() => props.kind === 'area' && !isFlat(props.values));
</script>

<template>
  <svg class="spark" :viewBox="`0 0 ${width} ${height}`" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <template v-if="kind === 'bars'">
      <rect v-for="(b, i) in bars" :key="i" :x="b.x" :y="b.y" :width="b.w" :height="b.h" />
    </template>
    <template v-else>
      <path v-if="fill" :d="area" class="spark__fill" />
      <path :d="line" class="spark__line" />
    </template>
  </svg>
</template>

<style scoped>
.spark {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.spark rect {
  fill: currentColor;
}
.spark__fill {
  fill: currentColor;
  opacity: 0.14;
}
.spark__line {
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-linecap: round;
  vector-effect: non-scaling-stroke;
}
</style>
