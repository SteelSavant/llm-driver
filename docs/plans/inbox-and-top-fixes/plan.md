# Plan: inbox-and-top-fixes

## Architecture

Two tracks. Track A (T-001 to T-007) is independent defect fixes and can ship on its own. Track B (T-008 to T-021) adds the attention subsystem and the phone terminal.

**Attention subsystem.** Hooks are the source of truth, as in blitz-cc; no screen scraping. The hub owns the state machine:

- `packages/shared/src/protocol.ts` defines the attention state, item and message schemas.
- `packages/hub/src/attention/store.ts` persists `attention_items` and `sessions.attention_state` (migration 020).
- `packages/hub/src/attention/engine.ts` holds a pure `nextAttentionState(current, event)` plus an `apply()` that writes the store, broadcasts `attention:upserted|resolved` and emits notification events.
- Inputs: hook routes (`routes/hooks.ts`), the agent-view snapshot (`state`, `waitingFor` via `agent:bgsessions`), and a stall sweeper.
- Outputs: `/api/attention` REST, dashboard WS broadcasts, ntfy through the existing `NotificationEngine`.

**Reply path.** `POST /api/attention/:id/reply` → `hub:bg:reply` → agent `sendFollowUp` (`claude --resume <id> --bg -- <text>` via `execFile`, or a PTY write when the session is attached and working) → `agent:bg:replied` → item resolved.

**Resize path.** Dashboard `session:resize` → hub `hub:session:resize` → agent `AttachPool.resize` / PTY session `resize`.

Tradeoffs:

- Chosen: hub-side state machine fed by hooks. Rejected: deriving state in the dashboard from raw hook events (no notifications with the tab closed) and parsing terminal output (fragile).
- Chosen: ntfy first, reusing `buildNtfyPayload`. Rejected for now: Web Push, which needs a service worker, VAPID keys and a decision on the phone's address.
- Chosen: `--resume --bg` for replies. Rejected for now: the `asyncRewake` reply-waiter (untested) and Channels (research preview).
- Chosen: new `attention/` module. Rejected: growing `dal.ts`, which is already the largest hub file.

## File map

| Path                                                                                                                   | Change                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/dashboard/app/components/terminal/TerminalInput.vue`                                                         | `\n` → `\r` on submit and Yes/No                                                                                                                  |
| `packages/hub/src/ws/agent-handler.ts`                                                                                 | same-socket close guard, ping/pong, `waitingFor` into attention, `agent:bg:replied`                                                               |
| `packages/agent/src/attach-pool.ts`                                                                                    | `isWithinRoot` resolves symlinks                                                                                                                  |
| `packages/agent/src/daemon.ts`                                                                                         | root check on `hub:session:start`; forward `state`/`waitingFor`; `hub:bg:reply`; `hub:session:resize`                                             |
| `packages/hub/src/routes/sessions.ts`                                                                                  | cwd validation, `ALLOWED_SESSION_FLAGS`                                                                                                           |
| `packages/hub/src/approvals/engine.ts`                                                                                 | `SENSITIVE_PATH_PATTERN`, safe-bash matcher on `tool_input.command`                                                                               |
| `packages/hub/src/routes/approvals.ts`                                                                                 | remembered rules scoped to exact command or path                                                                                                  |
| `packages/hub/src/server.ts`                                                                                           | `trustProxy`, rate-limit key and scope, login limit, security headers, origin allowlist, register attention routes, sweeper, `NotificationEngine` |
| `packages/hub/src/ws/dashboard-handler.ts`                                                                             | Origin check, `session:resize`                                                                                                                    |
| `packages/shared/src/protocol.ts`, `index.ts`, `browser.ts`                                                            | attention, reply, resize schemas and re-exports                                                                                                   |
| `packages/agent/src/hooks-config.ts`                                                                                   | `StopFailure`, `SessionEnd`, `UserPromptSubmit`                                                                                                   |
| `packages/hub/src/migrations/020_attention.sql`                                                                        | `attention_items`, `sessions.attention_state`                                                                                                     |
| `packages/hub/src/attention/store.ts`, `engine.ts`, `sweeper.ts`                                                       | new module                                                                                                                                        |
| `packages/hub/src/routes/hooks.ts`                                                                                     | typed parsing, three new routes, engine calls                                                                                                     |
| `packages/hub/src/routes/attention.ts`                                                                                 | list, resolve, reply                                                                                                                              |
| `packages/hub/src/routes/notifications.ts`                                                                             | `ntfy` in the format enum                                                                                                                         |
| `packages/agent/src/agent-view.ts`                                                                                     | `sendFollowUp`, id validation, stale comment fixed                                                                                                |
| `packages/dashboard/app/composables/useWebSocket.ts`                                                                   | subscription replay, wake reconnect                                                                                                               |
| `packages/dashboard/app/layouts/default.vue`                                                                           | responsive drawer, bottom nav, inbox badge                                                                                                        |
| `packages/dashboard/app/pages/approvals/index.vue`                                                                     | `?action=` handling                                                                                                                               |
| `packages/dashboard/app/stores/attention.ts`, `pages/inbox/index.vue`                                                  | new                                                                                                                                               |
| `packages/dashboard/app/composables/useTerminal.ts`, `components/terminal/TerminalView.vue`, `pages/sessions/[id].vue` | size, input, soft keyboard, no WebGL on touch                                                                                                     |
| `packages/dashboard/app/components/terminal/TerminalKeyBar.vue`                                                        | new                                                                                                                                               |
| `packages/*/src/**/__tests__/*.test.ts`                                                                                | one new or extended test file per backend task                                                                                                    |

## Coverage

| Outcome                | Protocol | Agent | Hub store | Hub logic/API       | Dashboard    | Test            |
| ---------------------- | -------- | ----- | --------- | ------------------- | ------------ | --------------- |
| Reply submits          | n/a      | n/a   | n/a       | n/a                 | T-001        | manual 4        |
| Reconnect holds        | n/a      | n/a   | n/a       | T-002               | n/a          | T-002           |
| Root + flags enforced  | n/a      | T-003 | n/a       | T-004               | n/a          | T-003, T-004    |
| Approval rules safe    | n/a      | n/a   | n/a       | T-005               | n/a          | T-005           |
| Rate limit             | n/a      | n/a   | n/a       | T-006               | n/a          | T-006           |
| Origin + headers       | n/a      | n/a   | n/a       | T-007               | n/a          | T-007           |
| Attention item appears | T-008    | T-009 | T-010     | T-011, T-012, T-013 | T-018        | T-010 to T-013  |
| ntfy notification      | T-008    | n/a   | n/a       | T-014               | n/a          | T-014           |
| Reply from inbox       | T-008    | T-015 | T-010     | T-016               | T-018        | T-015, T-016    |
| Phone layout + wake    | n/a      | n/a   | n/a       | n/a                 | T-017        | manual 3        |
| Phone terminal         | T-008    | T-019 | n/a       | T-019               | T-020, T-021 | T-019, manual 3 |

No empty cells. Dashboard cells have no automated test (see Risks).

## Risks

| Risk                                                                                                                    | Severity | Mitigation                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude --resume <id> --bg` behaves differently on the installed version (forks a copy, refuses, or needs another flag) | High     | T-015 confirms on devbox first and records the result; PTY-write fallback when attached; a failed reply leaves the item open with the error |
| No dashboard test harness: five frontend tasks are verified by type-check and grep only                                 | Medium   | Manual steps in `spec.md` §Verification; `/blitz:browse` against the deployed site before ship                                              |
| `server.ts`, `daemon.ts`, `agent-handler.ts` and `default.vue` are each edited by several tasks                         | Medium   | Dependencies force an order on every shared file; not safe for `--parallel` across those tasks                                              |
| Tightened approval defaults do not change rules already stored in production                                            | Medium   | Out of scope by decision; review existing rules in `/settings/approval-policies` after deploy                                               |
| CSP breaks Vuetify inline styles or the xterm WebGL worker                                                              | Medium   | T-007 test loads the built index; allow `style-src 'unsafe-inline'` and `worker-src blob:`; manual smoke                                    |
| Origin check locks out one of the two addresses (`levz.com`, `ts.net`)                                                  | Medium   | Same-host origins always pass; `CHQ_ALLOWED_ORIGINS` for others                                                                             |
| `trustProxy` default wrong for the SWAG path, so all clients still share one bucket                                     | Low      | T-006 test with `X-Forwarded-For`; manual step 5                                                                                            |
| Stop-message classification mislabels "done" as "needs reply" or the reverse                                            | Low      | Both produce an item; only the tab and notification wording differ                                                                          |
| Attention notifications are noisy                                                                                       | Low      | One notification per item transition; done items do not notify                                                                              |
| T-010 forbids `${` anywhere in `store.ts`                                                                               | Low      | Intentional, to keep SQL parameterized; build log messages by concatenation or structured pino fields                                       |
| T-005 exceeds one behaviour (three related rule fixes)                                                                  | Low      | Kept together because they share one test file and one matcher; split if the first attempt fails                                            |

## Solutions consulted

- `docs/solutions/`: absent.
- `docs/plans/BACKLOG.md`: absent.
- `docs/plans/claudehq-devbox-integration/progress.md`: the T-009 ruling there (missing named re-exports in `index.ts`/`browser.ts`) became an explicit verify check on T-008; the Node 24 note went into `spec.md` §Verification.

## Research

- `docs/_research/2026-11-28_full-review.md` (live deployment and code review; finding ids F-, S-, M-, H-, N- cited in task notes)
- `docs/_research/2026-11-28_response-monitoring-auto-continue.md` (recommendations 1 to 5, Appendix A state transitions, Appendix B protocol shapes)
- `docs/_research/2026-11-28_mobile-friendly-dashboard.md` (quick fixes, terminal items)
- `docs/_research/2026-11-28_development-workspace.md` (P0 security items: WS Origin, symlink root check)
