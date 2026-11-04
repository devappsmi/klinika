<script setup lang="ts">
const { t } = useI18n();
useHead({ title: t('nav.localization') });
</script>

<template>
  <SettingsLocalizationForm />
</template>
