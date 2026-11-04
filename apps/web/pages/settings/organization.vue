<script setup lang="ts">
/**
 * Clinic profile and sites (FR-ADM-001, ticket hp7). Sites are deactivated, never deleted.
 */
import type { ApiError } from '~/composables/useApi';

const { t } = useI18n();
useHead({ title: t('nav.organization') });
const auth = useAuth();
const { fmt } = useLocalization();

interface Address { line1?: string; line2?: string; city?: string; region?: string; postalCode?: string; countryCode?: string }
interface Organization { id: string; slug: string; name: string; legalName: string | null; countryCode: string; timezone: string; status: string; address: Address; phone: string | null; email: string | null; website: string | null; facilityIdentifier: string | null; facilityIdentifierLabel: string | null }
interface Site { id: string; code: string; name: string; isDefault: boolean; timezone: string | null; address: Address; phone: string | null; email: string | null; status: 'active' | 'inactive'; deactivatedAt: string | null }

const { data: org, error: orgError, status: orgStatus, refresh: refreshOrg } = useApi<Organization>('/v1/organization');
const { data: sites, refresh: refreshSites } = useApi<Site[]>('/v1/sites');
const canManageOrg = computed(() => auth.can('organization.manage'));
const canManageSites = computed(() => auth.can('sites.manage'));

const profileDialog = ref(false);
const profile = reactive<Partial<Organization>>({});
function openProfile() {
  Object.assign(profile, JSON.parse(JSON.stringify(org.value ?? {})));
  profile.address = { ...(org.value?.address ?? {}) };
  profileDialog.value = true;
}
const siteDialog = ref(false);
const editingSite = ref<Site | null>(null);
const siteForm = reactive<{ code: string; name: string; timezone: string | null; address: Address; phone: string | null; email: string | null }>({ code: '', name: '', timezone: null, address: {}, phone: null, email: null });
function openSite(s: Site | null) {
  editingSite.value = s;
  Object.assign(siteForm, s ? { code: s.code, name: s.name, timezone: s.timezone, address: { ...s.address }, phone: s.phone, email: s.email } : { code: '', name: '', timezone: null, address: {}, phone: null, email: null });
  siteDialog.value = true;
}

const busy = ref(false);
const error = ref<string | null>(null);
const snackbar = ref<string | null>(null);
const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === '' ? null : v])) as T;

async function saveProfile() {
  busy.value = true;
  error.value = null;
  try {
    const { name, legalName, timezone, address, phone, email, website, facilityIdentifier, facilityIdentifierLabel } = profile;
    await apiCall('/v1/organization', { method: 'PATCH', body: clean({ name, legalName, timezone, address, phone, email, website, facilityIdentifier, facilityIdentifierLabel }) });
    profileDialog.value = false;
    await refreshOrg();
  } catch (e) {
    error.value = (e as ApiError).message ?? t('errors.generic');
  } finally {
    busy.value = false;
  }
}
async function saveSite() {
  busy.value = true;
  error.value = null;
  try {
    const body = clean({ name: siteForm.name, timezone: siteForm.timezone, address: siteForm.address, phone: siteForm.phone, email: siteForm.email });
    if (editingSite.value) await apiCall(`/v1/sites/${editingSite.value.id}`, { method: 'PATCH', body });
    else await apiCall('/v1/sites', { method: 'POST', body: { ...body, code: siteForm.code.toUpperCase(), timezone: body.timezone ?? undefined, phone: body.phone ?? undefined, email: body.email ?? undefined } });
    siteDialog.value = false;
    await refreshSites();
  } catch (e) {
    error.value = (e as ApiError).message ?? t('errors.generic');
  } finally {
    busy.value = false;
  }
}
async function toggleSite(s: Site) {
  try {
    await apiCall(`/v1/sites/${s.id}`, { method: 'PATCH', body: { status: s.status === 'active' ? 'inactive' : 'active' } });
    snackbar.value = s.status === 'active' ? t('organization.siteDeactivated') : t('organization.siteReactivated');
    await refreshSites();
  } catch (e) {
    snackbar.value = (e as ApiError).code === 'SITE_DEFAULT' ? t('organization.defaultSiteLocked') : t('errors.generic');
  }
}
const addressLine = (a: Address) => [a.line1, a.line2, a.city, a.region, a.postalCode, a.countryCode].filter(Boolean).join(', ');
const timezones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['UTC'];
</script>

<template>
  <div class="d-flex align-center mb-4">
    <h1 class="text-h5">{{ t('nav.organization') }}</h1>
    <VSpacer />
    <VBtn v-if="org && canManageOrg" variant="outlined" prepend-icon="mdi-pencil" @click="openProfile">{{ t('organization.editProfile') }}</VBtn>
  </div>
  <VAlert v-if="orgError" type="warning" variant="tonal" class="mb-4" :text="t('errors.generic')" />

  <VRow v-if="org">
    <VCol cols="12" md="6">
      <VCard :title="org.name" :subtitle="org.legalName ?? org.slug">
        <VCardText>
          <VList density="compact">
            <VListItem :title="t('organization.clinicId')" :subtitle="org.slug" />
            <VListItem :title="t('organization.country')" :subtitle="org.countryCode" />
            <VListItem :title="t('organization.timezone')" :subtitle="org.timezone" />
            <VListItem :title="t('organization.address')" :subtitle="addressLine(org.address) || '—'" />
            <VListItem :title="t('organization.contact')" :subtitle="[org.phone, org.email, org.website].filter(Boolean).join(' · ') || '—'" />
            <VListItem :title="org.facilityIdentifierLabel || t('organization.facilityId')" :subtitle="org.facilityIdentifier || '—'" />
            <VListItem :title="t('organization.status')" :subtitle="t(`organization.statuses.${org.status}`)" />
          </VList>
        </VCardText>
        <VCardActions>
          <VBtn variant="text" prepend-icon="mdi-translate" to="/settings/localization">{{ t('nav.localization') }}</VBtn>
          <VBtn variant="text" prepend-icon="mdi-gavel" to="/settings/regulatory">{{ t('nav.regulatory') }}</VBtn>
        </VCardActions>
      </VCard>
    </VCol>
    <VCol cols="12" md="6">
      <VCard :title="t('organization.sites')" :subtitle="t('organization.sitesHint')">
        <VList lines="two">
          <VListItem v-for="s in sites ?? []" :key="s.id" :title="s.name" :subtitle="`${s.code}${s.timezone ? ' · ' + s.timezone : ''}${s.deactivatedAt ? ' · ' + t('organization.deactivatedOn', { when: fmt.date(s.deactivatedAt) }) : ''}`" :class="{ 'text-medium-emphasis': s.status === 'inactive' }">
            <template #append>
              <VChip v-if="s.isDefault" size="small" color="primary" variant="tonal" class="mr-1">{{ t('organization.defaultSite') }}</VChip>
              <VChip v-if="s.status === 'inactive'" size="small" variant="tonal" class="mr-1">{{ t('organization.inactive') }}</VChip>
              <VMenu v-if="canManageSites">
                <template #activator="{ props }"><VBtn v-bind="props" icon="mdi-dots-vertical" variant="text" size="small" /></template>
                <VList density="compact">
                  <VListItem prepend-icon="mdi-pencil" :title="t('actions.edit')" @click="openSite(s)" />
                  <VListItem :prepend-icon="s.status === 'active' ? 'mdi-eye-off-outline' : 'mdi-eye-outline'" :title="s.status === 'active' ? t('organization.deactivate') : t('organization.reactivate')" :disabled="s.isDefault && s.status === 'active'" @click="toggleSite(s)" />
                </VList>
              </VMenu>
            </template>
          </VListItem>
        </VList>
        <VCardActions v-if="canManageSites">
          <VBtn variant="text" prepend-icon="mdi-plus" @click="openSite(null)">{{ t('organization.addSite') }}</VBtn>
        </VCardActions>
      </VCard>
    </VCol>
  </VRow>
  <VSkeletonLoader v-else-if="orgStatus === 'pending'" type="card" />

  <VDialog v-model="profileDialog" max-width="640">
    <VCard :title="t('organization.editProfile')">
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-3" :text="error" />
        <VRow dense>
          <VCol cols="12" sm="6"><VTextField v-model="profile.name" :label="t('organization.name')" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="profile.legalName" :label="t('organization.legalName')" /></VCol>
          <VCol cols="12"><VTextField v-model="profile.address!.line1" :label="t('organization.addr.line1')" /></VCol>
          <VCol cols="12"><VTextField v-model="profile.address!.line2" :label="t('organization.addr.line2')" /></VCol>
          <VCol cols="6" sm="4"><VTextField v-model="profile.address!.city" :label="t('organization.addr.city')" /></VCol>
          <VCol cols="6" sm="4"><VTextField v-model="profile.address!.region" :label="t('organization.addr.region')" /></VCol>
          <VCol cols="6" sm="2"><VTextField v-model="profile.address!.postalCode" :label="t('organization.addr.postal')" /></VCol>
          <VCol cols="6" sm="2"><VTextField v-model="profile.address!.countryCode" :label="t('organization.addr.country')" maxlength="2" /></VCol>
          <VCol cols="12" sm="4"><VTextField v-model="profile.phone" :label="t('organization.phone')" /></VCol>
          <VCol cols="12" sm="4"><VTextField v-model="profile.email" type="email" :label="t('auth.email')" /></VCol>
          <VCol cols="12" sm="4"><VTextField v-model="profile.website" :label="t('organization.website')" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="profile.facilityIdentifierLabel" :label="t('organization.facilityIdLabel')" :hint="t('organization.facilityIdLabelHint')" persistent-hint /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="profile.facilityIdentifier" :label="t('organization.facilityId')" /></VCol>
          <VCol cols="12"><VAutocomplete v-model="profile.timezone" :items="timezones" :label="t('organization.timezone')" /></VCol>
        </VRow>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="profileDialog = false">{{ t('actions.cancel') }}</VBtn><VBtn color="primary" :loading="busy" @click="saveProfile">{{ t('actions.save') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>

  <VDialog v-model="siteDialog" max-width="560">
    <VCard :title="editingSite ? t('organization.editSite') : t('organization.addSite')">
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-3" :text="error" />
        <VRow dense>
          <VCol v-if="!editingSite" cols="4"><VTextField v-model="siteForm.code" :label="t('organization.siteCode')" /></VCol>
          <VCol :cols="editingSite ? 12 : 8"><VTextField v-model="siteForm.name" :label="t('organization.siteName')" /></VCol>
          <VCol cols="12"><VAutocomplete v-model="siteForm.timezone" :items="timezones" :label="t('organization.siteTimezone')" :hint="t('organization.siteTimezoneHint')" persistent-hint clearable /></VCol>
          <VCol cols="12"><VTextField v-model="siteForm.address.line1" :label="t('organization.addr.line1')" /></VCol>
          <VCol cols="8"><VTextField v-model="siteForm.address.city" :label="t('organization.addr.city')" /></VCol>
          <VCol cols="4"><VTextField v-model="siteForm.address.postalCode" :label="t('organization.addr.postal')" /></VCol>
          <VCol cols="6"><VTextField v-model="siteForm.phone" :label="t('organization.phone')" /></VCol>
          <VCol cols="6"><VTextField v-model="siteForm.email" type="email" :label="t('auth.email')" /></VCol>
        </VRow>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="siteDialog = false">{{ t('actions.cancel') }}</VBtn><VBtn color="primary" :loading="busy" @click="saveSite">{{ t('actions.save') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
