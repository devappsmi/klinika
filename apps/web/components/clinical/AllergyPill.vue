<script setup lang="ts">
import type { Allergy, AllergyStatus } from '~/composables/useClinical';

/**
 * Patient Shell (Arah Design 02): the allergy pill sits in the patient header on every tab.
 * Three states, never conflated: allergies recorded · none known (asked) · never asked.
 * `status` undefined = this role may not see clinical content, so nothing is shown.
 */
const props = defineProps<{ status?: AllergyStatus; allergies?: Allergy[] }>();
const { t } = useI18n();
const active = computed(() => (props.allergies ?? []).filter((a) => !a.status || a.status === 'active'));
const severe = computed(() => active.value.some((a) => a.severity === 'severe'));
</script>

<template>
  <template v-if="status">
    <VChip v-if="active.length" color="clinical-allergy" variant="flat" prepend-icon="mdi-alert-octagon" class="font-weight-medium" data-testid="allergy-pill">
      {{ t(severe ? 'clinical.allergy.pillSevere' : 'clinical.allergy.pill', { list: active.map((a) => a.substance).join(', ') }) }}
    </VChip>
    <VChip v-else-if="status === 'no_known'" color="success" variant="tonal" prepend-icon="mdi-check-circle-outline" data-testid="allergy-pill">{{ t('clinical.allergy.noneKnown') }}</VChip>
    <VChip v-else-if="status === 'recorded'" color="secondary" variant="tonal" prepend-icon="mdi-check-circle-outline" data-testid="allergy-pill">{{ t('clinical.allergy.noneActive') }}</VChip>
    <VChip v-else color="clinical-alert" variant="tonal" prepend-icon="mdi-help-circle-outline" data-testid="allergy-pill">{{ t('clinical.allergy.notRecorded') }}</VChip>
  </template>
</template>
