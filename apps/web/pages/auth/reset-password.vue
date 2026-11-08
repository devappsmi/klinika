<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'auth' });
const { t } = useI18n();
useHead({ title: t('auth.resetTitle') });
const route = useRoute();

const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''));
const form = reactive({ newPassword: '', confirm: '' });
const busy = ref(false);
const done = ref(false);
const error = ref<string | null>(null);
const problems = ref<string[]>([]);

async function submit() {
  error.value = null;
  problems.value = [];
  if (form.newPassword !== form.confirm) {
    error.value = t('auth.errors.passwordMismatch');
    return;
  }
  busy.value = true;
  try {
    await apiCall('/v1/auth/password/reset', { method: 'POST', body: { token: token.value, newPassword: form.newPassword } });
    done.value = true;
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'PASSWORD_POLICY') problems.value = err.problems ?? [];
    else if (err.code === 'RESET_TOKEN_INVALID') error.value = t('auth.errors.resetTokenInvalid');
    else error.value = t('errors.generic');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard>
    <VCardTitle>{{ t('auth.resetTitle') }}</VCardTitle>
    <VCardText>
      <VAlert v-if="!token" type="error" variant="tonal" :text="t('auth.errors.resetTokenInvalid')" />
      <VAlert v-else-if="done" type="success" variant="tonal" :text="t('auth.resetDone')" />
      <template v-else>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VAlert v-if="problems.length" type="warning" variant="tonal" class="mb-4">
          <div v-for="p in problems" :key="p">{{ t(`auth.passwordProblems.${p}`) }}</div>
        </VAlert>
        <VForm @submit.prevent="submit">
          <VTextField v-model="form.newPassword" type="password" :label="t('auth.newPassword')" :hint="t('auth.passwordHint')" persistent-hint autocomplete="new-password" class="mb-3" required />
          <VTextField v-model="form.confirm" type="password" :label="t('auth.confirmPassword')" autocomplete="new-password" class="mb-4" required />
          <VBtn type="submit" color="primary" block :loading="busy">{{ t('auth.resetSubmit') }}</VBtn>
        </VForm>
      </template>
      <div class="text-center mt-4"><NuxtLink to="/auth/login" class="ucms-link text-body-2">{{ t('auth.backToSignIn') }}</NuxtLink></div>
    </VCardText>
  </VCard>
</template>
