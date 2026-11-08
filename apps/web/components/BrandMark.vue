<script setup lang="ts">
/** The UCMS mark: a plus on a rounded brand-colour square (the UCMS mark of the Sky look). Decorative; the name sits beside it. */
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
  border-radius: 33%;
  background: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary));
}
</style>
