<script setup lang="ts">
import { labelIndices, niceScale } from '~/utils/chart-scale';

/**
 * One to two series over the same days and the same unit (one axis — never two). 2px lines,
 * an end dot ringed in the surface colour, a legend for two series, end values when they do
 * not collide, and a crosshair that snaps to the nearest day and lists every series there.
 */
const props = withDefaults(defineProps<{
  labels: { key: string; label: string; tooltip: string }[];
  series: { name: string; values: number[] }[];
  format: (v: number) => string;
  axisFormat: (v: number) => string;
  caption: string;
  height?: number;
}>(), { height: 220 });

const box = ref<HTMLElement | null>(null);
const width = ref(600);
let ro: ResizeObserver | null = null;
onMounted(() => {
  ro = new ResizeObserver(([e]) => { if (e) width.value = Math.max(260, Math.round(e.contentRect.width)); });
  if (box.value) ro.observe(box.value);
});
onBeforeUnmount(() => ro?.disconnect());

const M = { top: 14, bottom: 24, left: 52 };
const layout = computed(() => {
  const n = props.labels.length;
  const ends = props.series.map((s) => s.values.at(-1) ?? 0);
  const s = niceScale(props.series.flatMap((x) => x.values));
  const right = 12 + Math.min(96, Math.max(...ends.map((v) => props.format(v).length * 6.6), 0));
  const plotW = width.value - M.left - right;
  const plotH = props.height - M.top - M.bottom;
  const x = (i: number) => M.left + (n <= 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const y = (v: number) => M.top + ((s.max - v) / (s.max - s.min)) * plotH;
  const lines = props.series.map((ser, si) => {
    const pts = ser.values.map((v, i) => ({ x: x(i), y: y(v) }));
    return {
      si,
      name: ser.name,
      pts,
      d: pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(''),
      end: { x: x(n - 1), y: y(ser.values.at(-1) ?? 0), v: ser.values.at(-1) ?? 0 },
    };
  });
  // End values only where they stand apart; otherwise the legend and tooltip carry them.
  const endLabels = lines.length < 2 || Math.abs(lines[0]!.end.y - lines[1]!.end.y) >= 16;
  const shown = labelIndices(n, Math.floor(plotW / 44));
  return { n, x, plotW, plotH, right, ticks: s.ticks.map((v) => ({ v, y: y(v) })), y0: y(0), lines, endLabels, xLabels: props.labels.map((l, i) => ({ ...l, i, x: x(i) })).filter((l) => shown.has(l.i)) };
});

const active = ref<number | null>(null);
function onMove(e: PointerEvent) {
  const svg = e.currentTarget as SVGSVGElement;
  const px = e.clientX - svg.getBoundingClientRect().left;
  const { n, plotW } = layout.value;
  if (!n) return;
  active.value = Math.max(0, Math.min(n - 1, Math.round(((px - M.left) / (plotW || 1)) * (n - 1))));
}
function onKey(e: KeyboardEvent) {
  const n = props.labels.length;
  if (!n) return;
  if (e.key === 'ArrowRight') active.value = Math.min(n - 1, (active.value ?? -1) + 1);
  else if (e.key === 'ArrowLeft') active.value = Math.max(0, (active.value ?? n) - 1);
  else if (e.key === 'Escape') active.value = null;
  else return;
  e.preventDefault();
}
</script>

<template>
  <div class="viz">
    <div v-if="series.length > 1" class="viz-legend">
      <span v-for="(s, si) in series" :key="s.name"><i :class="`viz-key-line viz-stroke-${si + 1}`" />{{ s.name }}</span>
    </div>
    <div ref="box" class="viz-chart" :style="{ height: `${height}px` }">
      <svg :width="width" :height="height" role="img" :aria-label="caption" tabindex="0" @pointermove="onMove" @pointerleave="active = null" @keydown="onKey" @blur="active = null">
        <template v-for="tk in layout.ticks" :key="tk.v">
          <line :x1="M.left" :x2="width - layout.right" :y1="tk.y" :y2="tk.y" class="viz-grid" />
          <text :x="M.left - 6" :y="tk.y" class="viz-tick" text-anchor="end" dominant-baseline="middle">{{ axisFormat(tk.v) }}</text>
        </template>
        <line :x1="M.left" :x2="width - layout.right" :y1="layout.y0" :y2="layout.y0" class="viz-axis" />
        <text v-for="l in layout.xLabels" :key="`x${l.key}`" :x="l.x" :y="height - 6" class="viz-tick" text-anchor="middle">{{ l.label }}</text>
        <line v-if="active !== null" :x1="layout.x(active)" :x2="layout.x(active)" :y1="M.top" :y2="M.top + layout.plotH" class="viz-crosshair" />
        <path v-for="l in layout.lines" :key="l.name" :d="l.d" :class="`viz-line viz-stroke-${l.si + 1}`" />
        <template v-for="l in layout.lines" :key="`e${l.name}`">
          <circle :cx="l.end.x" :cy="l.end.y" r="4" :class="`viz-dot viz-fill-${l.si + 1}`" />
          <text v-if="layout.endLabels" :x="l.end.x + 8" :y="l.end.y" class="viz-label" dominant-baseline="middle">{{ format(l.end.v) }}</text>
        </template>
        <template v-if="active !== null">
          <circle v-for="l in layout.lines" :key="`a${l.name}`" :cx="layout.x(active)" :cy="l.pts[active]?.y ?? 0" r="4" :class="`viz-dot viz-fill-${l.si + 1}`" />
        </template>
      </svg>
      <div v-if="active !== null && labels[active]" class="viz-tooltip" :style="{ left: `${Math.min(Math.max(layout.x(active), 80), width - 80)}px`, top: '4px' }" role="status">
        <span class="viz-tooltip-head">{{ labels[active]!.tooltip }}</span>
        <span v-for="(s, si) in series" :key="`t${s.name}`" class="viz-tooltip-row"><i :class="`viz-key-line viz-stroke-${si + 1}`" /><strong>{{ format(s.values[active] ?? 0) }}</strong> {{ s.name }}</span>
      </div>
    </div>
  </div>
</template>
