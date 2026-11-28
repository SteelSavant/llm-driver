---
result: FAIL
ts: 2026-11-28T19:24:09Z
ref: 266879ad0e21413dd1ecedaa12de14d39c3b759a
scope: plan
plan: inbox-and-top-fixes
---

# Check report: inbox-and-top-fixes

## Summary

Gates are green and all 22 original tasks re-verify, but live testing on the deployed system and the survey found one P1 and four P2 defects. One more (the reply route) was found live and fixed during this run. Five follow-up tasks (T-023 to T-027) are open.

## Gates

| Gate | Result |
|---|---|
| type-check (`pnpm type-check`; no toolchain row, run from the project script) | pass, 0 errors |
| lint | pass, 0 errors, 8 warnings (12 pre-existing errors fixed in bde36e6) |
| tests (full) | pass, 1006/1006 in 72 files |
| build | pass, 4/4 packages |
| e2e | partial: `scripts/smoke-devbox.sh` ALL PASS on the deployed hub; inbox question → reply round-trip passed live; phone-size browser pass over 5 routes, 0 console errors |

## Tasks

T-001 to T-022: `tasks.sh verify` ok on every task at 266879ad0e21413dd1ecedaa12de14d39c3b759a. T-023 to T-027: open (added by this check).

## Findings

### Fixed in this run

- `packages/hub/src/routes/attention.ts`: P1. Reply route tested `sessions.kind === 'agent_view'`; real values are `background | interactive` (`agent_view` is `sessions.source`). Every reply returned 422. Test fixtures wrote the wrong column, so tests passed. Fixed in 266879a (replyable = `source = agent_view` and `attachable`), regression test added, redeployed, live round-trip confirmed in the same session id.

### Major (open)

- `packages/hub/src/dal.ts:90` + `attention/sweeper.ts:43`: P1. Inactivity stall never fires: each 5 s agent snapshot rewrites `last_activity_at`. Only the machine-offline path works. The sweeper test sets the column by hand. → T-023
- `packages/hub/src/attention/engine.ts`: P2. A finished (non-question) turn opens two items, `stop_done` and `agent_needs_input`; the second is `awaiting_reply` and notifies. Seen live on session ff088ee8. → T-024
- `packages/dashboard/app/pages/sessions/[id].vue`, `sessions/index.vue`: P2. At 390 px the detail page lays out 579 px wide and the list 489 px; app-bar icons and bottom nav are pushed off-screen. Measured on the deployed site. Terminal height is also set on a child of a fixed 500 px wrapper (reviewer finding, not reproduced on a running session). → T-025
- `packages/hub/src/routes/approvals.ts:343`: P2. "Remember as rule" for any tool other than Bash/Write/Edit stores a rule with no command or path pattern, so every later call of that tool is auto-approved. → T-026
- `packages/hub/src/routes/attention.ts`: P2. Reply failure and timeout write `error` but broadcast nothing. → T-027

### Minor / advisory (not tasks)

- `server.ts` `parseTrustProxy`: default trusts all private ranges and port 7700 is open on the LAN, so a LAN client can spoof `X-Forwarded-For` and dodge the login limit. Mitigation without code: set `CHQ_TRUST_PROXY` to the proxy addresses.
- `useWebSocket.ts:162`: wake handler skips reconnect when the socket still reports OPEN; needs a phone test (lock 2+ min).
- `TerminalView.vue:24`: input POST failures are swallowed.
- `notifications.ts` webhook guard blocks only literal loopback names (pre-existing).
- `daemon.ts` fork fallback skips the root check when the session is not listed.
- `routes/jobs.ts` legacy `/workspaces/<id>` cwd is now rejected by the root check (jobs are disabled in this deployment).
- Shared 100/min hook bucket per machine may 429 with several busy sessions; 0 seen in 20 min of logs.

### Not reproduced (dropped)

- Hook sessions landing on machine `unknown`: 35/35 live sessions are on `devbox`.
- `check:test-tamper` hit in `hooks-config.test.ts`: assertion was strengthened, not removed. Assertions 1434 → 1727.

## Deterministic registry rows

41 selected (22 design rows not run: no design adapter). 17 run over 31 changed source files: 0 reject-authority hits. P3 hits reviewed, none real (guard-clause `return {}`, dev fallback `localhost:7700`, one pre-existing TODO).

## Ratchet

Bootstrapped this run (`docs/sweeps/ratchet.json`); no regression possible on first run.

## Critic

Skipped. The verdict was already FAIL from confirmed findings, so the reject critic would not change it; it runs on the re-check after T-023 to T-027.

## Security posture

`check-registry-validate` 0. `startup-validate --strict` 2: schema finding in blitz's own `.cc-sessions/test-journal.meta.json` (missing session_id/status); no injection.

## Not verified

Real phone: soft keyboard with the key bar, lock/unlock reconnect. ntfy delivery (no webhook configured). Multi-line reply (bracketed paste) live.

## Next

`/blitz:build inbox-and-top-fixes` (T-023 to T-027), redeploy, then `/blitz:check --scope plan inbox-and-top-fixes`.
