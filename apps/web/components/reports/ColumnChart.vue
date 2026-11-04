<script setup lang="ts">
import { labelIndices, niceScale } from '~/utils/chart-scale';

/**
 * One series of values over ordered positions (days): thin columns from a zero baseline
 * (negatives hang below it), a hover/focus tooltip per column, the highest column labelled.
 * The same values are always in the report's table — the chart never gates a number.
 */
const props = withDefaults(defineProps<{
  points: { key: string; label: string; tooltip: string; value: number }[];
  format: (v: number) => string;
  axisFormat: (v: number) => string;
  caption: string;
  height?: number;
  /** Whole-number values (counts): whole-number ticks. */
  integer?: boolean;
}>(), { height: 200, integer: false });

const box = ref<HTMLElement | null>(null);
const width = ref(600);
let ro: ResizeObserver | null = null;
onMounted(() => {
  ro = new ResizeObserver(([e]) => { if (e) width.value = Math.max(240, Math.round(e.contentRect.width)); });
  if (box.value) ro.observe(box.value);
});
onBeforeUnmount(() => ro?.disconnect());

const M = { top: 18, right: 8, bottom: 24, left: 48 };
const layout = computed(() => {
  const n = props.points.length || 1;
  const plotW = width.value - M.left - M.right;
  const plotH = props.height - M.top - M.bottom;
  const s = niceScale(props.points.map((p) => p.value), { integer: props.integer });
  const y = (v: number) => M.top + ((s.max - v) / (s.max - s.min)) * plotH;
  const band = plotW / n;
  const w = Math.max(2, Math.min(24, band * 0.64));
  const shown = labelIndices(props.points.length, Math.floor(plotW / 44));
  const y0 = y(0);
  const bars = props.points.map((p, i) => {
    const x = M.left + band * i + (band - w) / 2;
    const top = y(Math.max(p.value, 0));
    const bottom = y(Math.min(p.value, 0));
    const h = bottom - top;
    const r = Math.min(4, w / 2, h);
    // Rounded at the data end, square at the baseline.
    const d = h < 0.5 ? '' : p.value >= 0
      ? `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${bottom}Z`
      : `M${x},${top}V${bottom - r}Q${x},${bottom} ${x + r},${bottom}H${x + w - r}Q${x + w},${bottom} ${x + w},${bottom - r}V${top}Z`;
    return { ...p, i, x, w, cx: x + w / 2, top, bottom, d, band: { x: M.left + band * i, w: band }, showLabel: shown.has(i) };
  });
  const maxI = props.points.reduce((best, p, i) => (p.value > (props.points[best]?.value ?? -Infinity) ? i : best), 0);
  return { plotW, plotH, ticks: s.ticks.map((v) => ({ v, y: y(v) })), y0, bars, maxI: (props.points[maxI]?.value ?? 0) > 0 ? maxI : -1 };
});

const active = ref<number | null>(null);
function onKey(e: KeyboardEvent) {
  const n = props.points.length;
  if (!n) return;
  if (e.key === 'ArrowRight') active.value = Math.min(n - 1, (active.value ?? -1) + 1);
  else if (e.key === 'ArrowLeft') active.value = Math.max(0, (active.value ?? n) - 1);
  else if (e.key === 'Escape') active.value = null;
  else return;
  e.preventDefault();
}
const tip = computed(() => (active.value === null ? null : layout.value.bars[active.value] ?? null));
</script>

<template>
  <div ref="box" class="viz viz-chart" :style="{ height: `${height}px` }">
    <svg :width="width" :height="height" role="img" :aria-label="caption" tabindex="0" @keydown="onKey" @blur="active = null" @pointerleave="active = null">
      <g>
        <template v-for="tk in layout.ticks" :key="tk.v">
          <line :x1="M.left" :x2="width - M.right" :y1="tk.y" :y2="tk.y" class="viz-grid" />
          <text :x="M.left - 6" :y="tk.y" class="viz-tick" text-anchor="end" dominant-baseline="middle">{{ axisFormat(tk.v) }}</text>
        </template>
        <line :x1="M.left" :x2="width - M.right" :y1="layout.y0" :y2="layout.y0" class="viz-axis" />
      </g>
      <g>
        <path v-for="b in layout.bars" :key="b.key" :d="b.d" class="viz-mark-1" :class="{ 'viz-active': active === b.i }" />
      </g>
      <text v-if="layout.maxI >= 0" :x="layout.bars[layout.maxI]!.cx" :y="layout.bars[layout.maxI]!.top - 5" class="viz-label" text-anchor="middle">{{ format(layout.bars[layout.maxI]!.value) }}</text>
      <g>
        <text v-for="b in layout.bars.filter((x) => x.showLabel)" :key="`x${b.key}`" :x="b.cx" :y="height - 6" class="viz-tick" text-anchor="middle">{{ b.label }}</text>
      </g>
      <rect v-for="b in layout.bars" :key="`h${b.key}`" :x="b.band.x" :y="M.top" :width="b.band.w" :height="layout.plotH" fill="transparent" @pointerenter="active = b.i" />
    </svg>
    <div v-if="tip" class="viz-tooltip" :style="{ left: `${Math.min(Math.max(tip.cx, 70), width - 70)}px`, top: `${Math.max(tip.top - 8, 4)}px` }" role="status">
      <strong>{{ format(tip.value) }}</strong>
      <span>{{ tip.tooltip }}</span>
    </div>
  </div>
</template>
