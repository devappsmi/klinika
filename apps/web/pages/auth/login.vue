<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'auth' });
const { t } = useI18n();
useHead({ title: t('auth.signIn') });
const auth = useAuth();
const route = useRoute();
const tenancy = useTenancy();
// A single-clinic server has one clinic: no "new clinic" link (the set-up page is closed), and no Clinic ID to
// type unless it holds several clinics anyway.
const single = tenancy.single;
const showClinicId = tenancy.showClinicId;

const form = reactive({ organizationSlug: '', email: '', password: '' });
const mfa = reactive({ token: '', code: '', useRecovery: false, recoveryCode: '' });
const step = ref<'credentials' | 'mfa'>('credentials');
const busy = ref(false);
const error = ref<string | null>(null);
const retryAfter = ref<number | null>(null);

try {
  if (showClinicId.value) form.organizationSlug = (typeof route.query.clinic === 'string' ? route.query.clinic : null) ?? localStorage.getItem('ucms.lastClinic') ?? '';
} catch {
  /* storage unavailable */
}

async function finish() {
  try {
    if (showClinicId.value) localStorage.setItem('ucms.lastClinic', form.organizationSlug);
  } catch {
    /* ignore */
  }
  const next = auth.setupRedirect() ?? (typeof route.query.next === 'string' ? route.query.next : '/');
  await navigateTo(next);
}

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    const r = await auth.login(form.organizationSlug.trim().toLowerCase(), form.email, form.password);
    if (r.mfaRequired && r.mfaToken) {
      mfa.token = r.mfaToken;
      step.value = 'mfa';
    } else {
      await finish();
    }
  } catch (e) {
    const err = e as ApiError;
    error.value = err.code === 'RATE_LIMITED' ? t('auth.errors.rateLimited') : err.code === 'VALIDATION_FAILED' ? t('auth.errors.validation') : t('auth.errors.invalidCredentials');
  } finally {
    busy.value = false;
  }
}

async function submitMfa() {
  busy.value = true;
  error.value = null;
  try {
    await auth.verifyMfa(mfa.token, mfa.useRecovery ? { recoveryCode: mfa.recoveryCode.trim() } : { code: mfa.code.trim() });
    await finish();
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'MFA_TOKEN_INVALID') {
      step.value = 'credentials';
      error.value = t('auth.errors.mfaExpired');
    } else {
      error.value = t('auth.errors.mfaInvalid');
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard>
    <VCardText>
      <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />

      <VForm v-if="step === 'credentials'" @submit.prevent="submit">
        <VTextField v-if="showClinicId" v-model="form.organizationSlug" :label="t('auth.clinicId')" :hint="t('auth.clinicIdHint')" persistent-hint prepend-inner-icon="mdi-hospital-building" autocomplete="organization" class="mb-3" required />
        <VTextField v-model="form.email" type="email" :label="t('auth.email')" prepend-inner-icon="mdi-email-outline" autocomplete="username" class="mb-3" required />
        <VTextField v-model="form.password" type="password" :label="t('auth.password')" prepend-inner-icon="mdi-lock-outline" autocomplete="current-password" class="mb-4" required />
        <VBtn type="submit" color="primary" block size="large" :loading="busy">{{ t('auth.signIn') }}</VBtn>
        <div class="text-center mt-4">
          <NuxtLink to="/auth/forgot-password" class="ucms-link text-body-2">{{ t('auth.forgotLink') }}</NuxtLink>
        </div>
        <VDivider v-if="!single" class="my-4" />
        <div v-if="!single" class="text-center text-body-2">
          {{ t('signup.newClinic') }} <NuxtLink class="ucms-link" to="/signup" data-testid="signup-link">{{ t('signup.cta') }}</NuxtLink>
        </div>
      </VForm>

      <VForm v-else @submit.prevent="submitMfa">
        <p class="text-body-1 mb-4">{{ t('auth.mfaPrompt') }}</p>
        <VTextField v-if="!mfa.useRecovery" v-model="mfa.code" :label="t('auth.mfaCode')" inputmode="numeric" maxlength="6" autocomplete="one-time-code" autofocus class="mb-3" />
        <VTextField v-else v-model="mfa.recoveryCode" :label="t('auth.recoveryCode')" autocomplete="off" autofocus class="mb-3" />
        <VBtn type="submit" color="primary" block size="large" :loading="busy">{{ t('auth.verify') }}</VBtn>
        <div class="d-flex justify-space-between mt-4">
          <VBtn variant="text" size="small" @click="mfa.useRecovery = !mfa.useRecovery">{{ mfa.useRecovery ? t('auth.useAuthenticator') : t('auth.useRecoveryCode') }}</VBtn>
          <VBtn variant="text" size="small" @click="step = 'credentials'">{{ t('actions.back') }}</VBtn>
        </div>
      </VForm>
    </VCardText>
  </VCard>
</template>
