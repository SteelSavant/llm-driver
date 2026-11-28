---
result: FAIL
ts: 2026-11-28T20:54:30Z
ref: f108577c31e6ac6af951a8b80b0a055c114ef66b
scope: plan
plan: inbox-and-top-fixes
---
# Check report: inbox-and-top-fixes

`[check] FAIL scope=plan ref=f108577 gates=4/4 findings=C1/M0/m5 critic=REJECT e2e=partial`

## Gates
| Gate | Result |
|---|---|
| type-check | pass |
| lint | pass (0 errors, 8 warnings) |
| build | pass |
| test | pass (1034 tests, 73 files) |

Tasks: 28/28 pass `tasks.sh verify`. Ratchet: no regression (test_count 1034 ≥ 893, type_errors 0, lint errors 0).

## Deterministic lane
Delta since the previous check (048e890..HEAD) is two files (T-028). Deleted-test, hook-bypass and shortcut detectors re-run on that delta: clean. Rows covering earlier commits were run in the two previous checks and not repeated.

## Blocker
- **P0 (critic, confirmed, reproduced on main thread)** `packages/hub/src/approvals/engine.ts` SAFE_BASH_PATTERN: the option lookaheads use `.`, which stops at U+2028/U+2029; the argument class accepts those characters and bash treats them as ordinary word characters. `git log -1 --format=%H<U+2028> --output=OUT1` and `rg -e x<U+2028> --pre=unlink victim.txt` are auto-approved; the critic ran both in a scratch repo (file written, file deleted). Task T-029 added.

## Critic
Two reject critics (opus, high), tasks split between them so held-out checks cover every task; deviation from the one-critic contract, taken because a single critic stopped at 9/27 last run. Derived verdict: REJECT (1 confirmed reject-authority finding).
Held-out: 28/28 authored. 26 ok, T-028 failed (the blocker), T-025 not measurable (see below). T-005 ruling (spec-defect) reviewed and stands. LEGACY_SAFE_BASH_PATTERN_V3 confirmed byte-identical to the deployed pattern; upgrade path covered by tests.

## Advisory (not blocking)
- T-027: after a failed reply the inbox card shows the error and "Reply sent, waiting" together until the 65s timer (`stores/attention.ts:71`); unreproduced, code reading.
- T-017: WebSocket subscriptions have no refcount (`useWebSocket.ts:193`); unreproduced.
- T-021: key bar renders on finished sessions where input is dropped (`sessions/[id].vue:249`).
- T-022: spike doc records no devbox cleanup.
- T-028: git log/diff/show can run programs named in git config (pager, external diff, textconv); needs attacker-controlled config.

## Cannot verify
- T-025 layout at 390px (never measured in a browser after the change).
- Real phone keyboard and reconnect behaviour.
- ntfy delivery (not configured).

## Coverage
Deterministic 4/4 gates plus task verify; e2e partial. Recommendation: needs-human-review. Architectural fit, UX and business intent are not auto-verified.
