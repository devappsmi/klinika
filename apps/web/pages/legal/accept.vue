<script setup lang="ts">
/**
 * (Re-)acceptance of the ToS / DPA on the clinic's behalf (hpj AC-4). Reached after sign-in
 * when a new version is in force — administrative work waits; clinical work never does.
 */
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'auth', wide: true });
const { t, locale } = useI18n();
useHead({ title: t('legal.acceptTitle') });
const auth = useAuth();

interface Pending { id: string; kind: string; version: string; isDraft: boolean; title: string; locale: string }
const apiLocale = computed(() => (locale.value === 'pseudo' ? 'en' : locale.value));
const status = ref<{ pending: Pending[]; canAccept: boolean } | null>(null);
async function load() {
  status.value = await apiCall('/v1/legal/status', { query: { locale: apiLocale.value } });
}
onMounted(load);

const accept = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const readerOpen = ref(false);
const readerId = ref<string | null>(null);

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall('/v1/legal/accept', { method: 'POST', body: { documentIds: status.value!.pending.map((d) => d.id), locale: status.value!.pending[0]?.locale ?? 'en' } });
    await auth.refresh();
    await navigateTo(auth.setupRedirect() ?? (auth.needsSetup.value ? '/setup' : '/'));
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'LEGAL_VERSION_CHANGED') {
      error.value = t('signup.errors.legalChanged');
      accept.value = false;
      await load();
    } else error.value = t('errors.generic');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard>
    <VCardTitle class="text-h6 pt-5 px-6">{{ t('legal.acceptTitle') }}</VCardTitle>
    <VCardSubtitle class="px-6 text-wrap">{{ t('legal.acceptSubtitle') }}</VCardSubtitle>
    <VCardText class="px-6">
      <VSkeletonLoader v-if="!status" type="list-item-two-line@2" />
      <template v-else>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VAlert v-if="!status.canAccept" type="info" variant="tonal" class="mb-4" :text="t('legal.pendingForOthers')" />
        <VAlert v-if="status.pending.some((d) => d.isDraft)" type="warning" variant="tonal" density="compact" class="mb-4" :text="t('legal.draftNotice')" />
        <VList density="compact">
          <VListItem v-for="d in status.pending" :key="d.id" :title="d.title" :subtitle="t('legal.versionLine', { version: d.version })" prepend-icon="mdi-file-document-outline">
            <template #append><VBtn size="small" variant="text" @click="(readerId = d.id), (readerOpen = true)">{{ t('legal.read') }}</VBtn></template>
          </VListItem>
        </VList>
        <p class="text-body-2 text-medium-emphasis mt-2">{{ t('legal.clinicalContinues') }}</p>
        <template v-if="status.canAccept && status.pending.length">
          <VCheckbox v-model="accept" :label="t('signup.acceptLabel')" hide-details density="compact" class="mt-2" />
          <VBtn color="primary" block size="large" class="mt-4" :loading="busy" :disabled="!accept" @click="submit">{{ t('legal.acceptBtn') }}</VBtn>
        </template>
        <VBtn v-else variant="tonal" block class="mt-4" to="/">{{ t('actions.continue') }}</VBtn>
        <div class="text-center mt-3"><VBtn variant="text" size="small" to="/account">{{ t('nav.account') }}</VBtn></div>
      </template>
    </VCardText>
    <LegalDocumentDialog v-model="readerOpen" :document-id="readerId" />
  </VCard>
</template>
