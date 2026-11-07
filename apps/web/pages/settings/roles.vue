<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';

const { t } = useI18n();
useHead({ title: t('nav.roles') });
const auth = useAuth();

interface RoleRow { id: string; key: string; name: string; description: string | null; isSystem: boolean; mfaRequired: boolean; sessionIdleMinutes: number; sessionMaxHours: number; permissions: string[]; userCount: number }

const { data: roles, refresh } = useApi<RoleRow[]>('/v1/roles');
const { data: catalog } = useApi<{ permissions: string[] }>('/v1/roles/catalog');
const canManage = computed(() => auth.can('roles.manage'));

const selected = ref<RoleRow | null>(null);
const form = reactive({ key: '', name: '', description: '', permissions: [] as string[], mfaRequired: false, sessionIdleMinutes: 30, sessionMaxHours: 12, copyFromRoleId: '' });
const creating = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);

const groups = computed(() => {
  const by = new Map<string, string[]>();
  for (const p of catalog.value?.permissions ?? []) {
    const g = p.split('.')[0]!;
    by.set(g, [...(by.get(g) ?? []), p]);
  }
  return [...by.entries()];
});

function select(r: RoleRow) {
  creating.value = false;
  selected.value = r;
  Object.assign(form, { key: r.key, name: r.name, description: r.description ?? '', permissions: [...r.permissions], mfaRequired: r.mfaRequired, sessionIdleMinutes: r.sessionIdleMinutes, sessionMaxHours: r.sessionMaxHours, copyFromRoleId: '' });
  error.value = null;
}
function startCreate() {
  creating.value = true;
  selected.value = null;
  Object.assign(form, { key: '', name: '', description: '', permissions: [], mfaRequired: false, sessionIdleMinutes: 30, sessionMaxHours: 12, copyFromRoleId: '' });
  error.value = null;
}

async function save() {
  busy.value = true;
  error.value = null;
  try {
    const limits = { mfaRequired: form.mfaRequired, sessionIdleMinutes: Number(form.sessionIdleMinutes), sessionMaxHours: Number(form.sessionMaxHours) };
    if (creating.value) {
      await apiCall('/v1/roles', { method: 'POST', body: { key: form.key, name: form.name, description: form.description || undefined, permissions: form.permissions, copyFromRoleId: form.copyFromRoleId || undefined, ...limits } });
    } else if (selected.value) {
      await apiCall(`/v1/roles/${selected.value.id}`, { method: 'PATCH', body: { name: form.name, description: form.description || null, permissions: form.permissions, ...limits } });
    }
    await refresh();
    creating.value = false;
    selected.value = null;
  } catch (e) {
    const err = e as ApiError;
    error.value = err.code === 'ESCALATION_BLOCKED' ? t('users.errors.escalation', { missing: (err.missing ?? []).join(', ') }) : err.message ?? t('errors.generic');
  } finally {
    busy.value = false;
  }
}

async function remove() {
  if (!selected.value) return;
  busy.value = true;
  try {
    await apiCall(`/v1/roles/${selected.value.id}`, { method: 'DELETE' });
    selected.value = null;
    await refresh();
  } catch (e) {
    error.value = (e as ApiError).message ?? t('errors.generic');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="d-flex align-center mb-4">
    <h1 class="text-h5">{{ t('nav.roles') }}</h1>
    <VSpacer />
    <VBtn v-if="canManage" color="primary" prepend-icon="mdi-plus" @click="startCreate">{{ t('roles.add') }}</VBtn>
  </div>

  <VRow>
    <VCol cols="12" md="4">
      <VCard>
        <VList density="comfortable" nav>
          <VListItem v-for="r in roles ?? []" :key="r.id" :active="selected?.id === r.id" :title="r.name" :subtitle="t('roles.summary', { n: r.userCount, p: r.permissions.length })" @click="select(r)">
            <template #append>
              <VIcon v-if="r.isSystem" icon="mdi-lock-outline" size="small" class="mr-1" />
              <VIcon v-if="r.mfaRequired" icon="mdi-shield-check" size="small" color="primary" />
            </template>
          </VListItem>
        </VList>
      </VCard>
    </VCol>

    <VCol cols="12" md="8">
      <VCard v-if="selected || creating">
        <VCardTitle>{{ creating ? t('roles.add') : selected?.name }}</VCardTitle>
        <VCardText>
          <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
          <VAlert v-if="selected?.isSystem" type="info" variant="tonal" class="mb-4" :text="t('roles.systemNotice')" />
          <VRow dense>
            <VCol v-if="creating" cols="12" sm="4"><VTextField v-model="form.key" :label="t('roles.key')" :hint="t('roles.keyHint')" persistent-hint /></VCol>
            <VCol cols="12" :sm="creating ? 8 : 12"><VTextField v-model="form.name" :label="t('roles.name')" :disabled="!canManage" /></VCol>
            <VCol cols="12"><VTextField v-model="form.description" :label="t('roles.description')" :disabled="!canManage" /></VCol>
            <VCol v-if="creating" cols="12"><VSelect v-model="form.copyFromRoleId" :items="roles ?? []" item-title="name" item-value="id" :label="t('roles.copyFrom')" clearable /></VCol>
            <VCol v-if="auth.feature('mfa')" cols="12" sm="4"><VSwitch v-model="form.mfaRequired" :label="t('roles.mfaRequired')" :disabled="!canManage || selected?.key === 'clinic_admin'" color="primary" /></VCol>
            <VCol cols="6" sm="4"><VTextField v-model="form.sessionIdleMinutes" type="number" :label="t('roles.idleMinutes')" :disabled="!canManage" /></VCol>
            <VCol cols="6" sm="4"><VTextField v-model="form.sessionMaxHours" type="number" :label="t('roles.maxHours')" :disabled="!canManage" /></VCol>
          </VRow>

          <div class="text-subtitle-2 mt-2 mb-1">{{ t('roles.permissions') }}</div>
          <VExpansionPanels variant="accordion" multiple>
            <VExpansionPanel v-for="[group, perms] in groups" :key="group" :title="`${group} (${perms.filter((p) => form.permissions.includes(p)).length}/${perms.length})`">
              <VExpansionPanelText>
                <VCheckbox v-for="p in perms" :key="p" v-model="form.permissions" :value="p" :label="p" density="compact" hide-details :disabled="!canManage" />
              </VExpansionPanelText>
            </VExpansionPanel>
          </VExpansionPanels>
        </VCardText>
        <VCardActions v-if="canManage">
          <VBtn v-if="selected && !selected.isSystem" color="error" variant="text" :disabled="selected.userCount > 0" @click="remove">{{ t('actions.delete') }}</VBtn>
          <VSpacer />
          <VBtn variant="text" @click="creating = false; selected = null">{{ t('actions.cancel') }}</VBtn>
          <VBtn color="primary" :loading="busy" @click="save">{{ t('actions.save') }}</VBtn>
        </VCardActions>
      </VCard>
      <VCard v-else variant="tonal"><VCardText>{{ t('roles.pickOne') }}</VCardText></VCard>
    </VCol>
  </VRow>
</template>
