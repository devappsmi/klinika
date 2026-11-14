<script setup lang="ts">
/** The UCMS mark: a sunflower plus on a navy disc (the UCMS mark of the Bento look). Decorative; the name sits beside it. */
withDefaults(defineProps<{ size?: number }>(), { size: 40 });
</script>

<template>
  <span class="brand-mark" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true">
    <VIcon icon="mdi-plus" :size="Math.round(size * 0.62)" />
  </span>
</template>

<style scoped>
.brand-mark {
  display: inline-grid;
  place-items: center;
  flex: none;
  border-radius: 50%;
  /* Navy and sunflower in both colour modes: the ring keeps the disc visible on the dark page. */
  background: rgb(var(--v-theme-on-highlight));
  color: rgb(var(--v-theme-highlight));
  box-shadow: inset 0 0 0 1px rgba(var(--v-theme-highlight), 0.3);
}
</style>
