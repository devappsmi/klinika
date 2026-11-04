<script setup lang="ts">
const { t } = useI18n();
useHead({ title: t('nav.regulatory') });
</script>

<template>
  <SettingsRegulatoryForm />
</template>
