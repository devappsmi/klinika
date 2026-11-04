<script setup lang="ts">
import type { Practitioner } from '~/composables/useClinical';

/**
 * Practitioner registry (FR-ADM-010, minimal): profession and licence, used by licence
 * enforcement (BR-022). Licences are optional while enforcement is off (the default): a
 * missing licence is then shown as plain information, not as a problem.
 */
const { t } = useI18n();
useHead({ title: t('nav.practitioners') });
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
const canManage = computed(() => auth.can('users.manage'));
const { data: rows, refresh } = useApi<Practitioner[]>('/v1/practitioners');

const PROFESSIONS = ['physician', 'nurse', 'midwife', 'dentist', 'pharmacist', 'clinical_officer', 'other'] as const;
const editing = ref<Practitioner | null>(null);
const form = reactive({ profession: 'physician' as (typeof PROFESSIONS)[number], licenseNumber: '', licenseIssuer: '', licenseExpiresOn: '' });
const busy = ref(false);
const error = ref<string | null>(null);
function open(p: Practitioner) {
  editing.value = p;
  Object.assign(form, { profession: (p.profession as (typeof PROFESSIONS)[number]) ?? 'physician', licenseNumber: p.licenseNumber ?? '', licenseIssuer: p.licenseIssuer ?? '', licenseExpiresOn: p.licenseExpiresOn ?? '' });
  error.value = null;
}
async function save() {
  if (!editing.value) return;
  busy.value = true;
  error.value = null;
  try {
    await apiCall(`/v1/practitioners/${editing.value.userId}`, { method: 'PUT', body: { profession: form.profession, licenseNumber: form.licenseNumber || null, licenseIssuer: form.licenseIssuer || null, licenseExpiresOn: form.licenseExpiresOn || null } });
    editing.value = null;
    await refresh();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
const today = new Date().toISOString().slice(0, 10);
const licenceState = (p: Practitioner) => (!p.licenseNumber ? 'missing' : p.licenseExpiresOn && p.licenseExpiresOn < today ? 'expired' : 'ok');
// Enforcement (Regulatory settings) decides how loud a missing or expired licence is. A user who
// cannot read configuration gets the cautious look (as if enforcement were on).
const canReadConfig = computed(() => auth.can('config.read') || auth.can('config.manage'));
const { data: config, execute: loadConfig } = useApi<{ key: string; value: unknown }[]>('/v1/config', { immediate: false });
watch(canReadConfig, (v) => { if (v) void loadConfig(); }, { immediate: true });
const enforcement = computed(() => (config.value?.find((e) => e.key === 'regulatory.practitioner_license_enforcement')?.value as 'off' | 'warn' | 'block' | undefined) ?? null);
const stateColor = computed(() =>
  enforcement.value === 'off'
    ? ({ missing: undefined, expired: 'warning', ok: 'success' } as const)
    : ({ missing: 'clinical-alert', expired: 'error', ok: 'success' } as const),
);
const stateLabel = (p: Practitioner) => (licenceState(p) === 'missing' && enforcement.value === 'off' ? 'clinical.practitioner.licence.optional' : `clinical.practitioner.licence.${licenceState(p)}`);
</script>

<template>
  <div class="d-flex align-center mb-4">
    <h1 class="text-h5">{{ t('nav.practitioners') }}</h1>
  </div>
  <p class="text-body-2 text-medium-emphasis mb-4">{{ t('clinical.practitioner.intro') }}</p>
  <VCard>
    <VList v-if="rows?.length" lines="two">
      <VListItem v-for="p in rows" :key="p.userId">
        <VListItemTitle>
          <span class="font-weight-medium">{{ p.displayName }}</span>
          <VChip v-if="p.profession" size="x-small" variant="outlined" class="ml-2">{{ t(`clinical.practitioner.professions.${p.profession}`) }}</VChip>
          <VChip size="x-small" :color="stateColor[licenceState(p)]" variant="tonal" class="ml-1" :data-testid="`licence-${p.userId}`">{{ t(stateLabel(p)) }}</VChip>
        </VListItemTitle>
        <VListItemSubtitle>{{ [p.licenseNumber, p.licenseIssuer, p.licenseExpiresOn ? t('clinical.practitioner.expires', { date: fmt.date(`${p.licenseExpiresOn}T12:00:00Z`) }) : null].filter(Boolean).join(' · ') }}</VListItemSubtitle>
        <template v-if="canManage" #append><VBtn size="small" variant="tonal" prepend-icon="mdi-card-account-details-outline" @click="open(p)">{{ t('clinical.practitioner.editLicence') }}</VBtn></template>
      </VListItem>
    </VList>
    <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('clinical.practitioner.empty') }}</VCardText>
  </VCard>

  <VDialog :model-value="Boolean(editing)" max-width="520" @update:model-value="(v) => { if (!v) editing = null; }">
    <VCard v-if="editing">
      <VCardTitle>{{ editing.displayName }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VSelect v-model="form.profession" :items="PROFESSIONS.map((p) => ({ value: p, title: t(`clinical.practitioner.professions.${p}`) }))" :label="t('clinical.practitioner.profession')" variant="outlined" density="comfortable" class="mb-2" />
        <VTextField v-model="form.licenseNumber" :label="t('clinical.practitioner.licenseNumber')" class="mb-2" />
        <VTextField v-model="form.licenseIssuer" :label="t('clinical.practitioner.licenseIssuer')" class="mb-2" />
        <VTextField v-model="form.licenseExpiresOn" type="date" :label="t('clinical.practitioner.licenseExpiresOn')" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="editing = null">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :loading="busy" @click="save">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
