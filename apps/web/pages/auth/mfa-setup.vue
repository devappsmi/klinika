<script setup lang="ts">
import QRCode from 'qrcode';
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'auth' });
const { t } = useI18n();
useHead({ title: t('mfa.setupTitle') });
const auth = useAuth();

const secret = ref('');
const qr = ref('');
const code = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const recoveryCodes = ref<string[]>([]);
const required = computed(() => auth.me.value?.mfaEnrollmentRequired ?? false);

async function start() {
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<{ secret: string; otpauthUri: string }>('/v1/auth/mfa/enroll', { method: 'POST' });
    secret.value = r.secret;
    qr.value = await QRCode.toDataURL(r.otpauthUri, { margin: 1, width: 220 });
  } catch {
    error.value = t('errors.generic');
  } finally {
    busy.value = false;
  }
}

async function confirm() {
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<{ recoveryCodes: string[] }>('/v1/auth/mfa/enroll/confirm', { method: 'POST', body: { code: code.value.trim() } });
    recoveryCodes.value = r.recoveryCodes;
    await auth.refresh();
  } catch (e) {
    error.value = (e as ApiError).code === 'MFA_CODE_INVALID' ? t('auth.errors.mfaInvalid') : t('errors.generic');
  } finally {
    busy.value = false;
  }
}

function copyCodes() {
  void navigator.clipboard?.writeText(recoveryCodes.value.join('\n'));
}

onMounted(start);
</script>

<template>
  <VCard>
    <VCardTitle>{{ t('mfa.setupTitle') }}</VCardTitle>
    <VCardText>
      <VAlert v-if="required && !recoveryCodes.length" type="info" variant="tonal" class="mb-4" :text="t('mfa.requiredNotice')" />
      <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />

      <template v-if="recoveryCodes.length">
        <VAlert type="success" variant="tonal" class="mb-4" :text="t('mfa.enabled')" />
        <p class="text-body-2 mb-2">{{ t('mfa.recoveryIntro') }}</p>
        <VSheet border rounded class="pa-3 mb-3 font-monospace" style="font-family: ui-monospace, monospace">
          <div v-for="c in recoveryCodes" :key="c">{{ c }}</div>
        </VSheet>
        <div class="d-flex ga-2">
          <VBtn variant="outlined" prepend-icon="mdi-content-copy" @click="copyCodes">{{ t('actions.copy') }}</VBtn>
          <VSpacer />
          <VBtn color="primary" @click="navigateTo('/')">{{ t('actions.continue') }}</VBtn>
        </div>
      </template>

      <template v-else>
        <p class="text-body-2 mb-3">{{ t('mfa.step1') }}</p>
        <div class="text-center mb-3">
          <img v-if="qr" :src="qr" :alt="t('mfa.qrAlt')" width="220" height="220" />
          <VSkeletonLoader v-else type="image" width="220" height="220" class="mx-auto" />
        </div>
        <div class="text-caption text-medium-emphasis mb-1">{{ t('mfa.secretLabel') }}</div>
        <VSheet border rounded class="pa-2 mb-4 text-center" style="font-family: ui-monospace, monospace; letter-spacing: 0.08em" data-testid="mfa-secret">{{ secret }}</VSheet>
        <p class="text-body-2 mb-3">{{ t('mfa.step2') }}</p>
        <VForm @submit.prevent="confirm">
          <VTextField v-model="code" :label="t('auth.mfaCode')" inputmode="numeric" maxlength="6" autocomplete="one-time-code" class="mb-3" />
          <VBtn type="submit" color="primary" block :loading="busy" :disabled="!secret">{{ t('mfa.activate') }}</VBtn>
        </VForm>
      </template>
    </VCardText>
  </VCard>
</template>
