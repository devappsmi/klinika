<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'auth' });
const { t } = useI18n();
useHead({ title: t('auth.changePassword') });
const auth = useAuth();

const form = reactive({ currentPassword: '', newPassword: '', confirm: '' });
const busy = ref(false);
const error = ref<string | null>(null);
const problems = ref<string[]>([]);
const forced = computed(() => auth.me.value?.mustChangePassword ?? false);

async function submit() {
  error.value = null;
  problems.value = [];
  if (form.newPassword !== form.confirm) {
    error.value = t('auth.errors.passwordMismatch');
    return;
  }
  busy.value = true;
  try {
    await apiCall('/v1/auth/password/change', { method: 'POST', body: { currentPassword: form.currentPassword, newPassword: form.newPassword } });
    await auth.refresh();
    await navigateTo(auth.setupRedirect() ?? '/');
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'PASSWORD_POLICY') problems.value = err.problems ?? [];
    else if (err.code === 'INVALID_CREDENTIALS') error.value = t('auth.errors.currentPasswordWrong');
    else if (err.code === 'PASSWORD_UNCHANGED') error.value = t('auth.errors.passwordUnchanged');
    else error.value = t('errors.generic');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard>
    <VCardTitle>{{ t('auth.changePassword') }}</VCardTitle>
    <VCardText>
      <VAlert v-if="forced" type="info" variant="tonal" class="mb-4" :text="t('auth.forcedChangeNotice')" />
      <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
      <VAlert v-if="problems.length" type="warning" variant="tonal" class="mb-4">
        <div v-for="p in problems" :key="p">{{ t(`auth.passwordProblems.${p}`) }}</div>
      </VAlert>
      <VForm @submit.prevent="submit">
        <VTextField v-model="form.currentPassword" type="password" :label="t('auth.currentPassword')" autocomplete="current-password" class="mb-3" required />
        <VTextField v-model="form.newPassword" type="password" :label="t('auth.newPassword')" :hint="t('auth.passwordHint')" persistent-hint autocomplete="new-password" class="mb-3" required />
        <VTextField v-model="form.confirm" type="password" :label="t('auth.confirmPassword')" autocomplete="new-password" class="mb-4" required />
        <VBtn type="submit" color="primary" block :loading="busy">{{ t('actions.save') }}</VBtn>
      </VForm>
      <div v-if="!forced" class="text-center mt-4"><NuxtLink to="/account" class="ucms-link text-body-2">{{ t('actions.back') }}</NuxtLink></div>
    </VCardText>
  </VCard>
</template>
