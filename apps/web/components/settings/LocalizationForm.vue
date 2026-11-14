<script setup lang="ts">
import type { ApiError } from '~/composables/useApi';
import { makeFormatters, type LocalizationBundle } from '~/composables/useLocalization';
import type { HistoryRow } from '~/composables/useConfig';

/**
 * Localization parameters (FR-LOC-002) with live preview. Used by /settings/localization and,
 * `embedded`, by the setup wizard step 3 — there it applies to organization defaults, now.
 */
const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false });
const emit = defineEmits<{ saved: [count: number] }>();
const { t } = useI18n();
const auth = useAuth();
const canManage = computed(() => auth.can('config.manage'));

interface Site { id: string; code: string; name: string; isDefault: boolean; status: string }
const { data: sites } = useApi<Site[]>('/v1/sites');
const siteId = ref<string | null>(null); // null = organization defaults
const cfg = useConfig(siteId);
const loc = useLocalization();

// Draft = what the admin is editing; preview renders the draft live (ticket hpg AC-1).
const draft = reactive<LocalizationBundle>({ ...loc.bundle.value });
watch(cfg.data, (d) => {
  if (!d) return;
  const v = (k: string) => cfg.byKey.value[`localization.${k}`]?.value;
  Object.assign(draft, {
    locale: v('locale'), currency: v('currency'), timezone: v('timezone'), dateStyle: v('date_style'), hourCycle: v('hour_cycle'),
    firstDayOfWeek: v('first_day_of_week'), unitSystem: v('unit_system'), temperatureUnit: v('temperature_unit'),
    currencyDecimals: (v('currency_decimals') as number | null) ?? cldrDecimals(v('currency') as string),
  });
}, { immediate: true });

function cldrDecimals(c: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency: c }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}
const preview = computed(() => {
  try { return makeFormatters(draft); } catch { return null; }
});
const sample = { when: new Date('2026-03-07T14:05:00Z'), amount: 1234567.891, weight: 72.4, height: 168, temp: 37.8 };

const timezones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['UTC', 'Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'];
const currencies = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('currency') ?? ['USD', 'IDR', 'EUR'];
const localeSuggestions = ['en-US', 'en-GB', 'id-ID', 'ms-MY', 'th-TH', 'vi-VN', 'fil-PH', 'hi-IN', 'ar-EG', 'fr-FR', 'es-MX', 'pt-BR', 'de-DE', 'ja-JP', 'zh-CN'];

const effectiveFrom = ref<Date | null>(null);
const note = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const savedCount = ref<number | null>(null);

const keyMap: Record<keyof LocalizationBundle, string> = {
  locale: 'localization.locale', currency: 'localization.currency', currencyDecimals: 'localization.currency_decimals', timezone: 'localization.timezone',
  dateStyle: 'localization.date_style', hourCycle: 'localization.hour_cycle', firstDayOfWeek: 'localization.first_day_of_week', unitSystem: 'localization.unit_system', temperatureUnit: 'localization.temperature_unit',
};
const siteScopedKeys = computed(() => new Set((cfg.data.value ?? []).filter((e) => e.scope === 'site').map((e) => e.key)));

function changed(): (keyof LocalizationBundle)[] {
  return (Object.keys(keyMap) as (keyof LocalizationBundle)[]).filter((k) => {
    const cur = cfg.byKey.value[keyMap[k]]?.value;
    const next = k === 'currencyDecimals' ? (draft.currencyDecimals === cldrDecimals(draft.currency) ? (cur ?? null) : draft.currencyDecimals) : draft[k];
    return JSON.stringify(cur ?? null) !== JSON.stringify(next ?? null);
  });
}

async function save(): Promise<boolean> {
  busy.value = true;
  error.value = null;
  savedCount.value = null;
  try {
    const keys = changed();
    for (const k of keys) {
      if (siteId.value && !siteScopedKeys.value.has(keyMap[k])) continue; // org-only key while viewing a site: skip silently, UI disables it
      const value = k === 'currencyDecimals' ? draft.currencyDecimals : draft[k];
      await cfg.set(keyMap[k], value, { effectiveFrom: effectiveFrom.value, note: note.value, siteScoped: Boolean(siteId.value) });
    }
    savedCount.value = keys.length;
    await loc.refresh();
    emit('saved', keys.length);
    return true;
  } catch (e) {
    error.value = cfg.describeError(e as ApiError, t);
    return false;
  } finally {
    busy.value = false;
  }
}

const pendingCount = computed(() => changed().length);
defineExpose({ save, pendingCount, busy });

const historyOpen = ref(false);
const historyKey = ref('');
const historyRows = ref<HistoryRow[] | null>(null);
const historyLoading = ref(false);
async function openHistory(key: string) {
  historyKey.value = key;
  historyOpen.value = true;
  historyLoading.value = true;
  historyRows.value = await cfg.history(key, Boolean(siteId.value) && siteScopedKeys.value.has(key));
  historyLoading.value = false;
}
</script>

<template>
  <div>
  <div v-if="!props.embedded" class="d-flex align-center mb-4 flex-wrap ga-3">
    <h1 class="text-h5">{{ t('nav.localization') }}</h1>
    <VSpacer />
    <VSelect v-model="siteId" :items="[{ title: t('config.orgDefaults'), value: null }, ...(sites ?? []).map((s) => ({ title: `${s.name} (${s.code})`, value: s.id }))]" :label="t('config.scopeLabel')" density="compact" hide-details style="max-width: 320px" />
  </div>
  <VAlert v-if="siteId" type="info" variant="tonal" density="compact" class="mb-4" :text="t('config.siteScopeNotice')" />
  <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
  <VAlert v-if="savedCount !== null" type="success" variant="tonal" class="mb-4" :text="savedCount ? t('config.saved', { n: savedCount }, savedCount) : t('config.nothingChanged')" />

  <VRow>
    <VCol cols="12" md="7">
      <ConfigParamCard :entry="cfg.byKey.value['localization.locale']" :title="t('config.loc.locale.title')" :consequence="t('config.loc.locale.why')" :can-manage="canManage" @history="openHistory('localization.locale')" @cancel-scheduled="cfg.cancelScheduled">
        <VCombobox v-model="draft.locale" :items="localeSuggestions" :label="t('config.loc.locale.label')" density="compact" :disabled="!canManage" />
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['localization.timezone']" :title="t('config.loc.timezone.title')" :consequence="t('config.loc.timezone.why')" :can-manage="canManage" @history="openHistory('localization.timezone')" @cancel-scheduled="cfg.cancelScheduled">
        <VAutocomplete v-model="draft.timezone" :items="timezones" :label="t('config.loc.timezone.label')" density="compact" :disabled="!canManage" />
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['localization.currency']" :title="t('config.loc.currency.title')" :consequence="t('config.loc.currency.why')" :can-manage="canManage" @history="openHistory('localization.currency')" @cancel-scheduled="cfg.cancelScheduled">
        <VRow dense>
          <VCol cols="7"><VAutocomplete v-model="draft.currency" :items="currencies" :label="t('config.loc.currency.label')" density="compact" :disabled="!canManage || Boolean(siteId)" @update:model-value="(c) => (draft.currencyDecimals = cldrDecimals(c))" /></VCol>
          <VCol cols="5"><VSelect v-model="draft.currencyDecimals" :items="[0, 1, 2, 3]" :label="t('config.loc.currency.decimals')" density="compact" :hint="t('config.loc.currency.decimalsHint', { n: cldrDecimals(draft.currency) })" persistent-hint :disabled="!canManage || Boolean(siteId)" /></VCol>
        </VRow>
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['localization.date_style']" :title="t('config.loc.formats.title')" :consequence="t('config.loc.formats.why')" :can-manage="canManage" @history="openHistory('localization.date_style')" @cancel-scheduled="cfg.cancelScheduled">
        <VRow dense>
          <VCol cols="12" sm="4"><VSelect v-model="draft.dateStyle" :items="[{ title: t('config.loc.formats.short'), value: 'short' }, { title: t('config.loc.formats.medium'), value: 'medium' }, { title: t('config.loc.formats.long'), value: 'long' }]" :label="t('config.loc.formats.dateStyle')" density="compact" :disabled="!canManage" /></VCol>
          <VCol cols="12" sm="4"><VSelect v-model="draft.hourCycle" :items="[{ title: t('config.loc.formats.fromLocale'), value: 'locale' }, { title: '12h', value: 'h12' }, { title: '24h', value: 'h23' }]" :label="t('config.loc.formats.hourCycle')" density="compact" :disabled="!canManage" /></VCol>
          <VCol cols="12" sm="4"><VSelect v-model="draft.firstDayOfWeek" :items="[{ title: t('config.loc.formats.fromLocale'), value: 'locale' }, { title: t('config.loc.formats.monday'), value: 'monday' }, { title: t('config.loc.formats.sunday'), value: 'sunday' }, { title: t('config.loc.formats.saturday'), value: 'saturday' }]" :label="t('config.loc.formats.firstDay')" density="compact" :disabled="!canManage" /></VCol>
        </VRow>
      </ConfigParamCard>

      <ConfigParamCard :entry="cfg.byKey.value['localization.unit_system']" :title="t('config.loc.units.title')" :consequence="t('config.loc.units.why')" :can-manage="canManage" @history="openHistory('localization.unit_system')" @cancel-scheduled="cfg.cancelScheduled">
        <VRow dense>
          <VCol cols="6"><VSelect v-model="draft.unitSystem" :items="[{ title: t('config.loc.units.metric'), value: 'metric' }, { title: t('config.loc.units.imperial'), value: 'imperial' }]" :label="t('config.loc.units.system')" density="compact" :disabled="!canManage || Boolean(siteId)" /></VCol>
          <VCol cols="6"><VSelect v-model="draft.temperatureUnit" :items="[{ title: '°C', value: 'C' }, { title: '°F', value: 'F' }]" :label="t('config.loc.units.temperature')" density="compact" :disabled="!canManage || Boolean(siteId)" /></VCol>
        </VRow>
      </ConfigParamCard>

      <VCard v-if="canManage && !props.embedded" variant="tonal" class="mb-4">
        <VCardText>
          <ConfigEffectiveFromField v-model="effectiveFrom" />
          <VTextField v-model="note" :label="t('config.note')" :hint="t('config.noteHint')" persistent-hint density="compact" class="mt-3" />
        </VCardText>
        <VCardActions><VSpacer /><VBtn color="primary" :loading="busy" :disabled="changed().length === 0" @click="save">{{ effectiveFrom ? t('config.scheduleBtn') : t('actions.save') }}</VBtn></VCardActions>
      </VCard>
    </VCol>

    <VCol cols="12" md="5">
      <VCard class="position-sticky" style="top: calc(var(--ucms-bar-h) + 16px)">
        <VCardTitle>{{ t('config.preview.title') }}</VCardTitle>
        <VCardSubtitle class="text-wrap">{{ t('config.preview.subtitle') }}</VCardSubtitle>
        <VCardText v-if="preview">
          <VList density="compact" lines="two">
            <VListItem :title="t('config.preview.date')" :subtitle="preview.date(sample.when)" />
            <VListItem :title="t('config.preview.dateTime')" :subtitle="preview.dateTime(sample.when)" />
            <VListItem :title="t('config.preview.number')" :subtitle="preview.number(sample.amount)" />
            <VListItem :title="t('config.preview.money')" :subtitle="preview.money(sample.amount)" />
            <VListItem :title="t('config.preview.weight')" :subtitle="preview.weight(sample.weight)" />
            <VListItem :title="t('config.preview.height')" :subtitle="preview.height(sample.height)" />
            <VListItem :title="t('config.preview.temperature')" :subtitle="preview.temperature(sample.temp)" />
          </VList>
        </VCardText>
        <VCardText v-else><VAlert type="warning" variant="tonal" density="compact" :text="t('config.preview.invalid')" /></VCardText>
      </VCard>
    </VCol>
  </VRow>

  <ConfigHistoryDialog v-model="historyOpen" :config-key="historyKey" :rows="historyRows" :loading="historyLoading" />
  </div>
</template>
