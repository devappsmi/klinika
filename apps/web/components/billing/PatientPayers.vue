<script setup lang="ts">
import type { Coverage, Payer } from '~/composables/useBilling';

/**
 * A patient's guarantors (FR-PAT-013): each enrolment with a payer — member id, plan, validity —
 * judged today. Registration and the cashier record and renew them; an enrolment is made
 * inactive, never deleted. Invoices take the one valid on the service date (UC-05).
 */
const props = defineProps<{ patientId: string }>();
const { t } = useI18n();
const auth = useAuth();
const { fmt } = useLocalization();
const describe = useBillingErrors();
const canEdit = computed(() => auth.can('patients.write') || auth.can('billing.invoice.create'));
const { data, refresh, error: loadError } = useApi<{ on: string; enrolments: Coverage[] }>(() => `/v1/patients/${props.patientId}/payers`);
const payers = ref<Payer[]>([]);
const day = (d: string | null) => (d ? fmt.value.date(`${d}T12:00:00Z`) : t('billing.payer.openEnded'));

const dialog = ref(false);
const editing = ref<Coverage | null>(null);
const form = reactive({ payerId: null as string | null, memberId: '', plan: '', validFrom: '', validTo: '', note: '', active: true });
const busy = ref(false);
const error = ref<string | null>(null);
async function open(c: Coverage | null) {
  editing.value = c;
  Object.assign(form, { payerId: c?.payerId ?? null, memberId: c?.memberId ?? '', plan: c?.plan ?? '', validFrom: c?.enrolmentFrom ?? data.value?.on ?? '', validTo: c?.enrolmentTo ?? '', note: c?.note ?? '', active: c?.active ?? true });
  error.value = null;
  dialog.value = true;
  if (!c && !payers.value.length) {
    try {
      payers.value = (await apiCall<{ payers: Payer[] }>('/v1/billing/payers')).payers;
    } catch (e) {
      error.value = describe(e);
    }
  }
}
async function save() {
  busy.value = true;
  error.value = null;
  try {
    const common = { memberId: form.memberId.trim(), plan: form.plan, validFrom: form.validFrom, validTo: form.validTo || null, note: form.note };
    if (editing.value) await apiCall(`/v1/patient-payers/${editing.value.patientPayerId}`, { method: 'PATCH', body: { ...common, active: form.active } });
    else await apiCall(`/v1/patients/${props.patientId}/payers`, { method: 'POST', body: { ...common, payerId: form.payerId } });
    dialog.value = false;
    await refresh();
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard data-testid="patient-payers">
    <VCardTitle class="d-flex align-center text-subtitle-1">
      {{ t('billing.payer.guarantors') }}
      <VSpacer />
      <VBtn v-if="canEdit" size="small" variant="text" prepend-icon="mdi-plus" data-testid="patient-payer-add" @click="open(null)">{{ t('billing.payer.enrol') }}</VBtn>
    </VCardTitle>
    <VCardText>
      <VAlert v-if="loadError" type="error" variant="tonal" density="compact" :text="describe(loadError)" />
      <p v-else-if="!data?.enrolments.length" class="text-body-2 text-medium-emphasis">{{ t('billing.payer.noGuarantors') }}</p>
      <VList v-else density="compact" lines="two">
        <VListItem v-for="c in data.enrolments" :key="c.patientPayerId" :data-testid="`patient-payer-${c.payerCode}`">
          <VListItemTitle>
            <span :class="{ 'text-disabled': !c.active }">{{ c.payerName }}</span>
            <VChip size="x-small" :color="c.valid ? 'success' : 'warning'" variant="tonal" class="ml-1">{{ c.valid ? t('billing.payer.validToday') : t(`billing.payer.problemsShort.${c.problem}`) }}</VChip>
          </VListItemTitle>
          <VListItemSubtitle>{{ t('billing.payer.member') }} {{ c.memberId }}<template v-if="c.plan"> · {{ c.plan }}</template> · {{ day(c.enrolmentFrom) }} – {{ day(c.enrolmentTo) }}</VListItemSubtitle>
          <template v-if="canEdit" #append><VBtn icon="mdi-pencil" size="small" variant="text" :title="t('actions.edit')" @click="open(c)" /></template>
        </VListItem>
      </VList>
    </VCardText>
  </VCard>

  <VDialog v-model="dialog" max-width="520">
    <VCard>
      <VCardTitle>{{ editing ? t('billing.payer.editEnrolment', { payer: editing.payerName }) : t('billing.payer.enrol') }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <VSelect v-if="!editing" v-model="form.payerId" :items="payers.map((p) => ({ value: p.id, title: p.name, subtitle: t(`billing.payer.kinds.${p.kind}`) }))" :label="t('billing.payer.payer')" variant="outlined" density="comfortable" data-testid="enrol-payer" />
        <VRow dense>
          <VCol cols="12" sm="6"><VTextField v-model="form.memberId" :label="t('billing.payer.memberId')" data-testid="enrol-member" /></VCol>
          <VCol cols="12" sm="6"><VTextField v-model="form.plan" :label="t('billing.payer.plan')" data-testid="enrol-plan" /></VCol>
          <VCol cols="6"><VTextField v-model="form.validFrom" type="date" :label="t('billing.price.from')" data-testid="enrol-from" /></VCol>
          <VCol cols="6"><VTextField v-model="form.validTo" type="date" :min="form.validFrom" :label="t('billing.payer.toOptional')" data-testid="enrol-to" /></VCol>
        </VRow>
        <VTextField v-model="form.note" :label="t('billing.price.note')" />
        <VSwitch v-if="editing" v-model="form.active" :label="t('billing.payer.enrolmentActive')" color="primary" density="compact" hide-details />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="dialog = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn color="primary" variant="flat" :disabled="(!editing && !form.payerId) || !form.memberId.trim() || !form.validFrom" :loading="busy" data-testid="enrol-save" @click="save">{{ t('actions.save') }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
