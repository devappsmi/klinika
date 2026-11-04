<script setup lang="ts">
import type { Allergy, AllergyStatus } from '~/composables/useClinical';

/**
 * Allergy acknowledgement gate (Arah Design §3, taken from direction 03): the consultation
 * stays locked until the clinician confirms they have seen the allergies — or recorded the
 * patient's answer when nobody has asked yet. A pill can be overlooked; a gate cannot.
 */
const props = defineProps<{ encounterId: string; patientId: string; status: AllergyStatus; allergies: Allergy[] }>();
const emit = defineEmits<{ acknowledged: []; changed: [] }>();
const { t } = useI18n();
const describe = useClinicalErrors();
const busy = ref(false);
const error = ref<string | null>(null);

async function acknowledge() {
  busy.value = true;
  error.value = null;
  try {
    await apiCall(`/v1/encounters/${props.encounterId}/allergies-reviewed`, { method: 'POST' });
    emit('acknowledged');
  } catch (e) {
    error.value = describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VCard class="allergy-gate mb-4" border="error md" data-testid="allergy-gate">
    <VCardItem>
      <template #prepend><VIcon icon="mdi-alert-octagon" color="clinical-allergy" size="32" /></template>
      <VCardTitle>{{ t('clinical.gate.title') }}</VCardTitle>
      <VCardSubtitle class="text-wrap">{{ t('clinical.gate.subtitle') }}</VCardSubtitle>
    </VCardItem>
    <VCardText>
      <VAlert v-if="error" type="error" variant="tonal" class="mb-3" :text="error" />
      <VAlert v-if="status === 'unknown'" type="warning" variant="tonal" class="mb-3" :text="t('clinical.gate.neverAsked')" />
      <VAlert v-else-if="status === 'no_known'" type="success" variant="tonal" class="mb-3" :text="t('clinical.gate.noneKnown')" />
      <ClinicalAllergyList :patient-id="patientId" compact @changed="emit('changed')" />
    </VCardText>
    <VCardActions>
      <VSpacer />
      <!-- Unknown stays possible (an unconscious patient cannot answer); prescribing then asks for a reason. -->
      <VBtn v-if="status === 'unknown'" color="clinical-alert" variant="flat" :loading="busy" prepend-icon="mdi-help-circle-outline" data-testid="allergy-acknowledge" @click="acknowledge">{{ t('clinical.gate.acknowledgeUnknown') }}</VBtn>
      <VBtn v-else color="clinical-allergy" variant="flat" :loading="busy" prepend-icon="mdi-check" data-testid="allergy-acknowledge" @click="acknowledge">{{ t('clinical.gate.acknowledge') }}</VBtn>
    </VCardActions>
  </VCard>
</template>

<style scoped>
.allergy-gate {
  background: rgb(var(--v-theme-clinical-allergy-surface));
}
</style>
