<script setup lang="ts">
/** Platform staff administration (admins). New staff get a one-time temporary password. */
import type { ApiError } from '~/composables/useApi';

definePageMeta({ layout: 'platform', middleware: 'platform', platformRole: 'admin' });
const { t } = useI18n();
useHead({ title: t('platform.staff.title') });
const { fmt } = useLocalization();
const platform = usePlatformAuth();
const mfaFeature = computed(() => platform.me.value?.features?.mfa ?? true);

interface StaffRow { id: string; email: string; displayName: string; role: 'admin' | 'reviewer'; status: 'active' | 'disabled'; mfaEnabled: boolean; mustChangePassword: boolean; lastLoginAt: string | null; createdBy: string | null }
const rows = ref<StaffRow[]>([]);
const error = ref<string | null>(null);
const snackbar = ref<string | null>(null);
async function load() {
  rows.value = await apiCall<StaffRow[]>('/v1/platform/staff');
}
onMounted(load);

const dialog = ref(false);
const form = reactive({ email: '', displayName: '', role: 'reviewer' as 'admin' | 'reviewer' });
const issued = ref<{ email: string; temporaryPassword: string } | null>(null);
const busy = ref(false);

function describe(e: unknown): string {
  const code = (e as ApiError).code;
  return code && ['PLATFORM_LAST_ADMIN', 'PLATFORM_SELF_MODIFICATION', 'PLATFORM_STAFF_EXISTS'].includes(code) ? t(`platform.staff.errors.${code}`) : t('errors.generic');
}

async function create() {
  busy.value = true;
  error.value = null;
  try {
    const r = await apiCall<{ user: StaffRow; temporaryPassword: string }>('/v1/platform/staff', { method: 'POST', body: { email: form.email.trim(), displayName: form.displayName.trim(), role: form.role } });
    issued.value = { email: r.user.email, temporaryPassword: r.temporaryPassword };
    dialog.value = false;
    Object.assign(form, { email: '', displayName: '', role: 'reviewer' });
    await load();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}

async function patch(row: StaffRow, body: Partial<Pick<StaffRow, 'role' | 'status'>>) {
  try {
    await apiCall(`/v1/platform/staff/${row.id}`, { method: 'PATCH', body });
    await load();
  } catch (e) {
    snackbar.value = describe(e);
  }
}
async function resetMfa(row: StaffRow) {
  try {
    await apiCall(`/v1/platform/staff/${row.id}/mfa/reset`, { method: 'POST' });
    snackbar.value = t('platform.staff.mfaResetDone', { email: row.email });
    await load();
  } catch (e) {
    snackbar.value = describe(e);
  }
}
async function copyTemporary() {
  try {
    await navigator.clipboard.writeText(issued.value?.temporaryPassword ?? '');
  } catch {
    /* clipboard unavailable */
  }
}
const isSelf = (r: StaffRow) => r.id === platform.me.value?.id;
</script>

<template>
  <div class="d-flex align-center mb-4">
    <h1 class="text-h5">{{ t('platform.staff.title') }}</h1>
    <VSpacer />
    <VBtn color="primary" prepend-icon="mdi-account-plus" @click="dialog = true">{{ t('platform.staff.add') }}</VBtn>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('platform.staff.intro') }}</p>
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />

  <VCard>
    <VTable density="comfortable">
      <thead>
        <tr>
          <th>{{ t('platform.staff.cols.person') }}</th>
          <th>{{ t('platform.staff.cols.role') }}</th>
          <th>{{ t('platform.staff.cols.security') }}</th>
          <th>{{ t('platform.staff.cols.lastLogin') }}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.id" :class="{ 'text-medium-emphasis': r.status === 'disabled' }">
          <td>
            <div>{{ r.displayName }} <VChip v-if="isSelf(r)" size="x-small" variant="tonal" class="ml-1">{{ t('platform.staff.you') }}</VChip></div>
            <div class="text-caption">{{ r.email }}</div>
          </td>
          <td>
            <VSelect :model-value="r.role" :items="[{ title: t('platform.roles.admin'), value: 'admin' }, { title: t('platform.roles.reviewer'), value: 'reviewer' }]" density="compact" hide-details variant="plain" :disabled="isSelf(r) || r.status === 'disabled'" style="max-width: 160px" @update:model-value="(v) => patch(r, { role: v })" />
          </td>
          <td>
            <VChip v-if="mfaFeature" size="small" :color="r.mfaEnabled ? 'success' : 'warning'" variant="tonal" class="mr-1">{{ r.mfaEnabled ? t('platform.staff.mfaOn') : t('platform.staff.mfaPending') }}</VChip>
            <VChip v-if="r.status === 'disabled'" size="small" variant="tonal">{{ t('platform.staff.disabled') }}</VChip>
          </td>
          <td class="text-caption">{{ r.lastLoginAt ? fmt.dateTime(r.lastLoginAt) : '—' }}</td>
          <td class="text-right">
            <VMenu v-if="!isSelf(r)">
              <template #activator="{ props }"><VBtn v-bind="props" icon="mdi-dots-vertical" variant="text" size="small" :aria-label="t('actions.edit')" /></template>
              <VList density="compact">
                <VListItem v-if="mfaFeature && r.mfaEnabled" prepend-icon="mdi-cellphone-key" :title="t('platform.staff.resetMfa')" @click="resetMfa(r)" />
                <VListItem :prepend-icon="r.status === 'active' ? 'mdi-account-off-outline' : 'mdi-account-check-outline'" :title="r.status === 'active' ? t('platform.staff.disable') : t('platform.staff.enable')" @click="patch(r, { status: r.status === 'active' ? 'disabled' : 'active' })" />
              </VList>
            </VMenu>
          </td>
        </tr>
      </tbody>
    </VTable>
  </VCard>

  <VDialog v-model="dialog" max-width="480">
    <VCard :title="t('platform.staff.add')">
      <VCardText>
        <VTextField v-model="form.displayName" :label="t('signup.displayName')" class="mb-2" />
        <VTextField v-model="form.email" type="email" :label="t('auth.email')" class="mb-2" />
        <VRadioGroup v-model="form.role" :label="t('platform.staff.cols.role')">
          <VRadio value="reviewer" :label="t('platform.staff.roleReviewer')" />
          <VRadio value="admin" :label="t('platform.staff.roleAdmin')" />
        </VRadioGroup>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn><VBtn color="primary" :loading="busy" :disabled="!form.email || !form.displayName" @click="create">{{ t('platform.staff.create') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="Boolean(issued)" max-width="520" persistent>
    <VCard :title="t('users.issuedTitle')">
      <VCardText>
        <p class="text-body-2 mb-3">{{ t('platform.staff.issuedBody', { email: issued?.email }) }}</p>
        <VTextField :model-value="issued?.temporaryPassword" readonly append-inner-icon="mdi-content-copy" data-testid="staff-temp-password" @click:append-inner="copyTemporary" />
      </VCardText>
      <VCardActions><VSpacer /><VBtn color="primary" @click="issued = null">{{ t('actions.done') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
