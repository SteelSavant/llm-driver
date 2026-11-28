---
result: CONDITIONAL
ts: 2026-11-28T23:50:58Z
ref: 2df994008e904d9b31b6687f1d94fdcd7f52fba2
scope: plan
plan: claudehq-devbox-integration
---
# Check report: claudehq-devbox-integration

`[check] CONDITIONAL scope=plan ref=2df9940 gates=4/4 findings=C0/M0/m8 critic=LGTM e2e=partial`

## Gates
| Gate | Result |
|---|---|
| type-check | pass |
| lint | pass (0 errors, 8 warnings) |
| build | pass |
| test | pass (1058 tests, 73 files) |

Run at 477e1c6; no code change since (only docs). Tasks: 19/19 pass `tasks.sh verify`.

## Critic
One reject critic (opus, high) on the fixes in 477e1c6 (T-003, T-008, T-018): LGTM. 222 unauthenticated probes against the real server through `app.inject` (percent and double encoding, case, slashes, dot segments, methods, 404 fallback); none reached an /api handler without a cookie. Held-out for the three tasks ok: valid cookie still works on plain and encoded paths, static files and /health stay open, a dash-prefixed prompt arrives as a positional argument, the built hooks-config module removes only claudeHQ hooks. The other 16 tasks carry held-out results from the previous run (all ok); their code is unchanged. Deviation: those 16 were not re-authored.

## Resolved since the previous check
P0 auth bypass by percent-encoded /api path, P1 login rate-limit bypass, P1 prompt parsed as a claude flag, P2 uninstall hook removal. Fixed in 477e1c6, deployed, and the bypass re-tested on the live site (401).

## Why CONDITIONAL, not PASS
- Cannot verify: live terminal output over WebSocket (smoke step skipped, websocat missing); WebSocket auth could not be exercised through the test harness and was confirmed by code reading only.

## Advisory (not blocking)
- T-011: a session first registered by a hook under machine `unknown` is never re-homed (`dal.ts:81`).
- T-015: `HooksConfigOptions.machineId` is never read.
- T-014: an approval answered with edited input returns allow without the edit (code reading).
- T-019: the smoke script prints ALL PASS when the live-output step is skipped.
- T-011: `agent:bgsessions` payload machineId is not tied to the socket's registered machine (code reading).
- T-008: `stopAgentSession` id pattern allows a leading dash; unreachable through the hub.
- T-005 / T-003: client auth flag cached for the page lifetime; logout does not invalidate the signed cookie server-side.
- Test harness: `app.injectWS` returns 500 because the rate-limit key reads `req.ip` on a fake socket.

## Coverage
Deterministic 4/4 gates plus task verify; e2e partial (live smoke ALL PASS after the fixes). Recommendation: needs-human-review.
