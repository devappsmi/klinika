<script setup lang="ts">
import { addressLine, type ClinicIdentity } from '~/composables/usePrint';
import type { DocumentHeader } from '~/composables/useDocumentTemplates';

/**
 * The clinic's letterhead on every printed document (FR-ADM-011): the logo and the lines the
 * clinic chose in Settings → Documents (name or legal name, address, phone, e-mail, facility
 * identifier, extra lines), with the document's own title and references on the right.
 */
const props = defineProps<{
  clinic: ClinicIdentity;
  site?: { name?: string; address: Record<string, string | null> | null; phone: string | null } | null;
  title: string;
  lines?: (string | null | undefined)[];
  header?: DocumentHeader | null;
}>();
const DEFAULT: DocumentHeader = { logo: null, useLegalName: true, address: true, phone: true, email: true, facilityIdentifier: true, extraText: '' };
// A header still loading (or partly filled in, as in the settings preview) falls back field by field.
const h = computed<DocumentHeader>(() => ({ ...DEFAULT, ...(props.header ?? {}) }));
const name = computed(() => (h.value.useLegalName ? props.clinic.legalName || props.clinic.name : props.clinic.name));
const address = computed(() => addressLine(props.site?.address) || addressLine(props.clinic.address));
const contact = computed(() => [h.value.phone ? (props.site?.phone ?? props.clinic.phone) : null, h.value.email ? props.clinic.email : null].filter(Boolean).join(' · '));
const extra = computed(() => String(h.value.extraText ?? '').split('\n').map((l) => l.trim()).filter(Boolean));
</script>

<template>
  <header class="d-flex justify-space-between ga-4 print-header" data-testid="print-header">
    <div class="d-flex ga-3">
      <img v-if="h.logo" :src="h.logo" alt="" class="print-logo" data-testid="print-logo" />
      <div>
        <h1>{{ name }}</h1>
        <div v-if="h.address && address" class="muted">{{ address }}</div>
        <div v-if="contact" class="muted">{{ contact }}</div>
        <div v-if="h.facilityIdentifier && clinic.facilityIdentifier" class="muted">{{ clinic.facilityIdentifierLabel ?? '' }} {{ clinic.facilityIdentifier }}</div>
        <div v-for="(l, i) in extra" :key="i" class="muted" data-testid="print-extra">{{ l }}</div>
      </div>
    </div>
    <div class="text-right">
      <div class="font-weight-bold">{{ title }}</div>
      <template v-for="(l, i) in lines ?? []" :key="i"><div v-if="l">{{ l }}</div></template>
      <slot />
    </div>
  </header>
  <div class="rule" />
</template>

<style scoped>
.print-logo {
  max-height: 56px;
  max-width: 140px;
  object-fit: contain;
}
</style>
