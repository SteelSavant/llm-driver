---
result: FAIL
ts: 2026-11-28T23:30:42Z
ref: 477e1c68181213e70fd7a983e9fd6b688f617fa6
scope: plan
plan: claudehq-devbox-integration
---
# Check report: claudehq-devbox-integration

`[check] FAIL scope=plan ref=477e1c6 gates=4/4 findings=C3/M1/m8 critic=REJECT e2e=partial`

Verdict is for the code as checked (4688192). The four confirmed findings were fixed afterwards in 477e1c6; no critic has reviewed those fixes, so the result stays FAIL until a re-check.

## Gates (after fixes, at 477e1c6)
| Gate | Result |
|---|---|
| type-check | pass |
| lint | pass (0 errors, 8 warnings) |
| build | pass |
| test | pass (1058 tests, 73 files) |

Tasks: 19/19 pass `tasks.sh verify`. T-008 first failed its no-shell grep on `regex.exec(` (false positive); the two calls were changed to `String.match` in 4688192.

## Confirmed findings (critic, reject authority)
1. **P0 auth bypass** `packages/hub/src/auth.ts` guard: compared the raw URL to `/api/`, but the router percent-decodes before matching. `GET /%61pi/sessions` returned 200 without a cookie. Reproduced on the live site by the main thread (`/%61pi/sessions` 200, `/api/sessions` 401). Every REST route was open, including starting sessions. Fixed: guard uses the matched route (`routedPath`).
2. **P1 login rate limit bypass** `packages/hub/src/server.ts` allowList and keyGenerator: same raw-URL cause; `POST /%61pi/auth/login` was never counted. Fixed with `routedPath`.
3. **P1 prompt parsed as a flag** `packages/agent/src/agent-view.ts` startBackgroundSession: prompt passed without `--`, so a prompt starting with `-` became a claude option. Fixed: `--bg [flags] -- <prompt>`; confirmed on the devbox that claude 2.1.332 accepts the form.
4. **P2 uninstall cannot remove hooks** `scripts/install-agent.sh:66` prints an import of `dist/hooks-config.js`, which the build never emitted. Fixed: `hooks-config.ts` added as a tsup entry.

Regression tests added: `auth.test.ts` (eight path variants), `rate-limit.test.ts` (encoded login counted; encoded API path 401 on the real server), `agent-view.test.ts` (dash-prefixed prompt).

## Critic
Two reject critics (opus, high), 10 and 9 tasks. Held-out 19/19 authored: 16 ok, 3 failed (T-003, T-008, T-018, the findings above). Derived verdict REJECT.

## Advisory (not blocking, not fixed)
- T-011: a session first registered by a hook under machine `unknown` is never re-homed by the agent snapshot (`dal.ts:81`); needs a misconfigured hook env.
- T-015: `HooksConfigOptions.machineId` is never read; the header is always the env placeholder.
- T-014: an approval answered with edited input returns allow without the edit (code reading).
- T-019: the smoke script prints ALL PASS when the live-output step is skipped for lack of websocat.
- T-011: `agent:bgsessions` payload machineId is not tied to the socket's registered machine (code reading).
- T-008: `stopAgentSession` id pattern allows a leading dash; unreachable through the hub (UUID required).
- T-005: dashboard auth flag is cached for the life of the page; T-003: logout does not invalidate the signed cookie server-side.

## Cannot verify
- Live terminal output over WebSocket (smoke step skipped).

## Coverage
Deterministic 4/4 gates plus task verify; e2e partial (live smoke ALL PASS before these fixes). Recommendation: needs-human-review.
