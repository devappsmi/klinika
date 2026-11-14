<script setup lang="ts">
/**
 * "Needs attention" tile of the Home dashboard (Bento look): a coral tile that lists what waits for the
 * caller, one row per item with its count and a link to the worklist it comes from. Counts only, no names.
 * An empty list says so instead of vanishing, so a quiet day is a visible state too.
 */
defineProps<{ items: { key: string; count: number; label: string; to: string }[] }>();
const { t } = useI18n();
const { fmt } = useLocalization();
const n = (v: number) => fmt.value.number(v);
</script>

<template>
  <section class="attention" :aria-label="t('home.attention.title')" data-testid="home-attention">
    <h2 class="attention__title">{{ t('home.attention.title') }}</h2>
    <p v-if="!items.length" class="attention__none" data-testid="home-attention-none">{{ t('home.attention.none') }}</p>
    <ul v-else class="attention__list">
      <li v-for="a in items" :key="a.key" class="attention__row">
        <span class="attention__no" aria-hidden="true">{{ n(a.count) }}</span>
        <div class="attention__text">
          <span class="attention__label"><span class="attention__sr">{{ n(a.count) }} · </span>{{ a.label }}</span>
          <NuxtLink :to="a.to" class="attention__link" :aria-label="`${t('home.attention.open')}: ${a.label}`" :data-testid="`attention-${a.key}`">{{ t('home.attention.open') }}<VIcon icon="mdi-arrow-right" size="16" aria-hidden="true" /></NuxtLink>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.attention {
  box-sizing: border-box;
  padding: 26px 28px;
  border-radius: 28px;
  background: rgb(var(--v-theme-tone-red-surface));
  color: rgb(var(--v-theme-tone-red));
}
.attention__title {
  margin: 0 0 14px;
  font-size: 1.5rem;
  font-weight: 800;
  letter-spacing: -0.02em;
}
.attention__none {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
}
.attention__list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.attention__row {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 12px 14px;
  border-radius: 20px;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
.attention__no {
  display: grid;
  flex: none;
  place-items: center;
  min-width: 36px;
  height: 36px;
  padding: 0 8px;
  border-radius: 18px;
  background: rgb(var(--v-theme-on-highlight));
  color: rgb(var(--v-theme-highlight));
  font-size: 0.95rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}
.attention__text {
  min-width: 0;
}
.attention__label {
  display: block;
  font-size: 0.97rem;
  font-weight: 700;
}
.attention__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.attention__link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  color: rgb(var(--v-theme-tone-red));
  font-size: 0.87rem;
  font-weight: 800;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.attention__link:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
  border-radius: 4px;
}
</style>
