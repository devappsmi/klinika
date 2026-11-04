<script setup lang="ts">
import type { HistoryRow } from '~/composables/useConfig';
import { configValueText } from '~/utils/config-value';

const props = defineProps<{ configKey: string; rows: HistoryRow[] | null; loading: boolean }>();
const open = defineModel<boolean>({ default: false });
const { t } = useI18n();
const { fmt } = useLocalization();
const render = (v: unknown) => configValueText(v, 2000);
function state(r: HistoryRow): 'scheduled' | 'current' | 'past' {
  const now = Date.now() + 60_000; // tolerate clock skew between browser and server
  if (new Date(r.effectiveFrom).getTime() > now) return 'scheduled';
  if (!r.effectiveTo || new Date(r.effectiveTo).getTime() > Date.now()) return 'current';
  return 'past';
}
</script>

<template>
  <VDialog v-model="open" max-width="760">
    <VCard :title="t('config.historyTitle', { key: props.configKey })">
      <VCardText>
        <VSkeletonLoader v-if="loading" type="table-row@3" />
        <p v-else-if="!rows?.length" class="text-body-2 text-medium-emphasis">{{ t('config.historyEmpty') }}</p>
        <VTable v-else density="compact">
          <thead>
            <tr>
              <th>{{ t('config.historyFrom') }}</th>
              <th>{{ t('config.historyTo') }}</th>
              <th>{{ t('config.value') }}</th>
              <th>{{ t('config.note') }}</th>
              <th>{{ t('config.changedAt') }}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id">
              <td>{{ fmt.dateTime(r.effectiveFrom) }}</td>
              <td>{{ r.effectiveTo ? fmt.dateTime(r.effectiveTo) : '—' }}</td>
              <td><code>{{ render(r.value) }}</code></td>
              <td class="text-caption">{{ r.note ?? '' }}</td>
              <td class="text-caption">{{ fmt.dateTime(r.createdAt) }}</td>
              <td><VChip size="x-small" :color="state(r) === 'current' ? 'success' : state(r) === 'scheduled' ? 'info' : undefined" variant="tonal">{{ t(`config.state.${state(r)}`) }}</VChip></td>
            </tr>
          </tbody>
        </VTable>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="open = false">{{ t('actions.done') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
</template>
