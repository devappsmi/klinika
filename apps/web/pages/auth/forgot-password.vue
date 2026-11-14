<script setup lang="ts">
definePageMeta({ layout: 'auth' });
const { t } = useI18n();
useHead({ title: t('auth.forgotTitle') });

const showClinicId = useTenancy().showClinicId; // a single-clinic server has no Clinic ID to ask for
const form = reactive({ organizationSlug: '', email: '' });
const busy = ref(false);
const done = ref(false);
const error = ref<string | null>(null);

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall('/v1/auth/password/forgot', { method: 'POST', body: { ...(showClinicId.value ? { organizationSlug: form.organizationSlug.trim().toLowerCase() } : {}), email: form.email } });
    done.value = true;
  } catch {
    error.value = t('auth.errors.rateLimited');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard>
    <VCardTitle>{{ t('auth.forgotTitle') }}</VCardTitle>
    <VCardText>
      <VAlert v-if="done" type="success" variant="tonal" :text="t('auth.forgotDone')" />
      <template v-else>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VForm @submit.prevent="submit">
          <VTextField v-if="showClinicId" v-model="form.organizationSlug" :label="t('auth.clinicId')" class="mb-3" required />
          <VTextField v-model="form.email" type="email" :label="t('auth.email')" class="mb-4" required />
          <VBtn type="submit" color="primary" block :loading="busy">{{ t('auth.sendResetLink') }}</VBtn>
        </VForm>
      </template>
      <div class="text-center mt-4"><NuxtLink to="/auth/login" class="ucms-link text-body-2">{{ t('auth.backToSignIn') }}</NuxtLink></div>
    </VCardText>
  </VCard>
</template>
