<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
/**
 * System Admin review of sign-ups (ticket hpm AC-5) + abuse controls. Requires a named
 * platform staff session with MFA; every decision is recorded against that person.
 */
definePageMeta({ layout: 'platform', middleware: 'platform' });
const { t } = useI18n();
useHead({ title: t('platform.signupsTitle') });
const { fmt } = useLocalization();

interface SignupRow { id: string; email: string; displayName: string; clinicName: string; countryCode: string; status: string; riskFlags: string[]; ip: string | null; netPrefix: string | null; emailVerifiedAt: string | null; reviewedBy: string | null; reviewNote: string | null; createdAt: string; provisioningMs: number | null }
interface Metrics { signups: Record<string, number>; provisioning: { runs24h: number; failed24h: number; p50Ms: number | null; p95Ms: number | null; maxMs: number | null } }
interface DomainRow { domain: string; source: string; addedAt: string; addedBy: string | null }

const tab = ref<'held' | 'recent' | 'domains'>('held');
const error = ref<string | null>(null);
const snackbar = ref<string | null>(null);

async function platform<T>(path: string, opts: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; query?: Record<string, unknown> } = {}): Promise<T> {
  try {
    return await apiCall<T>(path, opts);
  } catch (e) {
    if ((e as ApiError).statusCode === 401) await navigateTo({ path: '/platform/login', query: { next: '/platform/signups' } });
    throw e;
  }
}

const held = ref<SignupRow[]>([]);
const recent = ref<SignupRow[]>([]);
const metrics = ref<Metrics | null>(null);
const domains = ref<DomainRow[]>([]);
async function loadAll() {
  error.value = null;
  try {
    [held.value, recent.value, metrics.value, domains.value] = await Promise.all([
      platform<SignupRow[]>('/v1/platform/signups', { query: { status: 'held' } }),
      platform<SignupRow[]>('/v1/platform/signups', { query: { limit: 50 } }),
      platform<Metrics>('/v1/platform/signups/metrics'),
      platform<DomainRow[]>('/v1/platform/disposable-domains'),
    ]);
  } catch {
    if (!error.value) error.value = t('errors.generic');
  }
}
onMounted(loadAll);

const decision = ref<{ row: SignupRow; action: 'release' | 'reject' } | null>(null);
const note = ref('');
async function decide() {
  if (!decision.value) return;
  const { row, action } = decision.value;
  try {
    await platform(`/v1/platform/signups/${row.id}/${action}`, { method: 'POST', body: { note: note.value.trim() || undefined } });
    snackbar.value = action === 'release' ? t('platform.released', { clinic: row.clinicName }) : t('platform.rejected', { clinic: row.clinicName });
    decision.value = null;
    note.value = '';
    await loadAll();
  } catch {
    error.value = t('errors.generic');
  }
}

const newDomains = ref('');
async function addDomains() {
  const list = newDomains.value.split(/[\s,;]+/).map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (!list.length) return;
  try {
    const r = await platform<{ added: number }>('/v1/platform/disposable-domains', { method: 'POST', body: { domains: list, source: 'platform-ui' } });
    snackbar.value = t('platform.domainsAdded', { n: r.added }, r.added);
    newDomains.value = '';
    await loadAll();
  } catch {
    error.value = t('platform.domainsInvalid');
  }
}
async function removeDomain(d: string) {
  await platform(`/v1/platform/disposable-domains/${encodeURIComponent(d)}`, { method: 'DELETE' });
  await loadAll();
}
async function runMaintenance() {
  const r = await platform<{ purgedUnverified: number; purgedRejected: number }>('/v1/platform/signups/maintenance', { method: 'POST' });
  snackbar.value = t('platform.purged', { unverified: r.purgedUnverified, rejected: r.purgedRejected });
  await loadAll();
}

const headers = computed(() => [
  { title: t('platform.cols.clinic'), key: 'clinicName' },
  { title: t('platform.cols.applicant'), key: 'email' },
  { title: t('platform.cols.country'), key: 'countryCode' },
  { title: t('platform.cols.flags'), key: 'riskFlags', sortable: false },
  { title: t('platform.cols.network'), key: 'netPrefix' },
  { title: t('platform.cols.created'), key: 'createdAt' },
  { title: t('platform.cols.status'), key: 'status' },
  { title: '', key: 'actions', sortable: false, align: 'end' as const },
]);
</script>

<template>
  <div>
    <div class="d-flex align-center mb-4 flex-wrap ga-2">
      <h1 class="text-h5">{{ t('platform.signupsTitle') }}</h1>
      <VSpacer />
      <VBtn variant="text" prepend-icon="mdi-broom" @click="runMaintenance">{{ t('platform.runMaintenance') }}</VBtn>
      <VBtn variant="text" prepend-icon="mdi-refresh" @click="loadAll">{{ t('actions.refresh') }}</VBtn>
    </div>
    <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />

    <VRow v-if="metrics" class="mb-2">
      <VCol v-for="(v, k) in { requested1h: metrics.signups.requested1h, requested24h: metrics.signups.requested24h, heldNow: metrics.signups.heldNow, pendingNow: metrics.signups.pendingNow, refused24h: metrics.signups.refused24h, provisioned24h: metrics.signups.provisioned24h }" :key="k" cols="6" sm="4" md="2">
        <VCard variant="tonal"><VCardText><div class="text-caption">{{ t(`platform.metrics.${k}`) }}</div><div class="text-h6">{{ fmt.number(v ?? 0) }}</div></VCardText></VCard>
      </VCol>
      <VCol cols="12">
        <p class="text-body-2 text-medium-emphasis">{{ t('platform.metrics.provisioning', { runs: metrics.provisioning.runs24h, failed: metrics.provisioning.failed24h, p50: metrics.provisioning.p50Ms ?? '—', p95: metrics.provisioning.p95Ms ?? '—' }) }}</p>
      </VCol>
    </VRow>

    <VTabs v-model="tab" class="mb-2">
      <VTab value="held">{{ t('platform.tabs.held', { n: held.length }) }}</VTab>
      <VTab value="recent">{{ t('platform.tabs.recent') }}</VTab>
      <VTab value="domains">{{ t('platform.tabs.domains') }}</VTab>
    </VTabs>

    <VCard v-if="tab !== 'domains'">
      <VDataTable :headers="headers" :items="tab === 'held' ? held : recent" density="compact" :no-data-text="t('platform.empty')" item-value="id">
        <template #item.email="{ item }">
          <div>{{ item.displayName }}</div>
          <div class="text-caption text-medium-emphasis">{{ item.email }}</div>
          <VChip v-if="item.status === 'held' && !item.emailVerifiedAt" size="x-small" color="error" variant="tonal" class="mt-1" data-testid="email-unconfirmed">{{ t('platform.emailUnconfirmed') }}</VChip>
        </template>
        <template #item.riskFlags="{ item }">
          <VChip v-for="f in item.riskFlags" :key="f" size="x-small" color="warning" variant="tonal" class="mr-1">{{ t(`platform.flags.${f}`) }}</VChip>
        </template>
        <template #item.createdAt="{ item }">{{ fmt.dateTime(item.createdAt) }}</template>
        <template #item.status="{ item }">{{ t(`platform.statuses.${item.status}`) }}</template>
        <template #item.actions="{ item }">
          <template v-if="item.status === 'held'">
            <VBtn size="small" variant="tonal" color="success" class="mr-1" :data-testid="`release-${item.email}`" @click="decision = { row: item, action: 'release' }">{{ t('platform.release') }}</VBtn>
            <VBtn size="small" variant="text" color="error" @click="decision = { row: item, action: 'reject' }">{{ t('platform.reject') }}</VBtn>
          </template>
        </template>
      </VDataTable>
    </VCard>

    <VCard v-else :title="t('platform.domainsTitle')" :subtitle="t('platform.domainsSubtitle', { n: domains.length })">
      <VCardText>
        <VTextarea v-model="newDomains" :label="t('platform.domainsAdd')" :hint="t('platform.domainsAddHint')" persistent-hint rows="2" auto-grow />
        <VBtn class="mt-2" variant="tonal" :disabled="!newDomains.trim()" @click="addDomains">{{ t('platform.domainsAddBtn') }}</VBtn>
        <VChipGroup column class="mt-4">
          <VChip v-for="d in domains" :key="d.domain" closable size="small" @click:close="removeDomain(d.domain)">{{ d.domain }}</VChip>
        </VChipGroup>
      </VCardText>
    </VCard>
  </div>

  <VDialog :model-value="Boolean(decision)" max-width="520" @update:model-value="(v) => !v && (decision = null)">
    <VCard v-if="decision" :title="decision.action === 'release' ? t('platform.releaseTitle', { clinic: decision.row.clinicName }) : t('platform.rejectTitle', { clinic: decision.row.clinicName })">
      <VCardText>
        <p class="text-body-2 mb-3">{{ decision.action === 'release' ? t('platform.releaseBody') : t('platform.rejectBody') }}</p>
        <VTextField v-model="note" :label="t('platform.note')" />
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="decision = null">{{ t('actions.cancel') }}</VBtn><VBtn :color="decision.action === 'release' ? 'success' : 'error'" data-testid="confirm-decision" @click="decide">{{ decision.action === 'release' ? t('platform.release') : t('platform.reject') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
