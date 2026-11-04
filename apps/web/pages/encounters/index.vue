<script setup lang="ts">
import { ENCOUNTER_STATUS_COLOR, type EncounterStatus } from '~/composables/useClinical';

/** Practitioner worklist: consultations still open (draft triage or in progress). */
const { t } = useI18n();
useHead({ title: t('nav.encounters') });
const { fmt } = useLocalization();
const mine = ref(true);
interface Row { id: string; status: EncounterStatus; startedAt: string; mrn: string; patientName: string; practitionerName: string; queueLabel: string | null }
const { data: rows, pending, refresh } = useApi<Row[]>('/v1/encounters', { query: computed(() => ({ mine: String(mine.value) })) });
</script>

<template>
  <div class="d-flex align-center flex-wrap ga-3 mb-4">
    <h1 class="text-h5">{{ t('nav.encounters') }}</h1>
    <VSpacer />
    <VSwitch v-model="mine" :label="t('clinical.encounter.onlyMine')" color="primary" hide-details density="compact" />
    <VBtn icon="mdi-refresh" variant="text" :loading="pending" :title="t('actions.refresh')" @click="refresh()" />
  </div>
  <VCard>
    <VList v-if="rows?.length" lines="two">
      <VListItem v-for="r in rows" :key="r.id" :to="`/encounters/${r.id}`">
        <template #prepend>
          <VAvatar v-if="r.queueLabel" color="clinical-queue-inservice" variant="tonal" rounded="lg" class="mr-2"><span class="font-weight-bold">{{ r.queueLabel }}</span></VAvatar>
          <VAvatar v-else color="secondary" variant="tonal" rounded="lg" class="mr-2"><VIcon icon="mdi-stethoscope" /></VAvatar>
        </template>
        <VListItemTitle>
          <span class="font-weight-medium">{{ r.patientName }}</span> <span class="text-medium-emphasis text-body-2">{{ r.mrn }}</span>
          <VChip size="x-small" :color="ENCOUNTER_STATUS_COLOR[r.status]" variant="flat" class="ml-2">{{ t(`clinical.encounter.status.${r.status}`) }}</VChip>
        </VListItemTitle>
        <VListItemSubtitle>{{ fmt.dateTime(r.startedAt) }} · {{ r.practitionerName }}</VListItemSubtitle>
      </VListItem>
    </VList>
    <VCardText v-else class="text-body-2 text-medium-emphasis">{{ t('clinical.encounter.noneOpen') }}</VCardText>
  </VCard>
</template>
