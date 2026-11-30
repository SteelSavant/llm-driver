# console-redesign-2: plan

## Architecture

Backend facts first, then dashboard stores and console parts, then screens.

- **Facts flow:** the agent sends one new message, `agent:session:facts`, twice per session: at start (branch,
  HEAD sha) and at end (diff stats against the start sha, via the existing but uncalled `getDiffSummary`). The
  hub writes them to new nullable columns on `sessions`. The Stop hook path also writes
  `last_assistant_message` to `sessions.outcome_summary`. `pr_url` is joined from `jobs` on read.
- **Review:** `reviewed_at` on `sessions`; a new `routes/review.ts` with mark-reviewed, the digest since a time,
  and session events with `offset_ms` computed from `started_at` (events are epoch seconds, recordings relative).
- **Lanes:** a new `routes/activity.ts` derives per-session segments over the last N minutes from session times
  and attention items. One endpoint serves the Deck and per-machine lanes.
- **Dashboard:** new console parts (FactsPanel, Lanes, ReplayMarkers, StatusStrip, TriagePanel, CommandBar,
  SlotSquares) follow plan 1's rules: plain HTML + scoped CSS on theme variables, unit tested without Vuetify.
  Stores `review` and `activity` follow the Pinia setup pattern. `useShortcuts` owns key handling and focus
  suppression.

Tradeoffs:

- Chosen: one facts message reused at start and end. Rejected: extending `agent:session:started/ended`, because
  agent-view sessions do not use those messages and the end message would need git work before the session row
  closes.
- Chosen: lanes derived on read. Rejected: a per-state timeline table, which needs writers on every state change
  and a retention job.
- Chosen: "since" in localStorage. Rejected: per-user hub state; the dashboard has one shared token, not users.
- Chosen: shortcuts off by default behind a visible toggle. Rejected: on by default with suppression only; WCAG
  2.1.4 wants them switchable and the PTY risk is high.

## File map

| Path                                                                                    | Change                                                                              |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `packages/shared/src/types.ts`                                                          | session facts + `reviewed_at` on `sessionRecordSchema`                              |
| `packages/shared/src/protocol.ts`                                                       | `agentSessionFactsSchema` in the agent->hub union                                   |
| `packages/hub/src/migrations/022_session_facts.sql` (new)                               | facts and `reviewed_at` columns                                                     |
| `packages/hub/src/dal.ts`                                                               | `updateSessionFacts`, `markSessionReviewed`, `listFinishedUnreviewed`               |
| `packages/agent/src/session-facts.ts` (new)                                             | branch/HEAD and diff collection via git                                             |
| `packages/agent/src/daemon.ts`                                                          | send facts at start and end                                                         |
| `packages/hub/src/ws/agent-handler.ts`                                                  | store `agent:session:facts`                                                         |
| `packages/hub/src/routes/hooks.ts`                                                      | Stop hook writes the outcome                                                        |
| `packages/hub/src/routes/review.ts` (new)                                               | reviewed, digest, events with offsets                                               |
| `packages/hub/src/routes/activity.ts` (new)                                             | 60-minute lanes                                                                     |
| `packages/hub/src/server.ts`                                                            | register review and activity routes                                                 |
| `packages/dashboard/app/stores/review.ts` (new)                                         | digest + mark reviewed                                                              |
| `packages/dashboard/app/stores/activity.ts` (new)                                       | lanes                                                                               |
| `packages/dashboard/app/stores/machines.ts`                                             | load and slots                                                                      |
| `packages/dashboard/app/composables/useReplay.ts`                                       | markers, next/prev event                                                            |
| `packages/dashboard/app/composables/useShortcuts.ts` (new)                              | keys, off by default, focus suppression                                             |
| `packages/dashboard/app/components/console/*.vue` (new)                                 | FactsPanel, Lanes, ReplayMarkers, StatusStrip, TriagePanel, CommandBar, SlotSquares |
| `packages/dashboard/app/components/console/SessionRow.vue`                              | branch                                                                              |
| `packages/dashboard/app/pages/review/index.vue` (new)                                   | phone Review                                                                        |
| `packages/dashboard/app/pages/sessions/[id]/replay.vue`                                 | wide Review/replay                                                                  |
| `packages/dashboard/app/pages/sessions/[id].vue`                                        | branch in the readout                                                               |
| `packages/dashboard/app/pages/index.vue`                                                | Deck at desktop width                                                               |
| `packages/dashboard/app/layouts/default.vue`                                            | text rail, status strip, More sheet, Review nav                                     |
| `packages/dashboard/app/pages/machines/index.vue`, `components/machine/MachineCard.vue` | phone Machines                                                                      |

## Coverage

| Outcome          | Schema                      | Agent   | Hub API | Store                | Component             | Page                  | Test                         |
| ---------------- | --------------------------- | ------- | ------- | -------------------- | --------------------- | --------------------- | ---------------------------- |
| 1 Facts shown    | ✓ T-001, T-002              | ✓ T-003 | ✓ T-004 | n/a (session record) | ✓ T-009, T-012        | ✓ T-010, T-011, T-012 | ✓ T-001..T-004, T-009, T-012 |
| 2 Review digest  | ✓ T-002                     | n/a     | ✓ T-005 | ✓ T-007              | ✓ T-009               | ✓ T-010               | ✓ T-005, T-007               |
| 3 Replay markers | n/a (session_events exists) | n/a     | ✓ T-005 | ✓ T-008              | ✓ T-011               | ✓ T-011               | ✓ T-005, T-008, T-011        |
| 4 Deck           | n/a                         | n/a     | ✓ T-006 | ✓ T-013              | ✓ T-014, T-015, T-017 | ✓ T-014, T-015        | ✓ T-006, T-013..T-017        |
| 5 Phone Machines | n/a (heartbeat has cpu/mem) | n/a     | ✓ T-006 | ✓ T-013, T-018       | ✓ T-018               | ✓ T-019               | ✓ T-006, T-013, T-018        |

## Risks

- **Agent-view sessions and facts:** their cwd comes from discovery; if a session's cwd is unknown, no facts are
  sent. T-003 must handle that without errors (dash in the UI).
- **Diff measured at end:** a session killed hard (agent crash) never sends end facts; Review shows a dash for
  diff stats. Accepted.
- **Layout rewrite (T-014):** removing the Vuetify drawer touches every page's chrome. The phone More sheet must
  keep every page reachable; check all 14 nav entries manually.
- **No dashboard e2e:** screens are verified by unit tests of their parts, typecheck and greps; rendered layouts
  need the manual check in spec §Verification.
- **Keys reaching the PTY:** T-016's focus suppression is the only guard; its test must cover a focused `.xterm`
  textarea.
- **SPIDR:** sliced by behaviour (facts, review, replay, lanes, deck, keys, machines), not by file; no bulk task.

## Solutions consulted

- `docs/solutions/` absent; no effect.
- `docs/plans/BACKLOG.md` absent; no effect.
- `docs/plans/console-redesign/progress.md` rulings: console parts must use `rgb(var(--v-border-color))` (Vuetify
  stores a triplet); carried into T-009 and later component tasks through the console-parts rules.
- `docs/plans/terminal-passthrough` T-022: terminals do not count toward capacity; T-018 slot counts match it.

## Research

- `docs/_research/2026-11-28_console-redesign-implementation.md` (steps 6, 7, 8 and §5 Phone Machines), passed
  with `--from-research`; no agents spawned. File paths spot-checked against the tree on 2026-11-30
  (`useReplay.ts`, `replay.vue`, `getDiffSummary` in `agent/src/git-ops.ts:92`, `dal.listSessionEvents`,
  heartbeat `cpuPercent`/`memPercent` in `protocol.ts`, latest migration `021`).
