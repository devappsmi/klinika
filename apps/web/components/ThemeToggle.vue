<script setup lang="ts">
/** Light / dark switch for the top bars. The label always names the mode it will switch to, so the button is not also a pressed-state toggle. */
const { t } = useI18n();
const mode = useColorMode();
const label = computed(() => (mode.isDark.value ? t('theme.toLight') : t('theme.toDark')));
</script>

<template>
  <VBtn icon variant="text" :aria-label="label" :title="label" data-testid="theme-toggle" @click="mode.toggle()">
    <VIcon :icon="mode.isDark.value ? 'mdi-white-balance-sunny' : 'mdi-weather-night'" />
  </VBtn>
</template>
