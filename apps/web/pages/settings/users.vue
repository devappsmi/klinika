<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';

const { t } = useI18n();
useHead({ title: t('nav.users') });
const auth = useAuth();

interface RoleRef { id: string; key: string; name: string }
interface UserRow { id: string; email: string; displayName: string; status: 'active' | 'disabled'; mustChangePassword: boolean; mfaEnabled: boolean; lockedUntil: string | null; lastLoginAt: string | null; roles: RoleRef[] }

const { data: users, refresh } = useApi<UserRow[]>('/v1/users');
const { data: roles } = useApi<RoleRef[]>('/v1/roles');
const canManage = computed(() => auth.can('users.manage'));

const dialog = ref(false);
const editing = ref<UserRow | null>(null);
const form = reactive({ email: '', displayName: '', roleIds: [] as string[], status: 'active' as 'active' | 'disabled' });
const busy = ref(false);
const error = ref<string | null>(null);
const issued = ref<{ email: string; temporaryPassword: string } | null>(null);
const snackbar = ref<string | null>(null);

function openCreate() {
  editing.value = null;
  Object.assign(form, { email: '', displayName: '', roleIds: [], status: 'active' });
  error.value = null;
  dialog.value = true;
}
function openEdit(u: UserRow) {
  editing.value = u;
  Object.assign(form, { email: u.email, displayName: u.displayName, roleIds: u.roles.map((r) => r.id), status: u.status });
  error.value = null;
  dialog.value = true;
}

function describe(e: ApiError): string {
  switch (e.code) {
    case 'ESCALATION_BLOCKED': return t('users.errors.escalation', { missing: (e.missing ?? []).join(', ') });
    case 'SELF_MODIFICATION': return t('users.errors.self');
    case 'LAST_ADMIN': return t('users.errors.lastAdmin');
    case 'EMAIL_EXISTS': return t('users.errors.emailExists');
    default: return e.message ?? t('errors.generic');
  }
}

async function save() {
  busy.value = true;
  error.value = null;
  try {
    if (editing.value) {
      const isSelf = editing.value.id === auth.me.value?.userId;
      await apiCall(`/v1/users/${editing.value.id}`, { method: 'PATCH', body: isSelf ? { displayName: form.displayName } : { displayName: form.displayName, status: form.status, roleIds: form.roleIds } });
    } else {
      const r = await apiCall<{ user: UserRow; temporaryPassword: string }>('/v1/users', { method: 'POST', body: { email: form.email, displayName: form.displayName, roleIds: form.roleIds } });
      issued.value = { email: r.user.email, temporaryPassword: r.temporaryPassword };
    }
    dialog.value = false;
    await refresh();
  } catch (e) {
    error.value = describe(e as ApiError);
  } finally {
    busy.value = false;
  }
}

async function action(u: UserRow, kind: 'unlock' | 'mfa-reset' | 'revoke-sessions') {
  try {
    if (kind === 'unlock') await apiCall(`/v1/users/${u.id}/unlock`, { method: 'POST' });
    if (kind === 'mfa-reset') await apiCall(`/v1/users/${u.id}/mfa/reset`, { method: 'POST' });
    if (kind === 'revoke-sessions') await apiCall(`/v1/users/${u.id}/sessions`, { method: 'DELETE' });
    snackbar.value = t('users.actionDone');
    await refresh();
  } catch (e) {
    snackbar.value = describe(e as ApiError);
  }
}

const headers = computed(() => [
  { title: t('users.name'), key: 'displayName' },
  { title: t('auth.email'), key: 'email' },
  { title: t('users.roles'), key: 'roles', sortable: false },
  { title: t('users.status'), key: 'status' },
  ...(auth.feature('mfa') ? [{ title: t('users.mfa'), key: 'mfaEnabled' }] : []),
  { title: '', key: 'actions', sortable: false, align: 'end' as const },
]);

async function copyTemporary() {
  try {
    await navigator.clipboard.writeText(issued.value?.temporaryPassword ?? '');
  } catch {
    /* clipboard unavailable (insecure context): the field stays selectable */
  }
}
</script>

<template>
  <div class="d-flex align-center mb-4">
    <h1 class="text-h5">{{ t('nav.users') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage" color="primary" prepend-icon="mdi-account-plus" @click="openCreate">{{ t('users.add') }}</VBtn>
  </div>

  <VCard>
    <VDataTable :headers="headers" :items="users ?? []" item-value="id" density="comfortable">
      <template #item.roles="{ item }">
        <VChip v-for="r in item.roles" :key="r.id" size="small" class="mr-1" variant="tonal">{{ r.name }}</VChip>
      </template>
      <template #item.status="{ item }">
        <VChip size="small" :color="item.status === 'active' ? 'success' : 'secondary'" variant="tonal">{{ t(`users.statuses.${item.status}`) }}</VChip>
        <VChip v-if="item.lockedUntil && new Date(item.lockedUntil) > new Date()" size="small" color="warning" variant="tonal" class="ml-1">{{ t('users.locked') }}</VChip>
        <VChip v-if="item.mustChangePassword" size="small" color="info" variant="tonal" class="ml-1">{{ t('users.pendingPassword') }}</VChip>
      </template>
      <template #item.mfaEnabled="{ item }">
        <VIcon :icon="item.mfaEnabled ? 'mdi-shield-check' : 'mdi-shield-off-outline'" :color="item.mfaEnabled ? 'success' : 'secondary'" />
      </template>
      <template #item.actions="{ item }">
        <VMenu v-if="canManage">
          <template #activator="{ props }"><VBtn v-bind="props" icon="mdi-dots-vertical" variant="text" size="small" /></template>
          <VList density="compact">
            <VListItem prepend-icon="mdi-pencil" :title="t('actions.edit')" @click="openEdit(item)" />
            <VListItem prepend-icon="mdi-lock-open-variant" :title="t('users.unlock')" :disabled="!item.lockedUntil" @click="action(item, 'unlock')" />
            <VListItem v-if="auth.feature('mfa')" prepend-icon="mdi-shield-refresh" :title="t('users.resetMfa')" :disabled="!item.mfaEnabled || item.id === auth.me.value?.userId" @click="action(item, 'mfa-reset')" />
            <VListItem prepend-icon="mdi-logout-variant" :title="t('users.revokeSessions')" @click="action(item, 'revoke-sessions')" />
          </VList>
        </VMenu>
      </template>
    </VDataTable>
  </VCard>

  <VDialog v-model="dialog" max-width="520">
    <VCard>
      <VCardTitle>{{ editing ? t('users.editTitle') : t('users.add') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VTextField v-model="form.email" type="email" :label="t('auth.email')" :disabled="Boolean(editing)" class="mb-3" />
        <VTextField v-model="form.displayName" :label="t('users.name')" class="mb-3" />
        <VSelect v-model="form.roleIds" :items="roles ?? []" item-title="name" item-value="id" :label="t('users.roles')" multiple chips :disabled="editing?.id === auth.me.value?.userId" class="mb-3" />
        <VSelect v-if="editing" v-model="form.status" :items="[{ title: t('users.statuses.active'), value: 'active' }, { title: t('users.statuses.disabled'), value: 'disabled' }]" :label="t('users.status')" :disabled="editing?.id === auth.me.value?.userId" />
        <p v-if="editing?.id === auth.me.value?.userId" class="text-caption text-medium-emphasis">{{ t('users.errors.self') }}</p>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" :loading="busy" @click="save">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="Boolean(issued)" max-width="520" persistent>
    <VCard>
      <VCardTitle>{{ t('users.issuedTitle') }}</VCardTitle>
      <VCardText>
        <p class="text-body-2 mb-3">{{ t('users.issuedBody', { email: issued?.email }) }}</p>
        <VTextField :model-value="issued?.temporaryPassword" readonly append-inner-icon="mdi-content-copy" @click:append-inner="copyTemporary" />
      </VCardText>
      <VCardActions><VSpacer /><VBtn color="primary" @click="issued = null">{{ t('actions.done') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>

  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
