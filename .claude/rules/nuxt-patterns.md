# Nuxt 4 Patterns

Installed: Nuxt 4.4, Vuetify 4.0, Pinia 3. Source lives under `app/` (srcDir).

- Pages use `definePageMeta({ layout: 'default' })` for layout selection
- Components use `<script setup lang="ts">` — no Options API, no `defineComponent()`
- Props: `defineProps<{ sessionId: string }>()` — fully typed, no `any`
- Emits: `defineEmits<{ (e: 'close'): void }>()` — typed events
- Composables follow `useXxx` naming and return `{ data, loading, error }` shape
- Pinia stores use setup syntax: `defineStore('sessions', () => { ... })`
- SPA mode (`ssr: false`) — no server-side rendering concerns
- Every data view handles three states: loading, empty, error (with retry)
- Nuxt auto-imports are not available under Vitest: import `ref`, `computed` from `vue` and `defineStore` from `pinia` explicitly

## Vuetify 4 and the console design

- Vuetify 4 components (VCard, VDataTable, VBtn, ...) are fine for non-console pages
- Square corners, no elevation, no ripple come from `global` defaults in `app/plugins/vuetify.ts` — do not set `rounded`/`elevation` per component
- Colours come from `app/theme/tokens.ts` (`CONSOLE_COLORS`), wired into the Vuetify theme in `app/plugins/vuetify.ts` — never hardcode hex in components
- Shared console parts live in `app/components/console/` (auto-registered as `<ConsoleFoo>`): plain HTML + scoped CSS reading theme variables (`rgb(var(--v-theme-primary))`, `--v-border-color`)
- Console parts use no Vuetify components, no mdi icons, no shadows, no border-radius; touch targets >= 44px
- Single dark theme; there is no light/dark toggle
