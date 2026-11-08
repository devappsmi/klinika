<script setup lang="ts">
definePageMeta({ layout: 'auth' });
const { t } = useI18n();
useHead({ title: t('signup.sentTitle') });
const route = useRoute();
const email = computed(() => (typeof route.query.email === 'string' ? route.query.email : ''));
const wait = ref(Number(route.query.wait ?? 60) || 60);
const remaining = ref(wait.value);
let timer: ReturnType<typeof setInterval> | undefined;
function startCountdown(seconds: number) {
  remaining.value = seconds;
  clearInterval(timer);
  timer = setInterval(() => {
    remaining.value = Math.max(0, remaining.value - 1);
    if (remaining.value === 0) clearInterval(timer);
  }, 1000);
}
onMounted(() => startCountdown(wait.value));
onBeforeUnmount(() => clearInterval(timer));

const busy = ref(false);
const message = ref<{ type: 'success' | 'error'; text: string } | null>(null);
async function resend() {
  busy.value = true;
  message.value = null;
  try {
    const r = await apiCall<{ resendAfterSeconds: number }>('/v1/signup/resend', { method: 'POST', body: { email: email.value } });
    message.value = { type: 'success', text: t('signup.resent') };
    startCountdown(r.resendAfterSeconds || wait.value);
  } catch (e) {
    message.value = { type: 'error', text: (e as { code?: string }).code === 'RATE_LIMITED' ? t('auth.errors.rateLimited') : t('errors.generic') };
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard>
    <VCardText class="text-center pa-6">
      <VIcon icon="mdi-email-fast-outline" size="48" color="primary" class="mb-3" />
      <div class="text-h6 mb-2">{{ t('signup.sentTitle') }}</div>
      <p class="text-body-2 mb-1">{{ t('signup.sentBody', { email }) }}</p>
      <p class="text-body-2 text-medium-emphasis mb-4">{{ t('signup.sentHint') }}</p>
      <VAlert v-if="message" :type="message.type" variant="tonal" density="compact" class="mb-4 text-left" :text="message.text" />
      <VBtn variant="tonal" :disabled="remaining > 0 || !email" :loading="busy" @click="resend">
        {{ remaining > 0 ? t('signup.resendIn', { s: remaining }) : t('signup.resend') }}
      </VBtn>
      <div class="mt-4 text-body-2"><NuxtLink class="ucms-link" to="/signup">{{ t('signup.wrongAddress') }}</NuxtLink></div>
    </VCardText>
  </VCard>
</template>
