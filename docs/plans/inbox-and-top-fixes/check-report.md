---
result: CONDITIONAL
ts: 2026-11-28T21:45:16Z
ref: e8a46b280d2436f1e89273959017d034c76d5b82
scope: plan
plan: inbox-and-top-fixes
---
# Check report: inbox-and-top-fixes

`[check] CONDITIONAL scope=plan ref=e8a46b2 gates=4/4 findings=C0/M0/m7 critic=LGTM e2e=partial`

## Gates
| Gate | Result |
|---|---|
| type-check | pass |
| lint | pass (0 errors, 8 warnings) |
| build | pass |
| test | pass (1046 tests, 73 files) |

Tasks: 29/29 pass `tasks.sh verify`. Ratchet: no regression (test_count 1046 ≥ 893, type_errors 0, lint errors 0).

## Deterministic lane
Delta since the previous check (ad60225..HEAD) is two files (T-029). Deleted-test and shortcut detectors re-run on that delta: clean. Rows covering earlier commits ran in previous checks and were not repeated.

## Critic
One reject critic (opus, high) on T-028 and T-029: LGTM, no confirmed reject-authority finding. 105 candidate commands tested against the safe-bash pattern and executed under bash where accepted; none wrote, deleted or ran an attacker-chosen program with default config. Held-out for T-028 and T-029 ok (V3 and V4 legacy literals byte-identical to the patterns at 048e890 and c27ef0f; upgrade replaces untouched rows and keeps edited ones). Held-out results for the other 27 tasks are carried from the run at ad60225 (26 ok, T-025 not measurable); their code is unchanged since. Deviation: the critic did not re-author those 27.

## Why CONDITIONAL, not PASS
Unresolved cannot_verify items:
- T-025 layout at 390px has never been measured in a browser after the change.
- Real phone keyboard and reconnect behaviour.
- ntfy delivery (not configured).

## Advisory (not blocking)
- Safe-bash: `rg -z/--search-zip` runs a decompressor from PATH (fixed program, harmless by default).
- Safe-bash: `git log --show-signature` runs the configured gpg program on signed commits; `--ext-diff`, `--textconv` and hooks run programs named in git config. All need existing config.
- T-027: after a failed reply the inbox card may show the error and "Reply sent, waiting" together until the 65s timer (`stores/attention.ts:71`); unreproduced.
- T-017: WebSocket subscriptions have no refcount (`useWebSocket.ts:193`); unreproduced.
- T-021: key bar renders on finished sessions where input is dropped (`sessions/[id].vue:249`).
- T-022: spike doc records no devbox cleanup.
- trustProxy default trusts private ranges; set CHQ_TRUST_PROXY in production.

## Coverage
Deterministic 4/4 gates plus task verify; e2e partial. Recommendation: needs-human-review. Architectural fit, UX and business intent are not auto-verified.
