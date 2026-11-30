---
result: FAIL
ts: 2026-11-30T04:52:11Z
ref: b7d57ed
scope: plan
plan: terminal-passthrough
---

# Check: terminal-passthrough

## Summary

All deterministic gates pass and all 21 tasks verify. The survey lenses found one unmet spec outcome and two
confirmed correctness defects. All three are logic errors, which `--fix` must not auto-fix, so they are added as
T-022, T-023 and T-024. The reject critic was not spawned because confirmed findings already fail the check
(same ruling as inbox-and-top-fixes).

## Gates

| Gate | Result |
|---|---|
| type-check (`pnpm type-check`) | pass |
| lint (`pnpm lint`) | pass, 0 errors, 8 warnings |
| tests (full, per package, Node 24) | pass: shared 198, agent 325, hub 708, dashboard 113 |
| build (`pnpm build`) | pass |

## Tasks (plan scope)

T-001..T-021 verify ok (21/21). T-022..T-024 added open by this check.

## Findings

### Critical (blocks)

LGTM

### Major

- packages/hub/src/scheduler.ts:23, packages/hub/src/scheduler/placement.ts:84: P1 spec outcome "Terminals never count toward machine capacity" is unmet. Both count every `status='running'` row, so tmux panes take slots and block queued work. Only POST /api/sessions filters. → T-022
- packages/agent/src/daemon.ts:772-773, packages/hub/src/routes/sessions.ts:494,498: P1 a second attach with a different mode reuses the PTY (`AttachPool.attach` is a no-op) but overwrites `tmuxAttached` and `attachModes`. A read-only tile over a control page drops resizes and makes /fit return 409. A control page over a read-only PTY loses keystrokes to `tmux -r`. → T-023
- packages/dashboard/app/pages/sessions/[id].vue:532: P2 with "Read only: on", `TerminalInput` (text box, y/n, Ctrl-C) still sends input. Only `TerminalKeyBar` is gated. → T-024

### Minor

- packages/hub/src/ws/flow-control.ts:92-106 + packages/agent/src/session.ts (MAX_PAUSE_MS): after the agent's 30 s auto-resume the hub still thinks it is paused and never re-sends pause, so a stalled dashboard loses backpressure.
- packages/hub/src/ws/attach-viewers.ts:78-97: last-viewer detach is fire-and-forget. If the agent socket is down when the grace fires, the tmux attach client is left alive.
- packages/agent/src/daemon.ts:812-846 (withTmuxOverride): inbox reply/continue into a tmux pane skips `checkPaneRoot` and the default-socket opt-in re-check that `handleBgAttach` applies.
- packages/agent/src/tmux-attach.ts:79: the project-root check is skipped for the `chq` socket. Panes started by the shell wrapper outside `defaultCwd` are attachable.
- packages/dashboard/app/pages/sessions/[id].vue:60-70: on a 202 `attaching` reply `sharedSize` stays null, so "Fit to this screen" never appears for the page's lifetime.
- packages/dashboard/app/components/terminal/TerminalView.vue:59-65: no component test mounts TerminalView. Read-only no-resize, 64 KiB chunking and ACK batching are proven by grep only.

### Info

- ConversationPanel has no `sessionId` watcher and no in-flight guard on overlapping loads.
- session:ack creates flow counters for any sessionId without a subscription check; session:input has no per-client rate limit (authenticated dashboards only).
- No in-flight guard for concurrent /rehost of the same session.
- Diff carries unrelated server.ts reformatting and b7d57ed (hook rate-limit bucket).
- Untracked `packages/hub/src/__tests__/zz-critic-heldout.test.ts` and `packages/hub/src/approvals/zz-critic-old/` are leftovers from an earlier critic run; they are counted in hub's 708 tests.

## Cannot verify (survey)

- A chq tmux server started by a pre-T-015 agent may still hold CHQ_AGENT_TOKEN in its global environment (needs `tmux -L chq show-environment -g` on deployed hosts).
- Interactive Claude exits on SIGTERM during rehost (spec manual check).
- WebGL context loss leaves a blank terminal (no onContextLoss handler).

## Ratchet

Not computed this run (FAIL on findings precedes ratchet).

## Critic

skipped: confirmed spec failures already fail the check.

## Security posture

check-registry-validate 0, startup-validate --strict 0. No injection or token-leak defect found by the security lens.

## Automation coverage

Deterministic 4/4 gates; e2e_coverage: skipped (rendered surfaces untested in a browser; manual checks in spec §Verification outstanding). Recommendation: needs-human-review.

## Before merge

- Build T-022, T-023, T-024, then re-check.
- Manual checks in spec §Verification (rehost on a throwaway session, desk+phone sizing, large `cat`).
