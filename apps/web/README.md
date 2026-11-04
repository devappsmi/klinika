# @ucms/web

Nuxt 4 + Vuetify 4 single-page app (ADR-002). `ssr: false` — the API is NestJS (OD-19).

```bash
pnpm dev:web          # http://localhost:3000 (expects the API on :3001)
pnpm --filter @ucms/web test    # pseudo-locale + no-hardcoded-strings checks (G-7)
pnpm --filter @ucms/web build
```

## What is here

| Path | Purpose |
|---|---|
| `nuxt.config.ts` | SPA, Vuetify via `vite-plugin-vuetify`, `@nuxtjs/i18n` (en + pseudo), `@vite-pwa/nuxt` shell |
| `theme/ucms-theme.ts` | UCMS palette (primary `#11726A`) + 12 clinical tokens; library-agnostic names |
| `plugins/vuetify.ts` | Vuetify instance, MDI icons, component defaults |
| `layouts/default.vue` | Placeholder shell with an 84px rail (Sneat's collapsed width) until Sneat lands |
| `composables/useApi.ts` | `useFetch`/`$fetch` → NestJS API with cookie + CSRF header, normalises `{code,message}` errors, 401 → login |
| `composables/useAuth.ts` | session state from `/v1/auth/me`, login/MFA/logout, `can(permission)`, setup redirects |
| `middleware/auth.global.ts` | every route outside `/auth`, `/signup`, `/platform` needs a session; forced password change → MFA enrolment → pending ToS/DPA (acceptors only) come first; a clinic in setup lands on `/setup` |
| `pages/auth/*` | login (+MFA step), change-password, mfa-setup (QR), forgot/reset password |
| `pages/settings/users.vue`, `roles.vue`, `audit.vue` | user & role administration, audit viewer slice |
| `pages/account.vue` | own sessions, MFA, break-glass activation |
| `pages/settings/organization.vue`, `localization.vue`, `regulatory.vue` | clinic profile & sites; thin wrappers around `components/settings/LocalizationForm.vue` / `RegulatoryForm.vue` (live preview, consequences, loosening confirmation, history) |
| `pages/signup/*` | WS-5 public sign-up: form + ToS/DPA (`components/legal/DocumentDialog.vue`), "check your inbox" with resend cooldown, verify (link + password) → Clinic ID / held / bad-link states |
| `pages/legal/accept.vue` | re-acceptance of a new ToS/DPA version on the clinic's behalf |
| `pages/setup.vue` | setup wizard steps 1–4 (account, profile, localization, regulatory) — embeds the settings forms; progress lives server-side |
| `pages/platform/signups.vue` | Syntechmi review of held sign-ups, metrics, disposable-domain list (interim: platform key in tab memory) |
| `i18n/` | `locales/en.json` is the single source of UI text; `locales/pseudo.json` is generated from it by `scripts/gen-pseudo.mjs` |
| `test/` | G-7 checks runnable without a browser |

## Sneat drop-in (OD-20 — ticket in P0)

ADR-002 measured the upgrade: Nuxt 3→4 is `srcDir: '.'` (already set here); Vuetify 3.7→4.3
needs the 5 SCSS fixes plus the shadow-system rewrite and nav-label geometry. When the Sneat
free template is layered in:

1. Copy its `@core`, `@layouts`, `plugins/vuetify/*` on top of this app.
2. Replace `theme/ucms-theme.ts` consumers with Sneat's `plugins/vuetify/theme.ts` (the
   UCMS version that keeps all 71 Sneat tokens + 12 clinical tokens — see UCMS Theme Spec).
3. Point `styles.configFile` in `nuxt.config.ts` at Sneat's settings SCSS.
4. Keep `layouts/default.vue` only as a reference for the rail behaviour, then delete it.

## Rules

- No English in templates: `t('…')` always. `pnpm test` fails on literals (G-7).
- No clinical colour by hex in a component — use the `clinical-*` theme tokens.
- Browser storage is per-viewer convenience only (dev tenant id, remembered filters).
  Draft autosave (FR-CLN-018, Phase 2) gets its own IndexedDB design, not localStorage.
