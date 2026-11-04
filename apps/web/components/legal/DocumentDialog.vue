<script setup lang="ts">
/** Reads one ToS/DPA version in full (public endpoint) — shown before anyone accepts it. */
const props = defineProps<{ documentId: string | null }>();
const open = defineModel<boolean>({ default: false });
const { t, locale } = useI18n();

interface LegalText { id: string; kind: string; version: string; isDraft: boolean; title: string; body: string; locale: string; sha256: string; effectiveFrom: string }
const doc = ref<LegalText | null>(null);
const failed = ref(false);
watch(
  () => [open.value, props.documentId] as const,
  async ([isOpen, id]) => {
    if (!isOpen || !id) return;
    doc.value = null;
    failed.value = false;
    try {
      doc.value = await apiCall<LegalText>(`/v1/legal/documents/${id}`, { query: { locale: locale.value === 'pseudo' ? 'en' : locale.value } });
    } catch {
      failed.value = true;
    }
  },
  { immediate: true },
);
const paragraphs = computed(() => (doc.value?.body ?? '').split(/\n{2,}/));
</script>

<template>
  <VDialog v-model="open" max-width="760" scrollable>
    <VCard :title="doc?.title ?? t('legal.loading')" :subtitle="doc ? t('legal.versionLine', { version: doc.version }) : undefined">
      <VCardText style="max-height: 60vh">
        <VAlert v-if="failed" type="error" variant="tonal" :text="t('errors.generic')" />
        <VSkeletonLoader v-else-if="!doc" type="paragraph@3" />
        <template v-else>
          <VAlert v-if="doc.isDraft" type="warning" variant="tonal" density="compact" class="mb-4" :text="t('legal.draftNotice')" />
          <!-- Plain text only: legal bodies are rendered as paragraphs, never as HTML. -->
          <p v-for="(para, i) in paragraphs" :key="i" class="text-body-2 mb-3" style="white-space: pre-line">{{ para }}</p>
          <p class="text-caption text-medium-emphasis">{{ t('legal.fingerprint', { sha: doc.sha256.slice(0, 16) }) }}</p>
        </template>
      </VCardText>
      <VCardActions><VSpacer /><VBtn variant="text" @click="open = false">{{ t('actions.done') }}</VBtn></VCardActions>
    </VCard>
  </VDialog>
</template>
