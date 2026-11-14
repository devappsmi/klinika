<script setup lang="ts">
/**
 * Second half of sign-up (hph): the link from the e-mail plus the password chosen at
 * sign-up. Outcomes: provisioned (signed in) · already done · held for review · bad link.
 */
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'auth' });
const { t } = useI18n();
useHead({ title: t('signup.verifyTitle') });
const route = useRoute();
const auth = useAuth();
const tenancy = useTenancy();
const single = tenancy.single; // one clinic on this server: no Clinic ID to show or keep
const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''));

type State = 'form' | 'provisioned' | 'already' | 'held' | 'badLink';
const state = ref<State>(token.value ? 'form' : 'badLink');
const badReason = ref<'invalid' | 'expired' | 'locked'>('invalid');
const password = ref('');
const slug = ref('');
const busy = ref(false);
const error = ref<string | null>(null);

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<{ status: 'provisioned' | 'held'; organizationSlug?: string; signedIn?: boolean; alreadyDone?: boolean }>('/v1/signup/verify', { method: 'POST', body: { token: token.value, password: password.value } });
    if (r.status === 'held') state.value = 'held';
    else {
      slug.value = r.organizationSlug ?? '';
      try {
        localStorage.setItem('ucms.lastClinic', slug.value);
      } catch {
        /* ignore */
      }
      await tenancy.refresh(); // the clinic exists now: the set-up page closes
      if (r.signedIn) {
        await auth.refresh();
        state.value = 'provisioned';
      } else state.value = 'already';
    }
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'SIGNUP_PASSWORD_MISMATCH') error.value = t('signup.errors.passwordMismatch');
    else if (err.code === 'RATE_LIMITED') error.value = t('auth.errors.rateLimited');
    else if (err.code === 'SIGNUP_CLOSED') error.value = t('signup.errors.closed');
    else if (err.code === 'SETUP_COMPLETE') {
      // Someone else confirmed first: this is a sign-in server now.
      await tenancy.refresh();
      await navigateTo('/auth/login');
    } else {
      badReason.value = err.code === 'SIGNUP_TOKEN_EXPIRED' ? 'expired' : err.code === 'SIGNUP_TOKEN_LOCKED' ? 'locked' : 'invalid';
      state.value = 'badLink';
    }
  } finally {
    busy.value = false;
  }
}

async function proceed() {
  await navigateTo(auth.setupRedirect() ?? '/setup');
}

const resendEmail = ref('');
const resendDone = ref(false);
async function resend() {
  try {
    await apiCall('/v1/signup/resend', { method: 'POST', body: { email: resendEmail.value.trim() } });
  } finally {
    resendDone.value = true;
  }
}
</script>

<template>
  <VCard>
    <VCardText class="pa-6">
      <template v-if="state === 'form'">
        <div class="text-h6 mb-2">{{ t('signup.verifyTitle') }}</div>
        <p class="text-body-2 text-medium-emphasis mb-4">{{ t('signup.verifyBody') }}</p>
        <VAlert v-if="error" type="error" variant="tonal" density="compact" class="mb-4" :text="error" />
        <VForm @submit.prevent="submit">
          <VTextField v-model="password" type="password" :label="t('auth.password')" autocomplete="current-password" autofocus class="mb-4" />
          <VBtn type="submit" color="primary" block size="large" :loading="busy" :disabled="!password">{{ t('signup.verifySubmit') }}</VBtn>
        </VForm>
      </template>

      <div v-else-if="state === 'provisioned'" class="text-center" data-testid="signup-provisioned">
        <VIcon icon="mdi-check-circle" color="success" size="48" class="mb-3" />
        <div class="text-h6 mb-2">{{ t('signup.readyTitle') }}</div>
        <template v-if="!single">
          <p class="text-body-2 mb-2">{{ t('signup.readyBody') }}</p>
          <VChip size="large" variant="tonal" color="primary" class="mb-2" data-testid="clinic-id">{{ slug }}</VChip>
          <p class="text-caption text-medium-emphasis mb-4">{{ t('signup.readyHint') }}</p>
        </template>
        <p v-else class="text-body-2 mb-4">{{ t('signup.readyBodySingle') }}</p>
        <VBtn color="primary" size="large" block @click="proceed">{{ t('actions.continue') }}</VBtn>
      </div>

      <div v-else-if="state === 'already'" class="text-center">
        <VIcon icon="mdi-check-circle-outline" color="success" size="48" class="mb-3" />
        <div class="text-h6 mb-2">{{ t('signup.alreadyTitle') }}</div>
        <p class="text-body-2 mb-4">{{ t(single ? 'signup.alreadyBodySingle' : 'signup.alreadyBody', { slug }) }}</p>
        <VBtn color="primary" block :to="single ? '/auth/login' : { path: '/auth/login', query: { clinic: slug } }">{{ t('auth.signIn') }}</VBtn>
      </div>

      <div v-else-if="state === 'held'" class="text-center" data-testid="signup-held">
        <VIcon icon="mdi-account-clock-outline" color="info" size="48" class="mb-3" />
        <div class="text-h6 mb-2">{{ t('signup.heldTitle') }}</div>
        <p class="text-body-2">{{ t('signup.heldBody') }}</p>
      </div>

      <template v-else>
        <div class="text-h6 mb-2">{{ t(`signup.bad.${badReason}Title`) }}</div>
        <p class="text-body-2 text-medium-emphasis mb-4">{{ t(`signup.bad.${badReason}Body`) }}</p>
        <VAlert v-if="resendDone" type="success" variant="tonal" density="compact" :text="t('signup.resentGeneric')" />
        <VForm v-else @submit.prevent="resend">
          <VTextField v-model="resendEmail" type="email" :label="t('auth.email')" class="mb-3" />
          <VBtn type="submit" variant="tonal" block :disabled="!resendEmail">{{ t('signup.resend') }}</VBtn>
        </VForm>
        <div class="text-center mt-4 text-body-2"><NuxtLink class="ucms-link" to="/signup">{{ t('signup.startOver') }}</NuxtLink></div>
      </template>
    </VCardText>
  </VCard>
</template>
