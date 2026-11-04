<script setup lang="ts">
/**
 * Platform staff sign-in: password → authenticator code. A new account goes through the
 * forced password change and MFA enrolment here before reaching any platform page.
 */
import QRCode from 'qrcode';
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'platform' });
const { t } = useI18n();
useHead({ title: t('platform.signInTitle') });
const route = useRoute();
const platform = usePlatformAuth();

type Step = 'credentials' | 'mfa' | 'change' | 'enroll' | 'done';
const step = ref<Step>('credentials');
const form = reactive({ email: '', password: '', code: '', newPassword: '', confirm: '' });
const mfaToken = ref('');
const enrollment = ref<{ secret: string; qr: string } | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const problems = ref<string[]>([]);

async function next() {
  await platform.refresh();
  const me = platform.me.value;
  if (!me) {
    step.value = 'credentials';
    return;
  }
  if (me.mustChangePassword) step.value = 'change';
  else if (me.mfaEnrollmentRequired) await startEnroll();
  else await navigateTo(typeof route.query.next === 'string' ? route.query.next : '/platform/signups');
}

onMounted(async () => {
  await platform.refresh();
  if (platform.me.value) await next();
});

async function run(fn: () => Promise<void>) {
  busy.value = true;
  error.value = null;
  problems.value = [];
  try {
    await fn();
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'PASSWORD_POLICY') problems.value = err.problems ?? [];
    else if (err.code === 'RATE_LIMITED') error.value = t('auth.errors.rateLimited');
    else if (err.code === 'MFA_TOKEN_INVALID' || err.code === 'MFA_CODE_INVALID') {
      error.value = step.value === 'enroll' ? t('auth.errors.mfaInvalid') : t('platform.login.codeRejected');
      if (step.value === 'mfa') step.value = 'credentials';
    } else if (err.code === 'CURRENT_PASSWORD_WRONG') error.value = t('auth.errors.currentPasswordWrong');
    else if (err.code === 'PASSWORD_UNCHANGED') error.value = t('auth.errors.passwordUnchanged');
    else if (step.value === 'credentials') error.value = t('platform.login.invalid');
    else error.value = t('errors.generic');
  } finally {
    busy.value = false;
  }
}

const signIn = () =>
  run(async () => {
    const r = await apiCall<{ mfaRequired: boolean; mfaToken?: string }>('/v1/platform/auth/login', { method: 'POST', body: { email: form.email.trim(), password: form.password } });
    if (r.mfaRequired && r.mfaToken) {
      mfaToken.value = r.mfaToken;
      form.code = '';
      step.value = 'mfa';
    } else await next();
  });

const verify = () =>
  run(async () => {
    await apiCall('/v1/platform/auth/mfa/verify', { method: 'POST', body: { mfaToken: mfaToken.value, code: form.code.trim() } });
    await next();
  });

const changePassword = () =>
  run(async () => {
    if (form.newPassword !== form.confirm) {
      error.value = t('auth.errors.passwordMismatch');
      return;
    }
    await apiCall('/v1/platform/auth/password/change', { method: 'POST', body: { currentPassword: form.password, newPassword: form.newPassword } });
    form.password = form.newPassword;
    await next();
  });

async function startEnroll() {
  step.value = 'enroll';
  const r = await apiCall<{ secret: string; otpauthUri: string }>('/v1/platform/auth/mfa/enroll', { method: 'POST' });
  enrollment.value = { secret: r.secret, qr: await QRCode.toDataURL(r.otpauthUri, { margin: 1, width: 200 }) };
}

const confirmEnroll = () =>
  run(async () => {
    await apiCall('/v1/platform/auth/mfa/enroll/confirm', { method: 'POST', body: { code: form.code.trim() } });
    await next();
  });
</script>

<template>
  <VCard max-width="460" class="mx-auto mt-8">
    <VCardTitle class="pt-5 px-6">{{ t(`platform.login.titles.${step}`) }}</VCardTitle>
    <VCardSubtitle class="px-6 text-wrap">{{ t(`platform.login.subtitles.${step}`) }}</VCardSubtitle>
    <VCardText class="px-6 pb-6">
      <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-4" :text="error" />
      <VAlert v-if="problems.length" type="warning" variant="tonal" density="compact" class="mb-4">
        <div v-for="p in problems" :key="p">{{ t(`auth.passwordProblems.${p}`) }}</div>
      </VAlert>

      <VForm v-if="step === 'credentials'" @submit.prevent="signIn">
        <VTextField v-model="form.email" type="email" :label="t('auth.email')" autocomplete="username" class="mb-3" />
        <VTextField v-model="form.password" type="password" :label="t('auth.password')" autocomplete="current-password" class="mb-4" />
        <VBtn type="submit" color="primary" block size="large" :loading="busy" :disabled="!form.email || !form.password">{{ t('auth.signIn') }}</VBtn>
      </VForm>

      <VForm v-else-if="step === 'mfa'" @submit.prevent="verify">
        <VTextField v-model="form.code" :label="t('auth.mfaCode')" inputmode="numeric" maxlength="6" autocomplete="one-time-code" autofocus class="mb-4" data-testid="platform-mfa-code" />
        <VBtn type="submit" color="primary" block size="large" :loading="busy" :disabled="form.code.length !== 6">{{ t('auth.verify') }}</VBtn>
      </VForm>

      <VForm v-else-if="step === 'change'" @submit.prevent="changePassword">
        <VTextField v-model="form.newPassword" type="password" :label="t('auth.newPassword')" :hint="t('platform.login.passwordHint')" persistent-hint autocomplete="new-password" class="mb-3" />
        <VTextField v-model="form.confirm" type="password" :label="t('auth.confirmPassword')" autocomplete="new-password" class="mb-4" />
        <VBtn type="submit" color="primary" block size="large" :loading="busy" :disabled="!form.newPassword">{{ t('auth.changePassword') }}</VBtn>
      </VForm>

      <VForm v-else-if="step === 'enroll'" @submit.prevent="confirmEnroll">
        <div v-if="enrollment" class="text-center mb-4">
          <img :src="enrollment.qr" :alt="t('mfa.qrAlt')" width="200" height="200" />
          <div class="text-caption text-medium-emphasis mt-2">{{ t('mfa.secretLabel') }}</div>
          <code class="text-body-2" data-testid="platform-mfa-secret">{{ enrollment.secret }}</code>
        </div>
        <VTextField v-model="form.code" :label="t('auth.mfaCode')" inputmode="numeric" maxlength="6" autocomplete="one-time-code" class="mb-4" />
        <VBtn type="submit" color="primary" block size="large" :loading="busy" :disabled="form.code.length !== 6">{{ t('mfa.activate') }}</VBtn>
      </VForm>
    </VCardText>
  </VCard>
</template>
