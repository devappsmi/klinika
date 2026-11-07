<script setup lang="ts">
/** Paper layout: no navigation, a print button that does not print itself. */
const { t } = useI18n();
const print = () => window.print();
</script>

<template>
  <VMain class="print-bg">
    <div class="no-print d-flex justify-end ga-2 pa-3">
      <VBtn variant="text" prepend-icon="mdi-arrow-left" @click="$router.back()">{{ t('actions.back') }}</VBtn>
      <VBtn color="primary" prepend-icon="mdi-printer" data-testid="print-button" @click="print">{{ t('clinical.print.print') }}</VBtn>
    </div>
    <!-- with-background: renders the wrapper element that carries `.sheet` and the light theme classes -->
    <VThemeProvider theme="light" with-background class="sheet">
      <slot />
    </VThemeProvider>
  </VMain>
</template>

<style>
.print-bg {
  background: rgb(var(--v-theme-background));
  min-height: 100vh;
}
.print-bg .sheet {
  background: #fff;
  color: #111;
  max-width: 210mm;
  margin: 0 auto 24px;
  padding: 16mm 14mm;
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.12);
  font-size: 11pt;
  line-height: 1.45;
}
.sheet h1 {
  font-size: 15pt;
  margin: 0;
}
.sheet h2 {
  font-size: 11.5pt;
  margin: 14px 0 4px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.sheet table {
  width: 100%;
  border-collapse: collapse;
}
.sheet td,
.sheet th {
  text-align: left;
  vertical-align: top;
  padding: 3px 6px 3px 0;
}
.sheet .muted {
  color: #555;
}
.sheet .rule {
  border-top: 1px solid #999;
  margin: 10px 0;
}
/* FR-ADM-011: the template's footer, and the paper the document is printed on. */
.sheet .print-footer {
  margin-top: 18px;
  padding-top: 6px;
  border-top: 1px solid #ccc;
  font-size: 9.5pt;
  color: #444;
  white-space: pre-wrap;
  text-align: center;
}
.paper-a5 .sheet {
  max-width: 148mm;
  padding: 10mm;
}
.paper-80mm .sheet {
  max-width: 80mm;
  padding: 4mm;
  font-size: 9pt;
}
.paper-80mm .sheet h1 {
  font-size: 11pt;
}
/* On a receipt roll the letterhead stacks, centred. */
.paper-80mm .print-header {
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.paper-80mm .print-header > div {
  flex-direction: column;
  align-items: center;
}
.paper-80mm .print-header .text-right {
  text-align: center !important;
}
@media print {
  .no-print {
    display: none !important;
  }
  .print-bg {
    background: #fff;
  }
  /* One class on purpose: .paper-a5 / .paper-80mm (two classes) must keep their paper width. */
  .sheet {
    box-shadow: none;
    margin: 0;
    padding: 0;
    max-width: none;
  }
  @page {
    size: A4;
    margin: 14mm;
  }
}
</style>
