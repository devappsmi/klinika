<script setup lang="ts">
const { t, locale, locales } = useI18n();
useHead({ titleTemplate: (title) => (title ? `${title} · ${t('app.name')}` : t('app.name')) });

// RTL is a layout concern decided per locale (`dir` in nuxt.config i18n.locales). No RTL
// locale ships yet, but the switch is wired so one can be added without touching layouts:
// <html dir> for the document, VLocaleProvider :rtl for every Vuetify component.
const dir = computed(() => ((locales.value as { code: string; dir?: string }[]).find((l) => l.code === locale.value)?.dir ?? 'ltr') as 'ltr' | 'rtl');
useHead({ htmlAttrs: { dir, lang: locale } });

// Load the clinic's formatting bundle once a session exists (FR-LOC-002).
const auth = useAuth();
const localization = useLocalization();
// Only once the account is past its setup gates (forced password change, MFA): before that
// the API refuses configuration reads by design.
const ready = computed(() => (auth.me.value && !auth.me.value.mustChangePassword && !auth.me.value.mfaEnrollmentRequired ? auth.me.value.userId : null));
watch(ready, (id) => { if (id) void localization.refresh(); }, { immediate: true });
</script>

<template>
  <VApp>
    <VLocaleProvider :rtl="dir === 'rtl'">
      <NuxtLayout>
        <NuxtPage />
      </NuxtLayout>
    </VLocaleProvider>
  </VApp>
</template>
