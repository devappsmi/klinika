<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';

const { t } = useI18n();
useHead({ title: t('nav.account') });
const auth = useAuth();

interface SessionRow { id: string; createdAt: string; lastSeenAt: string; absoluteExpiresAt: string; ip: string | null; userAgent: string | null }
const { data: sessions, refresh } = useApi<SessionRow[]>('/v1/auth/sessions');
const snackbar = ref<string | null>(null);

async function revoke(id: string) {
  await apiCall(`/v1/auth/sessions/${id}`, { method: 'DELETE' });
  await refresh();
}

const bg = reactive({ dialog: false, reason: '', minutes: 60, busy: false, error: '' as string });
async function startBreakGlass() {
  bg.busy = true;
  bg.error = '';
  try {
    await apiCall('/v1/break-glass', { method: 'POST', body: { reason: bg.reason, minutes: Number(bg.minutes) } });
    bg.dialog = false;
    await auth.refresh();
    snackbar.value = t('breakGlass.started');
  } catch (e) {
    bg.error = (e as ApiError).message ?? t('errors.generic');
  } finally {
    bg.busy = false;
  }
}
async function endBreakGlass() {
  await apiCall('/v1/break-glass/mine', { method: 'DELETE' });
  await auth.refresh();
}
</script>

<template>
  <h1 class="text-h5 mb-4">{{ t('nav.account') }}</h1>
  <VRow>
    <VCol cols="12" md="6">
      <VCard :title="auth.me.value?.displayName" :subtitle="auth.me.value?.email">
        <VCardText>
          <VChip v-for="r in auth.me.value?.roles ?? []" :key="r" size="small" class="mr-1 mb-2" variant="tonal">{{ r }}</VChip>
          <VList density="compact">
            <VListItem prepend-icon="mdi-lock-reset" :title="t('auth.changePassword')" to="/auth/change-password" />
            <VListItem v-if="auth.feature('mfa')" prepend-icon="mdi-shield-check" :title="t('mfa.setupTitle')" :subtitle="auth.me.value?.mfaVerified ? t('mfa.statusOn') : t('mfa.statusOff')" to="/auth/mfa-setup" />
          </VList>
        </VCardText>
      </VCard>

      <VCard v-if="auth.can('breakglass.use')" class="mt-4" :title="t('breakGlass.title')">
        <VCardText>
          <p class="text-body-2 mb-3">{{ t('breakGlass.explain') }}</p>
          <VBtn v-if="!auth.me.value?.breakGlassActive" color="clinical-allergy" prepend-icon="mdi-alert" @click="bg.dialog = true">{{ t('breakGlass.start') }}</VBtn>
          <VBtn v-else color="secondary" prepend-icon="mdi-stop" @click="endBreakGlass">{{ t('breakGlass.end') }}</VBtn>
        </VCardText>
      </VCard>
    </VCol>

    <VCol cols="12" md="6">
      <VCard :title="t('account.sessions')">
        <VList density="compact">
          <VListItem v-for="s in sessions ?? []" :key="s.id" :title="s.userAgent ?? '—'" :subtitle="`${s.ip ?? ''} · ${new Date(s.lastSeenAt).toLocaleString()}`">
            <template #append>
              <VBtn icon="mdi-close" variant="text" size="small" @click="revoke(s.id)" />
            </template>
          </VListItem>
        </VList>
      </VCard>
    </VCol>
  </VRow>

  <VDialog v-model="bg.dialog" max-width="520">
    <VCard :title="t('breakGlass.start')">
      <VCardText>
        <VAlert v-if="bg.error" type="error" variant="tonal" class="mb-3" :text="bg.error" />
        <VAlert type="warning" variant="tonal" class="mb-3" :text="t('breakGlass.warning')" />
        <VTextarea v-model="bg.reason" :label="t('breakGlass.reason')" :hint="t('breakGlass.reasonHint')" persistent-hint rows="3" class="mb-3" />
        <VSelect v-model="bg.minutes" :items="[15, 30, 60, 120, 240]" :label="t('breakGlass.duration')" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="bg.dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="clinical-allergy" :loading="bg.busy" :disabled="bg.reason.trim().length < 10" @click="startBreakGlass">{{ t('breakGlass.confirm') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
  <VSnackbar :model-value="Boolean(snackbar)" timeout="4000" @update:model-value="snackbar = null">{{ snackbar }}</VSnackbar>
</template>
