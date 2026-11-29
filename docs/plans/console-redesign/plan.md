# Console redesign: plan

## Architecture

**Approach.** Three layers, built in this order:

1. **Tokens and defaults.** `app/theme/tokens.ts` is the single source of colour. `plugins/vuetify.ts` reads
   it for the one dark theme and sets `defaults.global { rounded: 0, elevation: 0 }`. One unlayered stylesheet
   (`app/assets/console.css`) sets `--v-font-body` and wins over Vuetify 4's CSS layers without `!important`.
   The font comes from `@fontsource-variable/intel-one-mono`, bundled by Vite. The terminal awaits
   `document.fonts.load` before `terminal.open` so xterm measures the right glyphs.
2. **Shared parts** in `app/components/console/` (auto-registered as `Console*`): StatusWord, Readout,
   ConfirmStrip, ActionBar, UnderlineTabs, RowList. Plain HTML and scoped CSS over Vuetify theme variables.
3. **Screens.** Stores gain the view models (focused item, session groups, rules and history); pages are
   rewritten against the shared parts. The hub adds the fields and routes those stores read.

**Tradeoff chosen:** shared parts without Vuetify components inside. They test with `@vue/test-utils` and
happy-dom alone, and the design is squares, words and hairlines, which Vuetify's components do not help with.

**Rejected:**

- _Restyle Vuetify components through SASS variables (`styles.configFile`)._ Recompiles Vuetify's styles with
  the project, which the Vuetify docs call a performance hit, and still leaves chips, icons and data tables
  that the design does not use.
- _Rewrite every page in one plan._ The Review and Deck screens depend on cost ingestion and session facts
  that do not exist; a spike must settle the cost feed first.
- _`@xterm/addon-web-fonts`._ Needs xterm `^6.1.0-beta.86`; 6.0.0 is installed.
- _Deriving "Held because" in the dashboard._ The reason must match what the engine actually did, so the hub
  writes and stores it.

## File map

| Path                                                            | Change                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `packages/dashboard/package.json`                               | Vitest, `@vue/test-utils`, happy-dom, `@vitejs/plugin-vue`; Fontsource font |
| `packages/dashboard/vitest.config.ts`                           | New: dashboard test project                                                 |
| `packages/dashboard/nuxt.config.ts`                             | Font CSS and `console.css` in the `css` array                               |
| `packages/dashboard/app/theme/tokens.ts`                        | New: palette and `terminalTheme()`                                          |
| `packages/dashboard/app/plugins/vuetify.ts`                     | Console theme, square and flat defaults, light theme removed                |
| `packages/dashboard/app/assets/console.css`                     | New: font variables, small global overrides                                 |
| `packages/dashboard/app/layouts/default.vue`                    | Toggle removed, text bottom nav, WebSocket wiring for three stores          |
| `packages/dashboard/app/composables/useTerminal.ts`             | Font wait, theme from tokens                                                |
| `packages/dashboard/app/components/terminal/TerminalView.vue`   | Hardcoded background and radius removed                                     |
| `packages/dashboard/app/components/console/*.vue`               | New: six shared parts, InboxFocusCard, SessionRow, ApprovalCard             |
| `packages/dashboard/app/components/approval/ApprovalBanner.vue` | Rebuilt on console parts and used                                           |
| `packages/dashboard/app/stores/attention.ts`                    | Focused item, up next, kill, nudge                                          |
| `packages/dashboard/app/stores/sessions.ts`                     | Waiting, running, finished groups                                           |
| `packages/dashboard/app/stores/approvals.ts`                    | Live handlers, rules, history, low-risk selection                           |
| `packages/dashboard/app/utils/elapsed.ts`, `stopMode.ts`        | New: pure helpers                                                           |
| `packages/dashboard/app/pages/inbox/index.vue`                  | Rewritten                                                                   |
| `packages/dashboard/app/pages/sessions/index.vue`               | Rewritten                                                                   |
| `packages/dashboard/app/pages/sessions/[id].vue`                | Confirm strips, inline approval, readout; dialogs removed                   |
| `packages/dashboard/app/pages/approvals/index.vue`              | Rewritten                                                                   |
| `packages/hub/src/routes/health.ts`                             | Fractional `hours`                                                          |
| `packages/hub/src/approvals/engine.ts`, `risk-classifier.ts`    | Reason sentence                                                             |
| `packages/hub/src/migrations/021_approval_held_reason.sql`      | New column                                                                  |
| `packages/hub/src/routes/approvals.ts`                          | Stores reason, records policy decisions, `PATCH` rule                       |
| `packages/hub/src/routes/attention.ts`                          | Approval and activity on inbox entries                                      |
| `packages/hub/src/dal.ts`                                       | `attention_state` on session records                                        |
| `packages/shared/src/approvals.ts`, `types.ts`                  | `held_reason`, `attention_state`                                            |
| `.claude/rules/nuxt-patterns.md`, `xterm-integration.md`        | Corrected to the installed stack                                            |

## Coverage

| Outcome                     | Schema  | Hub                   | Store   | Component                      | Page                       | Test                         |
| --------------------------- | ------- | --------------------- | ------- | ------------------------------ | -------------------------- | ---------------------------- |
| 1 Console look              | n/a     | n/a                   | n/a     | ✓ T-002 tokens, T-005 terminal | ✓ T-003 font, T-004 chrome | ✓ T-002, T-005               |
| 2 Live lists                | n/a     | ✓ T-007               | ✓ T-006 | n/a                            | ✓ T-006 layout wiring      | ✓ T-006, T-007               |
| 3 Inbox                     | ✓ T-013 | ✓ T-016               | ✓ T-018 | ✓ T-009, T-010, T-011, T-019   | ✓ T-019                    | ✓ T-016, T-018, T-019        |
| 4 Sessions and live session | ✓ T-017 | ✓ T-017               | ✓ T-020 | ✓ T-021, T-023                 | ✓ T-021, T-022, T-023      | ✓ T-017, T-020..T-023        |
| 5 Approvals                 | n/a     | ✓ T-014, T-015        | ✓ T-024 | ✓ T-025                        | ✓ T-025                    | ✓ T-014, T-015, T-024, T-025 |
| 6 Held because              | ✓ T-013 | ✓ T-012, T-014, T-016 | ✓ T-018 | ✓ T-019, T-023, T-025          | ✓ T-019, T-025             | ✓ T-012, T-014               |

No empty cells. Page-level behaviour has no automated test (see Risks).

## Risks

- **Pages are verified by grep and type-check, not by rendering.** Component and store tests cover the parts,
  but nothing mounts a Nuxt page. The manual 390px pass in `spec.md` §Verification is required before ship.
  A Playwright project is the natural follow-up.
- **Dashboard test setup is new.** T-001 assumes happy-dom plus `@vitejs/plugin-vue` is enough. If xterm
  cannot be imported under happy-dom, T-005's test mocks `@xterm/*`.
- **`@chq/shared` is consumed from `dist`.** T-013 and T-017 include the shared build in `verify[]`; a dev
  who skips it will see stale types in hub and dashboard.
- **Recording every policy decision adds a row per auto-approved tool call.** Volume depends on how chatty
  sessions are. T-014 must not delay the hook response; watch table growth after deploy.
- **Reason wording touches the approvals engine.** `docs/solutions/inbox-and-top-fixes.md` records three
  rejected fixes to the safe-bash rule. T-012 adds explanation only; matching semantics and stored pattern
  literals must not change, and `default-rules.test.ts` is in its `verify[]`.
- **Two tasks edit `layouts/default.vue` (T-004, T-006), three edit `routes/approvals.ts` (T-014, T-015) and
  `sessions/[id].vue` (T-022, T-023), two edit `stores/approvals.ts` (T-006, T-024).** They are chained with
  `depends_on`, so they must not run in the same parallel wave.
- **Vuetify 4 text transforms.** Research appendix A did not verify which components still apply their own
  transform (`VBottomNavigation`). T-004 replaces that component's labels, which sidesteps it there.
- **Untouched pages will look half-converted** (icons and chips in the new palette). Accepted for this plan.
- **Not verified by research:** whether `/api/sessions/:id/input` reaches a non-attached agent-view session.
  If it does not, Nudge fails for those sessions; T-018 surfaces the error rather than hiding the button.
- **SPIDR:** no task exceeds three files; no bulk tasks; no splits were needed.

## Solutions consulted

- `docs/solutions/inbox-and-top-fixes.md`: changed the plan. T-012 is limited to explanation text and keeps
  `default-rules.test.ts` in its checks; T-014 notes the fixture pitfall (build fixtures from the columns real
  rows use); the check for this plan should split the task list across two critics.
- `docs/plans/BACKLOG.md`: absent.

## Research

- `docs/_research/2026-11-28_console-redesign-implementation.md` (input; no agents spawned by this plan)
- Related, not repeated: `mobile-friendly-dashboard`, `approval-request-handling` in `docs/_research/`
- Design mockups: https://claude.ai/artifact/J8LRhwVRMTnBKPHXEa2v5W (boards Inbox, PhoneSessions,
  PhoneSession, PhoneApprovals)

## Follow-up plans

1. Cost ingestion spike (status line under `-p`, OTel fallback), then build.
2. Session facts: branch, outcome summary, diff stats, PR link, reviewed state.
3. Review and replay.
4. Wide Deck, command bar and shortcuts.
