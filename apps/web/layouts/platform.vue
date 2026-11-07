<script setup lang="ts">
const { t } = useI18n();
const platform = usePlatformAuth();
</script>

<template>
  <VAppBar flat height="60" color="surface" class="ucms-topbar">
    <BrandMark class="ml-4 mr-3" />
    <VAppBarTitle>{{ t('platform.title') }}</VAppBarTitle>
    <ThemeToggle />
    <template v-if="platform.ready.value">
      <VBtn variant="text" to="/platform/signups" prepend-icon="mdi-account-clock-outline">{{ t('platform.nav.signups') }}</VBtn>
      <VBtn v-if="platform.me.value?.role === 'admin'" variant="text" to="/platform/staff" prepend-icon="mdi-shield-account-outline">{{ t('platform.nav.staff') }}</VBtn>
      <VMenu>
        <template #activator="{ props }">
          <VBtn v-bind="props" variant="text" prepend-icon="mdi-account-circle" class="mr-2" data-testid="platform-user">{{ platform.me.value?.displayName }}</VBtn>
        </template>
        <VList density="compact">
          <VListItem :title="platform.me.value?.email" :subtitle="t(`platform.roles.${platform.me.value?.role}`)" />
          <VDivider />
          <VListItem prepend-icon="mdi-logout" :title="t('auth.signOut')" @click="platform.logout()" />
        </VList>
      </VMenu>
    </template>
  </VAppBar>
  <VMain>
    <VContainer fluid class="pa-6">
      <slot />
    </VContainer>
  </VMain>
</template>
