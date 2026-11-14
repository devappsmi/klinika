<script setup lang="ts">
/**
 * Setup wizard — steps 1–4 ONLY (ticket hpn; Phase 1 plan §6/§9).
 * Progress is stored server-side (/v1/onboarding) so the administrator can leave and resume.
 * Later steps (practitioners, services & fees, payers) are NOT stubbed: the wizard says
 * plainly that they will appear when those parts of UCMS ship.
 */
import type { ApiError } from '~/composables/useApi';

const { t } = useI18n();
useHead({ title: t('setup.title') });
const auth = useAuth();
const tenancy = useTenancy();
const canManage = computed(() => auth.can('organization.manage'));

type StepKey = 'account' | 'profile' | 'localization' | 'regulatory';
interface Onboarding { organizationId: string; slug: string; name: string; status: string; configuredAt: string | null; steps: { key: StepKey; done: boolean; completedAt: string | null }[]; next: StepKey | null; blockers: string[] }
interface Address { line1?: string; line2?: string; city?: string; region?: string; postalCode?: string; countryCode?: string }
interface Organization { name: string; legalName: string | null; address: Address; phone: string | null; email: string | null; website: string | null; facilityIdentifier: string | null; facilityIdentifierLabel: string | null; countryCode: string }

const ob = ref<Onboarding | null>(null);
const current = ref<StepKey>('account');
const error = ref<string | null>(null);
const missing = ref<string[]>([]);
const busy = ref(false);

async function load() {
  ob.value = await apiCall<Onboarding>('/v1/onboarding');
  current.value = ob.value.next ?? 'regulatory';
}
onMounted(async () => {
  await load();
  await loadProfile();
});

const STEPS: { key: StepKey; icon: string }[] = [
  { key: 'account', icon: 'mdi-shield-account-outline' },
  { key: 'profile', icon: 'mdi-hospital-building' },
  { key: 'localization', icon: 'mdi-translate' },
  { key: 'regulatory', icon: 'mdi-gavel' },
];
const done = (k: StepKey) => ob.value?.steps.find((s) => s.key === k)?.done ?? false;
const reachable = (k: StepKey) => {
  const idx = STEPS.findIndex((s) => s.key === k);
  return STEPS.slice(0, idx).every((s) => done(s.key));
};
const configured = computed(() => ob.value?.status === 'configured');

async function complete(step: StepKey) {
  busy.value = true;
  error.value = null;
  missing.value = [];
  try {
    ob.value = await apiCall<Onboarding>(`/v1/onboarding/steps/${step}/complete`, { method: 'POST' });
    await auth.refresh();
    if (ob.value.next) current.value = ob.value.next;
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'ONBOARDING_INCOMPLETE') missing.value = err.missing ?? [];
    else if (err.code === 'LEGAL_ACCEPTANCE_REQUIRED') await navigateTo('/legal/accept');
    else error.value = err.message ?? t('errors.generic');
  } finally {
    busy.value = false;
  }
}

// ---- step 2: clinic profile -------------------------------------------------
const profile = reactive<{ name: string; legalName: string; address: Address; phone: string; email: string; website: string; facilityIdentifier: string; facilityIdentifierLabel: string }>({ name: '', legalName: '', address: {}, phone: '', email: '', website: '', facilityIdentifier: '', facilityIdentifierLabel: '' });
async function loadProfile() {
  const o = await apiCall<Organization>('/v1/organization');
  Object.assign(profile, { name: o.name, legalName: o.legalName ?? '', address: { countryCode: o.countryCode, ...o.address }, phone: o.phone ?? '', email: o.email ?? '', website: o.website ?? '', facilityIdentifier: o.facilityIdentifier ?? '', facilityIdentifierLabel: o.facilityIdentifierLabel ?? '' });
}
const nullIfEmpty = (v: string) => (v.trim() === '' ? null : v.trim());
async function saveProfileAndContinue() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall('/v1/organization', {
      method: 'PATCH',
      body: {
        name: profile.name.trim(),
        legalName: nullIfEmpty(profile.legalName),
        address: Object.fromEntries(Object.entries(profile.address).filter(([, v]) => typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, (v as string).trim()])),
        phone: nullIfEmpty(profile.phone),
        email: nullIfEmpty(profile.email),
        website: nullIfEmpty(profile.website),
        facilityIdentifier: nullIfEmpty(profile.facilityIdentifier),
        facilityIdentifierLabel: nullIfEmpty(profile.facilityIdentifierLabel),
      },
    });
  } catch (e) {
    error.value = (e as ApiError).code === 'VALIDATION_FAILED' ? t('auth.errors.validation') : t('errors.generic');
    busy.value = false;
    return;
  }
  busy.value = false;
  await complete('profile');
}

// ---- steps 3 & 4: embedded settings forms ----------------------------------
const locForm = ref<{ save: () => Promise<boolean>; pendingCount: number } | null>(null);
const regForm = ref<{ save: () => Promise<boolean>; pendingCount: number } | null>(null);
async function saveAndComplete(step: 'localization' | 'regulatory') {
  const form = step === 'localization' ? locForm.value : regForm.value;
  if (form && form.pendingCount > 0) {
    const ok = await form.save();
    if (!ok) return;
  }
  await complete(step);
}

async function copySlug() {
  try {
    await navigator.clipboard.writeText(ob.value?.slug ?? '');
  } catch {
    /* clipboard unavailable */
  }
}
</script>

<template>
  <div class="d-flex align-center mb-1">
    <h1 class="text-h5">{{ t('setup.title') }}</h1>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('setup.subtitle') }}</p>

  <VAlert v-if="!canManage" type="info" variant="tonal" :text="t('setup.inProgressForOthers')" />
  <VSkeletonLoader v-else-if="!ob" type="card" />

  <VRow v-else>
    <VCol cols="12" md="3">
      <VCard>
        <VList density="comfortable" nav>
          <VListItem
            v-for="(s, i) in STEPS"
            :key="s.key"
            :active="current === s.key && !configured"
            :disabled="!reachable(s.key)"
            :prepend-icon="done(s.key) ? 'mdi-check-circle' : s.icon"
            :base-color="done(s.key) ? 'success' : undefined"
            :title="t(`setup.steps.${s.key}.title`)"
            :subtitle="t('setup.stepOf', { n: i + 1, total: STEPS.length })"
            :data-testid="`step-${s.key}`"
            @click="current = s.key"
          />
        </VList>
      </VCard>
      <VCard variant="tonal" class="mt-4">
        <VCardText class="text-body-2">
          <div class="text-subtitle-2 mb-1">{{ t('setup.laterTitle') }}</div>
          {{ t('setup.laterBody') }}
        </VCardText>
      </VCard>
    </VCol>

    <VCol cols="12" md="9">
      <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
      <VAlert v-if="missing.length" type="warning" variant="tonal" class="mb-4">
        <div class="mb-1">{{ t('setup.missingIntro') }}</div>
        <!-- server codes like "address.line1" → catalog keys "address_line1" (a dot would nest) -->
        <div v-for="m in missing" :key="m">• {{ t(`setup.missing.${m.replace(/\./g, '_')}`) }}</div>
      </VAlert>

      <VCard v-if="configured" data-testid="setup-done">
        <VCardText class="text-center pa-8">
          <VIcon icon="mdi-party-popper" color="success" size="56" class="mb-3" />
          <div class="text-h6 mb-2">{{ t('setup.doneTitle') }}</div>
          <p class="text-body-2 mb-4">{{ t('setup.doneBody') }}</p>
          <VBtn color="primary" to="/">{{ t('setup.goHome') }}</VBtn>
        </VCardText>
      </VCard>

      <!-- 1 · account -->
      <VCard v-else-if="current === 'account'" :title="t('setup.steps.account.title')" :subtitle="t(auth.feature('mfa') ? 'setup.steps.account.subtitle' : 'setup.steps.account.subtitleNoMfa')">
        <VCardText>
          <VList density="compact">
            <VListItem v-if="!tenancy.single.value" :title="t('setup.clinicId')" :subtitle="t('setup.clinicIdHint')">
              <template #append>
                <VChip color="primary" variant="tonal" class="mr-1" data-testid="setup-clinic-id">{{ ob.slug }}</VChip>
                <VBtn icon="mdi-content-copy" variant="text" size="small" :aria-label="t('actions.copy')" @click="copySlug" />
              </template>
            </VListItem>
            <VListItem :title="t('setup.signedInAs')" :subtitle="`${auth.me.value?.displayName} · ${auth.me.value?.email}`" />
            <VListItem v-if="auth.feature('mfa')" :title="t('setup.mfa')" prepend-icon="mdi-check-circle" base-color="success" :subtitle="t('setup.mfaOn')" />
            <VListItem :title="t('setup.terms')" :prepend-icon="auth.me.value?.legalPending ? 'mdi-alert-circle' : 'mdi-check-circle'" :base-color="auth.me.value?.legalPending ? 'warning' : 'success'" :subtitle="auth.me.value?.legalPending ? t('setup.termsPending') : t('setup.termsAccepted')" />
          </VList>
        </VCardText>
        <VCardActions><VSpacer /><VBtn color="primary" :loading="busy" data-testid="setup-continue" @click="complete('account')">{{ t('actions.continue') }}</VBtn></VCardActions>
      </VCard>

      <!-- 2 · profile -->
      <VCard v-else-if="current === 'profile'" :title="t('setup.steps.profile.title')" :subtitle="t('setup.steps.profile.subtitle')">
        <VCardText>
          <VRow dense>
            <VCol cols="12" sm="6"><VTextField v-model="profile.name" :label="t('organization.name')" data-testid="profile-name" /></VCol>
            <VCol cols="12" sm="6"><VTextField v-model="profile.legalName" :label="t('organization.legalName')" :hint="t('setup.optional')" persistent-hint /></VCol>
            <VCol cols="12"><VTextField v-model="profile.address.line1" :label="t('organization.addr.line1')" data-testid="profile-line1" /></VCol>
            <VCol cols="12"><VTextField v-model="profile.address.line2" :label="t('organization.addr.line2')" :hint="t('setup.optional')" persistent-hint /></VCol>
            <VCol cols="12" sm="5"><VTextField v-model="profile.address.city" :label="t('organization.addr.city')" data-testid="profile-city" /></VCol>
            <VCol cols="12" sm="4"><VTextField v-model="profile.address.region" :label="t('organization.addr.region')" /></VCol>
            <VCol cols="12" sm="3"><VTextField v-model="profile.address.postalCode" :label="t('organization.addr.postal')" /></VCol>
            <VCol cols="12" sm="6"><VTextField v-model="profile.phone" :label="t('organization.phone')" :hint="t('setup.contactHint')" persistent-hint data-testid="profile-phone" /></VCol>
            <VCol cols="12" sm="6"><VTextField v-model="profile.email" type="email" :label="t('auth.email')" /></VCol>
            <VCol cols="12" sm="6"><VTextField v-model="profile.facilityIdentifierLabel" :label="t('organization.facilityIdLabel')" :hint="t('organization.facilityIdLabelHint')" persistent-hint /></VCol>
            <VCol cols="12" sm="6"><VTextField v-model="profile.facilityIdentifier" :label="t('organization.facilityId')" :hint="t('setup.optional')" persistent-hint /></VCol>
          </VRow>
        </VCardText>
        <VCardActions><VBtn variant="text" @click="current = 'account'">{{ t('actions.back') }}</VBtn><VSpacer /><VBtn color="primary" :loading="busy" data-testid="setup-continue" @click="saveProfileAndContinue">{{ t('setup.saveContinue') }}</VBtn></VCardActions>
      </VCard>

      <!-- 3 · localization -->
      <template v-else-if="current === 'localization'">
        <VCard class="mb-4" :title="t('setup.steps.localization.title')" :subtitle="t('setup.steps.localization.subtitle')" />
        <SettingsLocalizationForm ref="locForm" embedded />
        <div class="d-flex mt-2"><VBtn variant="text" @click="current = 'profile'">{{ t('actions.back') }}</VBtn><VSpacer /><VBtn color="primary" :loading="busy" data-testid="setup-continue" @click="saveAndComplete('localization')">{{ t('setup.confirmContinue') }}</VBtn></div>
      </template>

      <!-- 4 · regulatory -->
      <template v-else>
        <VCard class="mb-4" :title="t('setup.steps.regulatory.title')" :subtitle="t('setup.steps.regulatory.subtitle')">
          <VCardText class="text-body-2">{{ t('config.reg.intro') }}</VCardText>
        </VCard>
        <SettingsRegulatoryForm ref="regForm" embedded />
        <div class="d-flex mt-2"><VBtn variant="text" @click="current = 'localization'">{{ t('actions.back') }}</VBtn><VSpacer /><VBtn color="primary" :loading="busy" data-testid="setup-finish" @click="saveAndComplete('regulatory')">{{ t('setup.finish') }}</VBtn></div>
      </template>
    </VCol>
  </VRow>
</template>
