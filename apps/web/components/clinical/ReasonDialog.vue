<script setup lang="ts">
/** Asks for a reason before an action that is kept in the record (cancel, correction, override). */
const props = withDefaults(defineProps<{ title: string; label: string; body?: string; confirm: string; color?: string; minLength?: number; busy?: boolean; error?: string | null }>(), {
  body: '',
  color: 'primary',
  minLength: 1,
  busy: false,
  error: null,
});
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ confirm: [reason: string] }>();
const { t } = useI18n();
const reason = ref('');
watch(open, (v) => { if (v) reason.value = ''; });
const valid = computed(() => reason.value.trim().length >= props.minLength);
</script>

<template>
  <VDialog v-model="open" max-width="520">
    <VCard>
      <VCardTitle>{{ title }}</VCardTitle>
      <VCardText>
        <VAlert v-if="error" type="error" variant="tonal" class="mb-4" :text="error" />
        <p v-if="body" class="text-body-2 mb-4">{{ body }}</p>
        <VTextarea v-model="reason" :label="label" rows="3" auto-grow autofocus :counter="500" maxlength="500" />
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" @click="open = false">{{ t('actions.cancel') }}</VBtn>
        <VBtn :color="color" variant="flat" :disabled="!valid" :loading="busy" @click="emit('confirm', reason.trim())">{{ confirm }}</VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>
