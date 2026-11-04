<script setup lang="ts">
import { minorToInput, parseMoney } from '~/composables/useBilling';

/** An amount typed in the clinic's format, held as integer minor units. */
const props = withDefaults(defineProps<{ currency: string; decimals: number; label: string; hint?: string; autofocus?: boolean; testid?: string }>(), { hint: '', autofocus: false, testid: undefined });
const model = defineModel<number | null>({ required: true });
const { t } = useI18n();
const { bundle } = useLocalization();
const text = ref(minorToInput(model.value, props.decimals, bundle.value.locale));
watch(model, (v) => {
  if (parseMoney(text.value, props.decimals, bundle.value.locale) !== v) text.value = minorToInput(v, props.decimals, bundle.value.locale);
});
const invalid = computed(() => text.value.trim() !== '' && parseMoney(text.value, props.decimals, bundle.value.locale) === null);
function onInput(v: string) {
  text.value = v;
  model.value = parseMoney(v, props.decimals, bundle.value.locale);
}
</script>

<template>
  <VTextField
    :model-value="text"
    :label="label"
    :hint="hint"
    :persistent-hint="Boolean(hint)"
    inputmode="decimal"
    :suffix="currency"
    :autofocus="autofocus"
    :error-messages="invalid ? t('billing.money.invalid', { n: decimals }) : undefined"
    :data-testid="testid"
    @update:model-value="onInput"
  />
</template>
