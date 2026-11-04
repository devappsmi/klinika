<script setup lang="ts">
const { t } = useI18n();
/** Pages with longer forms (sign-up, terms) set `definePageMeta({ wide: true })`. */
const wide = computed(() => Boolean(useRoute().meta.wide));
</script>

<template>
  <VMain class="auth-bg">
    <VContainer class="fill-height" fluid>
      <VRow align="center" justify="center">
        <VCol cols="12" :sm="wide ? 11 : 8" :md="wide ? 8 : 5" :lg="wide ? 6 : 4">
          <div class="text-center mb-6">
            <VIcon icon="mdi-plus-box" color="primary" size="40" />
            <div class="text-h5 font-weight-medium mt-2">{{ t('app.name') }}</div>
            <div class="text-body-2 text-medium-emphasis">{{ t('app.tagline') }}</div>
          </div>
          <slot />
        </VCol>
      </VRow>
    </VContainer>
  </VMain>
</template>

<style scoped>
.auth-bg {
  background: rgb(var(--v-theme-background));
  min-height: 100vh;
}
</style>
