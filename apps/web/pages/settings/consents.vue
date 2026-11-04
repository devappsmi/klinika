<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import { CONSENT_KINDS, type ConsentFormFull, type ConsentForms, type ConsentKind } from '~/composables/useConsents';

/**
 * Consent forms (FR-PAT-008): the clinic's own text for each kind of consent — treatment, use
 * of health data, being contacted. A form is never edited: a change is a new version, and
 * patients who agreed to an earlier one are flagged to be asked again. Which consents every
 * patient should have is configuration (effective-dated, audited).
 */
const { t } = useI18n();
useHead({ title: t('nav.consents') });
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
const canManage = computed(() => auth.can('config.manage'));
const { data, refresh, error: loadError } = useApi<ConsentForms>('/v1/consent-forms');
const cfg = useConfig(ref(null));

const required = ref<ConsentKind[]>([]);
watch(() => data.value?.required, (r) => { if (r) required.value = [...r]; }, { immediate: true });
const requiredChanged = computed(() => JSON.stringify([...required.value].sort()) !== JSON.stringify([...(data.value?.required ?? [])].sort()));
const savingRequired = ref(false);
const error = ref<string | null>(null);
async function saveRequired() {
  savingRequired.value = true;
  error.value = null;
  try {
    await cfg.set('patients.required_consents', CONSENT_KINDS.filter((k) => required.value.includes(k)));
    await refresh();
  } catch (e) {
    error.value = cfg.describeError(e as ApiError, t);
  } finally {
    savingRequired.value = false;
  }
}

// ---- a new version ------------------------------------------------------------------------
const dialog = ref(false);
const draft = reactive({ kind: 'treatment' as ConsentKind, title: '', body: '' });
const busy = ref(false);
async function newVersion(kind: ConsentKind) {
  const current = data.value?.kinds.find((k) => k.kind === kind)?.current;
  let base = { title: t(`consent.suggested.${kind}.title`), body: t(`consent.suggested.${kind}.body`) };
  error.value = null;
  if (current) {
    try {
      const f = await apiCall<ConsentFormFull>(`/v1/consent-forms/${current.id}`);
      base = { title: f.title, body: f.body };
    } catch (e) {
      error.value = describe(e);
      return;
    }
  }
  Object.assign(draft, { kind, ...base });
  dialog.value = true;
}
async function saveVersion() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall('/v1/consent-forms', { method: 'POST', body: { kind: draft.kind, title: draft.title, body: draft.body } });
    dialog.value = false;
    await refresh();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}

// ---- reading a version ----------------------------------------------------------------------
const viewing = ref<ConsentFormFull | null>(null);
async function view(id: string) {
  try {
    viewing.value = await apiCall<ConsentFormFull>(`/v1/consent-forms/${id}`);
  } catch (e) {
    error.value = describe(e);
  }
}
</script>

<template>
  <h1 class="text-h5 mb-1">{{ t('nav.consents') }}</h1>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('consent.settingsIntro') }}</p>
  <VAlert v-if="loadError" type="error" variant="tonal" :text="describe(loadError)" />
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" closable :text="error" @click:close="error = null" />

  <template v-if="data">
    <VCard class="mb-4" data-testid="consent-required">
      <VCardTitle class="text-subtitle-1">{{ t('consent.requiredTitle') }}</VCardTitle>
      <VCardText>
        <p class="text-body-2 text-medium-emphasis mb-2">{{ t('consent.requiredExplain') }}</p>
        <div class="d-flex flex-wrap ga-4 align-center">
          <VCheckbox v-for="k in CONSENT_KINDS" :key="k" v-model="required" :value="k" :label="t(`consent.kinds.${k}`)" :disabled="!canManage" density="compact" hide-details :data-testid="`consent-required-${k}`" />
          <VSpacer />
          <VBtn v-if="canManage" color="primary" variant="flat" :disabled="!requiredChanged" :loading="savingRequired" data-testid="consent-required-save" @click="saveRequired">{{ t('actions.save') }}</VBtn>
        </div>
      </VCardText>
    </VCard>

    <VRow>
      <VCol v-for="k in data.kinds" :key="k.kind" cols="12" md="4">
        <VCard class="h-100" :data-testid="`consent-kind-${k.kind}`">
          <VCardTitle class="d-flex align-center text-subtitle-1">
            {{ t(`consent.kinds.${k.kind}`) }}
            <VChip v-if="k.required" size="x-small" class="ml-2" variant="tonal" color="primary">{{ t('consent.requiredShort') }}</VChip>
          </VCardTitle>
          <VCardText>
            <p class="text-body-2 text-medium-emphasis mb-2">{{ t(`consent.kindExplain.${k.kind}`) }}</p>
            <VAlert v-if="!k.current" type="warning" variant="tonal" density="compact" :text="t('consent.noFormYet')" />
            <VList v-else density="compact">
              <VListItem v-for="v in k.versions" :key="v.id" :title="v.title" :subtitle="`${t('consent.formVersion', { version: v.version })} · ${fmt.dateTime(v.createdAt)}${v.createdByName ? ` · ${v.createdByName}` : ''}`" @click="view(v.id)">
                <template #append><VChip v-if="v.id === k.current.id" size="x-small" color="success" variant="tonal">{{ t('consent.inForce') }}</VChip></template>
              </VListItem>
            </VList>
          </VCardText>
          <VCardActions v-if="canManage">
            <VBtn variant="tonal" color="primary" prepend-icon="mdi-file-document-edit-outline" :data-testid="`consent-new-${k.kind}`" @click="newVersion(k.kind)">{{ k.current ? t('consent.newVersion') : t('consent.writeForm') }}</VBtn>
          </VCardActions>
        </VCard>
      </VCol>
    </VRow>
  </template>

  <VDialog v-model="dialog" max-width="760" scrollable>
    <VCard data-testid="consent-form-dialog">
      <VCardTitle>{{ t('consent.newVersionTitle', { kind: t(`consent.kinds.${draft.kind}`) }) }}</VCardTitle>
      <VCardText>
        <VAlert type="info" variant="tonal" density="compact" class="mb-4" :text="t('consent.versionNote')" />
        <VTextField v-model="draft.title" :label="t('consent.formTitle')" counter="200" data-testid="consent-form-title" />
        <VTextarea v-model="draft.body" :label="t('consent.formBody')" rows="12" auto-grow counter="20000" data-testid="consent-form-body" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="!draft.title.trim() || !draft.body.trim()" :loading="busy" data-testid="consent-form-save" @click="saveVersion">{{ t('consent.publish') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>

  <VDialog :model-value="!!viewing" max-width="760" scrollable @update:model-value="(v) => { if (!v) viewing = null; }">
    <VCard v-if="viewing">
      <VCardTitle>{{ viewing.title }}</VCardTitle>
      <VCardSubtitle>{{ t(`consent.kinds.${viewing.kind}`) }} · {{ t('consent.formVersion', { version: viewing.version }) }}</VCardSubtitle>
      <VCardText class="consent-body">{{ viewing.body }}</VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="viewing = null">{{ t('actions.close') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
</template>

<style scoped>
.consent-body {
  white-space: pre-wrap;
}
</style>
