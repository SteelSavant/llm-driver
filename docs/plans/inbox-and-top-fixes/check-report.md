---
result: FAIL
ts: 2026-11-28T19:51:11Z
ref: 048e890807347c7e422244e2d6dbee3bd4a42ca4
scope: plan
plan: inbox-and-top-fixes
---

# Check report: inbox-and-top-fixes

## Summary

Gates green, 27/27 tasks verify, deterministic rows clean, but the reject critic confirmed one P1 in T-005: the default safe-bash auto-approve rule can be bypassed by quoting or escaping a destructive `find` action. T-028 added. This rule is live on the deployed hub.

## Gates

| Gate | Result |
|---|---|
| type-check (`pnpm type-check`, project script; no toolchain row) | pass |
| lint | pass, 0 errors, 8 warnings |
| tests (full) | pass, 1016/1016 in 73 files |
| build | pass, 4/4 |
| e2e | partial: live smoke and inbox reply round-trip passed on the previous deploy; T-023 to T-027 are not deployed and T-025 is not measured in a browser |

## Tasks

T-001 to T-027: `tasks.sh verify` ok at 048e890807347c7e422244e2d6dbee3bd4a42ca4. T-028: open.

## Findings

### Critical (blocks)

- `packages/hub/src/approvals/engine.ts:177`: P1 (critic, reject authority, confirmed by probe on a freshly seeded DB and by reading the pattern). The lookahead blocks `-exec`/`-delete` etc. only as bare tokens; quotes and backslashes are allowed characters. `find . '-delete'`, `find . \\-delete` and `find . -name '*.ts' '-exec' rm -rf '{}' +` are auto-approved. Spec outcome "safe-bash rule matches single safe commands only" unmet. → T-028

### Minor / advisory

- T-005: abbreviated long options (`git diff --outpu=FILE`, `rg --pr=CMD`) pass the `--output`/`--pre` block; not reproduced against the real tools. Folded into T-028.
- T-023: one tool call longer than 10 minutes with no hook events is flagged stalled until its next hook fires.
- T-024: if the agent's "blocked" snapshot arrives before the Stop hook, the second item and notification still occur (order not covered by tests).
- T-026: real `NotebookEdit` input uses `notebook_path`, so "remember" creates no rule for it (fails safe); the test uses `file_path`.
- Carried from the previous report: default `trustProxy` trusts private ranges; wake reconnect skipped when the socket reports OPEN; terminal input POST errors swallowed; fork fallback skips the root check for unlisted sessions.

## Critic

REJECT (opus, high). Stopped at its turn limit and was resumed once; held-out checks ran for 9 of 27 tasks (T-005 failed; T-012, T-015, T-016, T-023, T-024, T-026, T-027 ok), 18 not checked. An incomplete `held_out[]` is itself a REJECT.

## Ratchet

No regression.

## Security posture

`check-registry-validate` 0. `startup-validate --strict` 2: schema finding in blitz's own `.cc-sessions/test-journal.meta.json`; no injection.

## Not verified

T-025 layout at 390 px; soft keyboard and lock/unlock reconnect on a real phone; ntfy delivery; multi-line reply live.

## Next

`/blitz:build inbox-and-top-fixes` (T-028), deploy, measure T-025 on the deployed site, re-check.
