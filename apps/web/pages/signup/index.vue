<script setup lang="ts">
/**
 * Public self sign-up (tickets hph, hpj, hpn) — and, on a single-clinic server (TENANCY=single), the
 * first-run set-up of its one clinic (same form, other words; closed once the clinic exists, see
 * utils/tenancy.ts). Creates nothing tenant-shaped: the clinic
 * exists only after the e-mail is confirmed with the same password — unless the server runs
 * without e-mail confirmation (SIGNUP_EMAIL_VERIFICATION=off, development): then the answer is
 * already "provisioned" (signed in) or "held for review".
 */
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'auth', wide: true });
const { t, locale } = useI18n();
const tenancy = useTenancy();
const single = tenancy.single;
useHead({ title: single.value ? t('signup.firstRun.title') : t('signup.title') });

interface CurrentDoc { id: string; kind: 'tos' | 'dpa'; version: string; isDraft: boolean; title: string; locale: string }
interface SignupConfig { enabled: boolean; minPasswordLength: number; resendCooldownSeconds: number; emailVerification: boolean }

const apiLocale = computed(() => (locale.value === 'pseudo' ? 'en' : locale.value));
const docs = ref<CurrentDoc[]>([]);
const config = ref<SignupConfig | null>(null);
const loadError = ref<string | null>(null);
async function loadLegal() {
  try {
    [docs.value, config.value] = await Promise.all([apiCall<CurrentDoc[]>('/v1/legal/current', { query: { locale: apiLocale.value } }), apiCall<SignupConfig>('/v1/signup/config')]);
  } catch {
    loadError.value = t('errors.generic');
  }
}
onMounted(loadLegal);
const tos = computed(() => docs.value.find((d) => d.kind === 'tos'));
const dpa = computed(() => docs.value.find((d) => d.kind === 'dpa'));
const anyDraft = computed(() => docs.value.some((d) => d.isDraft));
const legalReady = computed(() => Boolean(tos.value && dpa.value));
/** false on a development server without e-mail confirmation (SIGNUP_EMAIL_VERIFICATION=off). */
const confirmsEmail = computed(() => config.value?.emailVerification !== false);

const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const timezones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [browserTz, 'UTC'];
const countries = computed(() => countryItems(apiLocale.value));

const form = reactive({ clinicName: '', countryCode: guessCountry() ?? '', timezone: browserTz, displayName: '', email: '', password: '', confirm: '', accept: false });
const busy = ref(false);
const error = ref<string | null>(null);
const problems = ref<string[]>([]);
const held = ref(false);
const auth = useAuth();
const readerOpen = ref(false);
const readerId = ref<string | null>(null);
function read(id: string | undefined) {
  if (!id) return;
  readerId.value = id;
  readerOpen.value = true;
}

const required = (v: string) => Boolean(v?.trim()) || t('signup.errors.required');
const canSubmit = computed(() => legalReady.value && form.accept && form.clinicName && form.countryCode && form.timezone && form.displayName && form.email && form.password && form.password === form.confirm);

async function submit() {
  if (busy.value) return; // Enter pressed twice: one request
  error.value = null;
  problems.value = [];
  if (form.password !== form.confirm) {
    error.value = t('auth.errors.passwordMismatch');
    return;
  }
  busy.value = true;
  try {
    const r = await apiCall<{ status: 'verification_sent' | 'provisioned' | 'held'; resendAfterSeconds?: number; organizationSlug?: string; signedIn?: boolean }>('/v1/signup', {
      method: 'POST',
      body: {
        email: form.email.trim(),
        password: form.password,
        displayName: form.displayName.trim(),
        clinicName: form.clinicName.trim(),
        countryCode: form.countryCode,
        timezone: form.timezone,
        locale: apiLocale.value,
        tosDocumentId: tos.value!.id,
        dpaDocumentId: dpa.value!.id,
        acceptTerms: true,
        fingerprint: await deviceFingerprint(),
      },
    });
    if (r.status === 'held') {
      held.value = true;
      return;
    }
    if (r.status === 'provisioned') {
      try {
        localStorage.setItem('ucms.lastClinic', r.organizationSlug ?? '');
      } catch {
        /* ignore */
      }
      if (!r.signedIn) {
        await navigateTo({ path: '/auth/login', query: { clinic: r.organizationSlug } });
        return;
      }
      await auth.refresh();
      await tenancy.refresh(); // the clinic exists now: the first-run page closes
      await navigateTo(auth.setupRedirect() ?? '/setup');
      return;
    }
    await navigateTo({ path: '/signup/sent', query: { email: form.email.trim().toLowerCase(), wait: String(r.resendAfterSeconds ?? 60) } });
  } catch (e) {
    const err = e as ApiError;
    switch (err.code) {
      case 'PASSWORD_POLICY':
        problems.value = err.problems ?? [];
        break;
      case 'EMAIL_DISPOSABLE':
        error.value = t('signup.errors.disposable');
        break;
      case 'LEGAL_VERSION_CHANGED':
        error.value = t('signup.errors.legalChanged');
        form.accept = false;
        await loadLegal();
        break;
      case 'LEGAL_NOT_READY':
        error.value = t('signup.errors.legalNotReady');
        break;
      case 'SIGNUP_DISABLED':
        error.value = t('signup.errors.disabled');
        break;
      case 'SIGNUP_PENDING':
        error.value = t('signup.errors.pending');
        break;
      case 'SIGNUP_LOCKED':
        error.value = t('signup.errors.locked');
        break;
      case 'SIGNUP_ALREADY_PROVISIONED':
        error.value = t('signup.errors.alreadyProvisioned');
        break;
      case 'SIGNUP_CLOSED':
        error.value = t('signup.errors.closed');
        break;
      case 'SIGNUP_RETRY':
        error.value = t('signup.errors.retry');
        break;
      case 'SETUP_COMPLETE':
        // Someone else set the clinic up first (or this page was left open): it is a sign-in server now.
        error.value = t('signup.errors.setupComplete');
        await tenancy.refresh();
        await navigateTo('/auth/login');
        break;
      case 'RATE_LIMITED':
        error.value = t('auth.errors.rateLimited');
        break;
      case 'VALIDATION_FAILED':
        error.value = t('auth.errors.validation');
        break;
      default:
        error.value = t('errors.generic');
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard>
    <VCardTitle class="text-title-large pt-5 px-6">{{ t(single ? 'signup.firstRun.title' : 'signup.title') }}</VCardTitle>
    <VCardSubtitle class="px-6 text-wrap">{{ t(single ? 'signup.firstRun.subtitle' : confirmsEmail ? 'signup.subtitle' : 'signup.subtitleNoEmail') }}</VCardSubtitle>
    <VCardText v-if="held" class="px-6 text-center" data-testid="signup-held">
      <VIcon icon="mdi-account-clock-outline" color="info" size="48" class="mb-3" />
      <div class="text-h6 mb-2">{{ t('signup.heldTitle') }}</div>
      <p class="text-body-2">{{ t('signup.heldBodyNoEmail') }}</p>
    </VCardText>
    <VCardText v-else class="px-6">
      <VAlert v-if="config && !config.enabled" type="warning" variant="tonal" class="mb-4" :text="t('signup.errors.disabled')" />
      <VAlert v-if="loadError" type="error" variant="tonal" class="mb-4" :text="loadError" />
      <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
      <VAlert v-if="problems.length" type="warning" variant="tonal" class="mb-4">
        <div v-for="p in problems" :key="p">{{ t(`auth.passwordProblems.${p}`) }}</div>
      </VAlert>

      <VForm @submit.prevent="submit">
        <div class="text-overline mb-1">{{ t('signup.sectionClinic') }}</div>
        <VRow dense>
          <VCol cols="12"><VTextField v-model="form.clinicName" :label="t('signup.clinicName')" :rules="[required]" prepend-inner-icon="mdi-hospital-building" autocomplete="organization" /></VCol>
          <VCol cols="12" sm="6"><VAutocomplete v-model="form.countryCode" :items="countries" :label="t('signup.country')" :hint="t('signup.countryHint')" persistent-hint /></VCol>
          <VCol cols="12" sm="6"><VAutocomplete v-model="form.timezone" :items="timezones" :label="t('signup.timezone')" :hint="t('signup.timezoneHint')" persistent-hint /></VCol>
        </VRow>

        <div class="text-overline mt-4 mb-1">{{ t('signup.sectionYou') }}</div>
        <VRow dense>
          <VCol cols="12" sm="6"><VTextField v-model="form.displayName" :label="t('signup.displayName')" :rules="[required]" autocomplete="name" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.email" type="email" :label="t('auth.email')" :hint="t(confirmsEmail ? 'signup.emailHint' : 'signup.emailHintNoEmail')" persistent-hint :rules="[required]" autocomplete="email" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.password" type="password" :label="t('auth.password')" :hint="t('signup.passwordHint', { n: config?.minPasswordLength ?? 12 })" persistent-hint autocomplete="new-password" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.confirm" type="password" :label="t('signup.confirmPassword')" autocomplete="new-password" :error-messages="form.confirm && form.confirm !== form.password ? [t('auth.errors.passwordMismatch')] : []" /></VCol>
        </VRow>

        <VCard variant="tonal" class="mt-5" data-testid="legal-card">
          <VCardText>
            <div class="text-subtitle-2 mb-2">{{ t('signup.legalTitle') }}</div>
            <VAlert v-if="anyDraft" type="warning" variant="tonal" density="compact" class="mb-3" :text="t('legal.draftNotice')" />
            <VList density="compact" bg-color="transparent">
              <VListItem v-for="d in [tos, dpa].filter(Boolean)" :key="d!.id" :title="d!.title" :subtitle="t('legal.versionLine', { version: d!.version })" prepend-icon="mdi-file-document-outline">
                <template #append><VBtn size="small" variant="text" @click="read(d!.id)">{{ t('legal.read') }}</VBtn></template>
              </VListItem>
            </VList>
            <VCheckbox v-model="form.accept" :disabled="!legalReady" hide-details density="compact" :label="t('signup.acceptLabel')" data-testid="accept-terms" />
          </VCardText>
        </VCard>

        <VBtn type="submit" color="primary" block size="large" class="mt-5" :loading="busy" :disabled="!canSubmit || config?.enabled === false">{{ t(single ? 'signup.firstRun.submit' : 'signup.submit') }}</VBtn>
        <div v-if="!single" class="text-center mt-4 text-body-2">
          {{ t('signup.haveAccount') }} <NuxtLink class="ucms-link" to="/auth/login">{{ t('auth.signIn') }}</NuxtLink>
        </div>
      </VForm>
    </VCardText>
    <LegalDocumentDialog v-model="readerOpen" :document-id="readerId" />
  </VCard>
</template>
