---
title: 'Console Redesign: Implementing the Intel One Mono Console in the Dashboard'
date: 2026-11-28
tags:
  [
    dashboard,
    design,
    theming,
    vuetify,
    xterm,
    fonts,
    inbox,
    approvals,
    review,
    replay,
    costs,
    mobile,
  ]
status: complete
related: [mobile-friendly-dashboard, approval-request-handling, remote-console-patterns]
packages: [dashboard, hub, shared, agent]
---

# Console Redesign: Implementing the Intel One Mono Console in the Dashboard

## Summary

The nine-screen console design (https://claude.ai/artifact/J8LRhwVRMTnBKPHXEa2v5W) splits into three kinds of work. The **look** (palette, square corners, no elevation, Intel One Mono) is cheap: almost all of it lands in `app/plugins/vuetify.ts` plus one new global stylesheet, with no SASS build. The **screens** are a per-page rewrite, because the current pages are built from tonal chips, icons, data tables and dialogs that the design replaces with status words, row lists and inline strips. The **data** is the real blocker for two screens: cost and token data is schema-only (nothing writes `session_costs`), and "Held because", reviewed state, session branch and test results do not exist in the backend.

Recommended order: reskin first, then the triage screens that the backend already supports, then the backend additions, then Review and replay. Three existing bugs should be fixed in the first step because every redesigned list inherits them.

## Research Questions

1. How do we apply the visual language (tokens, font, square corners, sentence case) to the existing Vuetify app, and how far does a central change reach?
2. Which existing page, store or component is the starting point for each of the nine screens, and what is missing?
3. Which concepts in the design have backend support today, and where does the missing data come from?
4. How do we self-host Intel One Mono and make xterm render it correctly?
5. What order should the work go in?

Prior work not repeated: `mobile-friendly-dashboard` (phone shell, key bar, PWA and push plan) and `approval-request-handling` (approval model and policy engine).

## Findings

### 1. The stack is not what the rules files say

Installed versions are **Vuetify 4.0.2, Nuxt 4.4.2, `@xterm/xterm` 6.0.0** (`packages/dashboard/package.json:20,23`). `.claude/rules/nuxt-patterns.md` and `xterm-integration.md` still describe Nuxt 3, Vuetify 3 and unscoped `xterm` imports. Everything below targets the installed versions.

Vuetify 4 already does part of the brief: the default uppercase on `VBtn` is gone, and Vuetify's styles sit in CSS layers, so plain unlayered CSS overrides them without `!important` ([upgrade guide](https://vuetifyjs.com/en/getting-started/upgrade-guide/)).

### 2. Theming: central changes cover most of the look

Current state:

- Theme and defaults live in `app/plugins/vuetify.ts:11-51` (primary `#7C4DFF`, `VCard` elevation 2 and `rounded lg`, `VBtn` `rounded lg`). These defaults are the source of most rounding and elevation.
- There is no global CSS, no font loading and no SASS override. `vite-plugin-vuetify` is installed but not wired in.
- xterm hardcodes `Menlo, Monaco, "Courier New"` and `#1E1E1E` (`composables/useTerminal.ts:67-78`); `TerminalView.vue:105-106` hardcodes the same background and an 8px radius.

What to change (API confirmed against the Vuetify [theme](https://vuetifyjs.com/en/features/theme/) and [global configuration](https://vuetifyjs.com/en/features/global-configuration/) docs and the installed source):

```ts
theme: { defaultTheme: 'dark', themes: { dark: { dark: true,
  colors: { background: '#08090A', surface: '#101314', 'surface-variant': '#050607',
    'on-background': '#ECEFEC', 'on-surface': '#ECEFEC',
    primary: '#C8FF2E', 'on-primary': '#0A0F00',
    warning: '#FFB020', info: '#7FE3FF', error: '#FF6A4D', success: '#9BE86A',
    'diff-add': '#9BE86A', 'diff-del': '#FF8E78', 'line-strong': '#3A444A', 'text-mid': '#AAB3AD' },
  variables: { 'border-color': '#23292C', 'border-opacity': 1 } } } },
defaults: { global: { rounded: 0, elevation: 0, ripple: false },
  VBtn: { variant: 'flat', height: 44 }, VCard: { border: true, flat: true },
  VTabs: { sliderColor: 'primary' } }
```

```css
/* app/assets/console.css, unlayered so it wins over Vuetify */
:root {
  --v-font-body: 'Intel One Mono Variable', ui-monospace, 'SF Mono', Menlo, monospace;
  --v-font-heading: var(--v-font-body);
}
.v-btn {
  letter-spacing: 0;
}
```

- The font needs no SASS: Vuetify reads `--v-font-body` and `--v-font-heading` (installed `vuetify/lib/styles/settings/_variables.scss:20,203`; not in the docs).
- The SASS route (`styles.configFile`, `$border-radius-root: 0`) works but recompiles Vuetify's styles with the project, which the [docs](https://vuetifyjs.com/en/features/sass-variables/) call "a performance hit". Use it only if stray radii survive the defaults.
- The user-selectable accent is one line at runtime: `useTheme().themes.value.dark.colors.primary = '#7FE3FF'`. All four accents are light, so a fixed `on-primary` works. xterm does not read CSS variables, so the same watcher must update `terminal.options.theme`.
- The current light theme and theme toggle (`layouts/default.vue:117-119,149-153`) have no counterpart in the design. Decide whether to drop them.

Blast radius in the 40 `.vue` files (about 7.4k lines):

| Pattern                             | Occurrences / files | Handled centrally?                    |
| ----------------------------------- | ------------------- | ------------------------------------- |
| `rounded` class or prop             | 14 / 11             | Mostly (defaults); check the 11 files |
| `elevation`                         | 2 / 2               | Yes                                   |
| `variant="tonal"`                   | 85                  | No, per file                          |
| `<v-chip`                           | 39 / 20             | No: becomes square plus word          |
| `mdi-*` icons                       | 150 / 30            | No: the design has no icons           |
| `<v-dialog`                         | 15 / 12             | No: confirms become inline strips     |
| `<v-data-table`                     | 8 / 8               | No: row lists on phone                |
| Typography classes (`text-h4` etc.) | 136 / 33            | No; several were also renamed in v4   |
| Hardcoded hex outside the theme     | 8 lines / 4 files   | No                                    |
| `text-uppercase`                    | 0                   | Nothing to do                         |

### 3. Font: Intel One Mono, self-hosted

- Licence is SIL OFL 1.1 with Reserved Font Name "Intel" ([repo](https://github.com/intel/intel-one-mono)). Bundling it is fine.
- `@fontsource-variable/intel-one-mono` 5.3.0 covers weights 300 to 700 in about 26 KB (latin 20.8 KB plus `symbols2` 5.1 KB). The family name is `'Intel One Mono Variable'`. Four static weights from `@fontsource/intel-one-mono` cost about 91 KB.
- The `symbols2` subset holds the box-drawing and block characters (U+2500 to 259F). The terminal needs it, so import the full CSS, not the latin-only file.
- Self-host by adding the package to the `css` array in `nuxt.config.ts`. Vite bundles the woff2 files; nothing is fetched at runtime, which suits a Tailscale-only deployment. The mockups load the font from Google Fonts and that must not carry over.

### 4. xterm with a webfont

xterm measures and rasterises glyphs when the terminal opens, and the WebGL renderer caches them in a texture atlas. If the font is not loaded yet, the terminal keeps the fallback metrics ([#1164](https://github.com/xtermjs/xterm.js/issues/1164), [#5164](https://github.com/xtermjs/xterm.js/issues/5164)). `@xterm/addon-web-fonts` 0.1.0 needs xterm `^6.1.0-beta.86`, which the installed 6.0.0 does not satisfy, so do it by hand in `useTerminal.ts`:

```ts
await Promise.all([
  document.fonts.load("400 14px 'Intel One Mono Variable'"),
  document.fonts.load("700 14px 'Intel One Mono Variable'"),
  document.fonts.load("400 14px 'Intel One Mono Variable'", '─█'), // forces the symbols2 face
]).catch(() => {}); // offline or failed: open with the fallback
terminal.open(el);
fitAddon.fit();
```

If a terminal is already open when the font arrives, reassign `terminal.options.fontFamily`, call `terminal.clearTextureAtlas()` and fit again.

Suggested `ITheme` mapping: background `#050607`, foreground `#ECEFEC`, cursor = accent, selectionBackground `#3A444A`, red `#FF6A4D`, brightRed `#FF8E78`, green `#9BE86A`, yellow `#FFB020`, cyan `#7FE3FF`, white `#AAB3AD`, brightWhite `#ECEFEC`. The design has **no blue or magenta**; two colours must be chosen because CLI output uses both.

### 5. Screen mapping

Mobile work that already landed: bottom nav, inbox page with tabs, key bar, `visualViewport` tracking, `session:resize`, WebSocket re-subscribe. Not landed: PWA, push, card lists for approvals and sessions, conversation view.

| Screen                 | Start from                                                                       | Missing                                                                                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phone Inbox            | `pages/inbox/index.vue`, `stores/attention.ts`, `/api/attention`                 | One-focused-item model with "Up next"; "All" tab; risk and command on items (attention items carry no approval id or tool input); approve and deny in place (today a link to `/approvals`); remember checkbox; quick replies; Kill and Nudge; fixed action bar |
| Phone Sessions         | `pages/sessions/index.vue` (data table)                                          | Waiting/Running/Finished tabs (needs attention state on the session record); row list; branch; elapsed                                                                                                                                                         |
| Phone Live session     | `pages/sessions/[id].vue`, `TerminalView`, `TerminalKeyBar`                      | Inline approval block (`ApprovalBanner` and friends exist but are imported nowhere); confirm strip (today a dialog); readout row                                                                                                                               |
| Phone Approvals        | `pages/approvals/index.vue`, `pages/settings/approval-policies.vue`              | Tabs; cards; rule toggle; history with actor. Batch exists as "Approve All Safe" but includes medium risk (`approvals/index.vue:121-123`)                                                                                                                      |
| Phone Machines         | `pages/machines/index.vue`, `MachineCard.vue`                                    | Slot squares; activity lanes; session rows per machine; offline hint on a machine card                                                                                                                                                                         |
| Phone Review           | Inbox "Done" tab, `pages/costs/index.vue`                                        | Whole screen                                                                                                                                                                                                                                                   |
| Wide Deck              | `layouts/default.vue` (all 14 nav entries exist), `pages/index.vue`              | Status strip; text rail; command bar; readouts; lanes; keyboard navigation (no global key handling exists); triage panel                                                                                                                                       |
| Wide Live session      | `pages/sessions/[id].vue`, `SessionEventsTab.vue`                                | Events as a rail; approval bar; A/D keys; branch                                                                                                                                                                                                               |
| Wide Review and replay | `pages/sessions/[id]/replay.vue`, `composables/useReplay.ts` (play, seek, speed) | Finished list; event markers; prev/next event; outcome, facts and files panels; reviewed state                                                                                                                                                                 |

### 6. Backend support

| Concept                                   | Status        | Evidence                                                                                                                | To add                                                         |
| ----------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Remembered rules, list and create         | Exists        | `approval_policy_rules`, `/api/approval-policies` (`routes/approvals.ts:624-675`)                                       | Nothing                                                        |
| Batch approve                             | Exists        | `POST /api/approvals/bulk/respond` (`:405-432`)                                                                         | Client filter to low risk only                                 |
| Machine cpu, memory, heartbeat, slots     | Exists        | `agent:heartbeat` every 30s, `machine_health_history`, `max_sessions`                                                   | Add cpu/mem to the `MachineRecord.meta` schema                 |
| Stalled detection                         | Exists        | `attention/sweeper.ts:5,26-55` (600s)                                                                                   | Expose `last_activity_at` for "no output for 9m"               |
| Nudge (send input)                        | Exists        | `POST /api/sessions/:id/input`                                                                                          | Confirm it reaches non-attached agent-view sessions            |
| Recording for replay                      | Exists        | NDJSON `{ts,data}`, `GET /api/sessions/:id/recording`                                                                   | Nothing                                                        |
| Kill and Stop                             | Exists, split | `DELETE /api/sessions/:id` (hub sessions, SIGTERM then SIGKILL) and `POST /stop` (agent-view only)                      | UI picks the route by session `source`                         |
| Rule on/off                               | Partial       | `enabled` column, engine filters on it; no update route                                                                 | `PATCH` route                                                  |
| Decision history with actor               | Partial       | `resolved_by` user/policy/timeout; hook-path auto decisions return before any insert (`:139-156`)                       | Record auto-resolved rows                                      |
| Outcome summary                           | Partial       | Stop hook `last_assistant_message` stored on the attention item only                                                    | Persist the last one per session                               |
| Diff stats                                | Partial       | `getDiffSummary` (`agent/src/git-ops.ts:92`) has no caller                                                              | Capture at session end                                         |
| PR link                                   | Partial       | `jobs.pr_url`, `pull_requests`; job sessions only                                                                       | Join; detect for other sessions                                |
| Replay event markers                      | Partial       | `session_events` recorded; `dal.listSessionEvents` has no route; recording time is relative, events are epoch seconds   | Events route plus offset from `started_at`                     |
| 60-minute lanes                           | Partial       | Health history has session counts, no per-state timeline                                                                | Derive from sessions and attention history                     |
| Cost and tokens                           | Schema only   | `session_costs` and `sessions.cost_usd` exist; no production insert; the agent's stream-json parser is imported nowhere | Ingestion path                                                 |
| Budget                                    | Schema only   | `budget_config`, `/api/costs/budget`, enforcer; all read the empty table                                                | Depends on cost ingestion                                      |
| "Held because" reason                     | Absent        | `PolicyResult` is action and ruleId only (`approvals/engine.ts:51-55`)                                                  | Reason string from classifier and engine, column, schema field |
| Reviewed state and "since" digest         | Absent        | None                                                                                                                    | Column or table, digest query                                  |
| Session branch                            | Absent        | Not in `SessionRecord`                                                                                                  | Capture at start                                               |
| Test results                              | Absent        | `jobs.tests_passed` has no writer                                                                                       | Define a source                                                |
| Quick-reply options for questions         | Absent        | `prompt_options` exists on approval rows only                                                                           | Define a source                                                |
| Command bar, shortcuts, accent preference | Absent        | No key handling or stored preferences                                                                                   | Client only                                                    |

### 7. Where the missing data can come from

- **Cost, tokens, lines changed:** the Claude Code status line receives `cost.total_cost_usd`, `context_window.total_input_tokens/total_output_tokens`, `cost.total_lines_added/removed` and `session_id` on each assistant message ([statusline docs](https://code.claude.com/docs/en/statusline.md)). A status line script that posts to the agent is the cheapest feed. OpenTelemetry (`claude_code.cost.usage`, `claude_code.token.usage`) is the alternative but needs an OTLP receiver in the hub and exports every 60s by default ([monitoring docs](https://code.claude.com/docs/en/monitoring-usage.md)). Whether the status line runs under `-p` is not documented and needs a spike.
- **Cost is an estimate.** Claude Code computes it locally at list price and says it "may differ from your actual bill". Label it "est." in the UI. A daily budget is notional on subscription plans.
- **Outcome summary:** the Stop hook already delivers `last_assistant_message` ([hooks docs](https://code.claude.com/docs/en/hooks.md)); no transcript parsing needed.
- **"Held because":** Claude Code has no such field. The hub must write the sentence itself from its risk classifier and policy result, including the "no rule matched" case.
- **Rule format:** Claude Code's own syntax is `Tool(specifier)`, for example `Bash(npm run *)`, evaluated deny, then ask, then allow ([permissions docs](https://code.claude.com/docs/en/permissions.md)). Showing rules in that syntax keeps the Rules tab familiar.
- **Machine metrics:** cpu from `os.cpus()` time deltas between heartbeats, memory from `os.totalmem()` and `process.availableMemory()` ([Node os docs](https://nodejs.org/api/os.html)). `os.loadavg()` is always zero on Windows. No dependency needed.
- **Replay markers:** the asciicast format has marker events and asciinema-player has `seek({marker: 'next'})` ([markers docs](https://docs.asciinema.org/manual/player/markers/)). The existing `useReplay` can copy that model. `VSlider` supports ticks at arbitrary values, but coloured per-kind markers need a custom overlay.

### 8. UX and accessibility checks

- **Confirmation:** NN/g and Primer both say to confirm only serious, irreversible actions and to label the button with the outcome ([NN/g](https://www.nngroup.com/articles/confirmation-dialog/), [Primer](https://primer.style/product/components/confirmation-dialog/guidelines)). Kill qualifies. Stop is weaker: for agent-view sessions it may be resumable, so the confirm could be dropped there.
- **Single-key shortcuts:** WCAG 2.1.4 requires that they can be turned off or remapped, or only work on focus ([W3C](https://www.w3.org/WAI/WCAG22/Understanding/character-key-shortcuts.html)). More urgently, `A` and `D` must be suppressed while the terminal or an input has focus, or they are typed into the PTY.
- **Contrast** (computed with the WCAG formula): every text pair passes AA. Lowest is `#FF6A4D` on `#101314` at 6.59; secondary text `#AAB3AD` is 9.26 on the ground and 8.67 on panels. Hairline borders were not computed and look below 3:1, which matters only where a border is the sole boundary of an input.

## Analysis

- **The reskin is separable and safe.** It changes one plugin, one stylesheet and the terminal composable. It makes the existing app look roughly right without touching page structure, and it can ship alone.
- **Structure is the bulk of the dashboard work.** Chips, icons, dialogs and data tables are used throughout. A small set of shared components (status word, row list, confirm strip, action bar, underline tabs, readout) would let each page be rewritten against the same parts.
- **Three screens are close to backend-ready:** Inbox, Sessions list and Approvals need mostly client work plus a rule toggle route and richer attention items.
- **Review is backend-first.** Without cost ingestion, a per-session outcome, diff stats and reviewed state, the two Review screens would show almost nothing real.
- **Existing bugs any redesign inherits:**
  - `handleWsMessage` in `stores/sessions.ts:66` and `stores/machines.ts:36` has no caller, so those lists never live-update.
  - `approval:requested` is consumed only by browser notifications, so the approvals list does not live-update either.
  - `MachineCard.vue:67` requests `hours=0.5` but `hub/src/routes/health.ts:45` uses `parseInt`, giving a zero-hour window and empty sparklines.
- **The dashboard has no tests** (no Vitest config, no component-test dependencies). A rewrite of this size has no safety net beyond `nuxt typecheck`.

## Recommendations

1. **Reskin first (small).** Theme, defaults, `console.css`, the Fontsource variable font, and the xterm font-load and theme changes. Fix the three inherited bugs in the same step. Update the two stale rules files to Nuxt 4 / Vuetify 4.
2. **Build the shared parts (small to medium).** Status word, row list, confirm strip, bottom action bar, readout. Add Vitest and `@vue/test-utils` to the dashboard here so the new parts start with tests.
3. **Triage screens (medium).** Phone Inbox, Sessions list, Approvals, then the live session's inline approval and confirm strips. Backend: rule `PATCH` route, risk and tool input on attention items, auto-resolved decisions recorded, low-risk-only batch.
4. **"Held because" (small, hub and shared).** Add a reason to `PolicyResult` and the classifier, store it, add it to the shared schema.
5. **Cost ingestion spike, then build (medium).** Prove the status line feed under the way sessions are actually launched, including `-p`. Fall back to OTel if it does not run there.
6. **Session facts (medium).** Branch at start; outcome summary, diff stats and PR link at end; reviewed state and the "since" query.
7. **Review and replay (medium).** Events route with offsets, marker overlay, the two Review screens.
8. **Deck (medium).** Status strip, text rail, lanes, triage panel, then command bar and shortcuts behind a settings toggle with focus suppression.
9. **Decide before starting:** keep or drop the light theme; blue and magenta for the terminal; whether Stop needs a confirm; where test results come from (or cut that row from Review).

## Risks

| Risk                                                                          | Severity | Mitigation                                                                      |
| ----------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------- |
| Status line does not run for headless or agent-view sessions, so no cost feed | High     | Spike before committing to the Review screens; OTel fallback                    |
| Cost shown as fact when it is a list-price estimate                           | Medium   | Label "est."; treat the budget as a soft limit                                  |
| Terminal renders with fallback metrics when the font loads late               | Medium   | Await `document.fonts.load` before `open`; clear the texture atlas on late load |
| Single-key shortcuts typed into the PTY                                       | High     | Suppress when terminal or input has focus; settings toggle                      |
| Page rewrites regress behaviour with no dashboard tests                       | Medium   | Add component tests with the shared parts in step 2                             |
| One "Stop" verb maps to two routes with different semantics                   | Medium   | Choose by session `source`; word the confirm per case                           |
| Vuetify 4 typography and breakpoint changes surface during the reskin         | Low      | Check the 33 files using typography classes against the upgrade guide           |
| Docs read from Vuetify `master` may be ahead of 4.0.2                         | Low      | Props were cross-checked against the installed source where it mattered         |

## Sources

- [Vuetify upgrade guide](https://vuetifyjs.com/en/getting-started/upgrade-guide/) — v4 changes: no uppercase buttons, CSS layers, typography renames
- [Vuetify theme](https://vuetifyjs.com/en/features/theme/) — colours, variables, runtime mutation
- [Vuetify global configuration](https://vuetifyjs.com/en/features/global-configuration/) — `defaults`
- [Vuetify SASS variables](https://vuetifyjs.com/en/features/sass-variables/) — `configFile` and its build cost
- [intel/intel-one-mono](https://github.com/intel/intel-one-mono) — licence and releases
- [Fontsource Intel One Mono](https://api.fontsource.org/v1/fonts/intel-one-mono) — weights, subsets
- [xterm.js #1164](https://github.com/xtermjs/xterm.js/issues/1164), [#5164](https://github.com/xtermjs/xterm.js/issues/5164) — webfont loading
- [xterm ITheme](https://xtermjs.org/docs/api/terminal/interfaces/itheme/) — theme keys
- [Claude Code statusline](https://code.claude.com/docs/en/statusline.md) — cost, tokens, lines changed per session
- [Claude Code monitoring](https://code.claude.com/docs/en/monitoring-usage.md) — OpenTelemetry metrics
- [Claude Code hooks](https://code.claude.com/docs/en/hooks.md) — Stop, PreToolUse, PermissionRequest payloads
- [Claude Code permissions](https://code.claude.com/docs/en/permissions.md) — rule syntax
- [Claude Code costs](https://code.claude.com/docs/en/costs.md) — cost is a local estimate
- [Node os](https://nodejs.org/api/os.html) — cpu and memory APIs
- [asciinema markers](https://docs.asciinema.org/manual/player/markers/) — marker and seek model
- [NN/g confirmation dialogs](https://www.nngroup.com/articles/confirmation-dialog/), [Primer](https://primer.style/product/components/confirmation-dialog/guidelines) — when to confirm
- [WCAG 2.1.4 character key shortcuts](https://www.w3.org/WAI/WCAG22/Understanding/character-key-shortcuts.html)
- [Linear inbox](https://linear.app/docs/inbox) — J/K triage conventions

## Appendix

### A. Not verified

- Whether the status line runs under `-p`.
- The OpenTelemetry attribute tables (read from a summary, not the full page).
- Whether agent-view sessions produce recordings, and whether `/input` reaches a non-attached agent-view session.
- Which Vuetify 4 components still apply their own text transform (`VBottomNavigation` has a `$bottom-navigation-text-transform` variable).
- Contrast of text on the ice, amber and white accent variants, and of the hairline borders.

### B. Contrast ratios

| Pair                   | Ratio |
| ---------------------- | ----- |
| `#AAB3AD` on `#08090A` | 9.26  |
| `#AAB3AD` on `#101314` | 8.67  |
| `#0A0F00` on `#C8FF2E` | 16.46 |
| `#FF6A4D` on `#08090A` | 7.04  |
| `#FF6A4D` on `#101314` | 6.59  |
| `#FFB020` on `#08090A` | 10.90 |
| `#7FE3FF` on `#08090A` | 13.60 |
| `#C8FF2E` on `#08090A` | 16.89 |
