---
result: CONDITIONAL
ts: 2026-11-30T05:06:27Z
ref: 6e598a2
scope: plan
plan: terminal-passthrough
---

# Check: terminal-passthrough

## Summary

Re-check after T-022..T-024. Every deterministic gate passes, all 24 tasks verify, all 24 critic held-out checks
pass, and the reject critic returns LGTM. The verdict is CONDITIONAL, not PASS, because the spec's manual checks
and three survey cannot-verify items need a person on real hosts, and the advisory findings below remain open.

## Gates

| Gate | Result |
|---|---|
| type-check | pass |
| lint | pass, 0 errors, 8 warnings |
| tests (full, per package, Node 24) | pass: shared 198, agent 330, hub 711, dashboard 113 |
| build | pass |

## Tasks (plan scope)

T-001..T-024 verify ok (24/24).

## Held-out checks (critic-authored, plan scope)

24/24 ok. T-013's held-out is thin (64 KiB cap covered by the verify grep only). T-023's daemon side was checked by reading code.

## Cannot verify (survey)

- Spec §Verification manual checks: rehost on a throwaway session (old process exits, `claude --resume` reopens inside `tmux -L chq`, approvals still reach the hub); desk + phone on one tmux session (desk size holds, phone close leaves desk attached); large `cat` keeps the dashboard responsive.
- A chq tmux server started by a pre-T-015 agent may still hold CHQ_AGENT_TOKEN in its global environment: run `tmux -L chq show-environment -g | grep CHQ_AGENT_TOKEN` on deployed hosts and restart the chq server if it appears.
- WebGL context loss may leave a blank terminal (no onContextLoss handler).

## Findings

### Critical (blocks)

LGTM

### Major

LGTM

### Minor

- packages/dashboard/app/pages/sessions/[id].vue:78-80: maybeAttach keeps res.sharedSize but drops res.mode, so a page that attaches over a live read-only PTY stays in control mode and shows input `tmux -r` drops (critic A-1, adjacent to T-023).
- packages/hub/src/ws/dashboard-handler.ts handleInput: read-only is not enforced server-side; T-024 hides the controls only in the browser.
- packages/hub/src/ws/flow-control.ts:92-106 + agent session.ts MAX_PAUSE_MS: hub `paused` desyncs after the agent's 30 s auto-resume; a stalled dashboard loses backpressure.
- packages/hub/src/ws/attach-viewers.ts:78-97: last-viewer detach is dropped if the agent socket is down when the grace fires.
- packages/agent/src/daemon.ts withTmuxOverride: inbox reply/continue into a tmux pane skips checkPaneRoot; packages/agent/src/tmux-attach.ts:79 skips the project-root check for the chq socket.
- packages/dashboard/app/pages/sessions/[id].vue:60-70: "Fit to this screen" never appears after a 202 attaching reply.
- No TerminalView component test; T-023 tests the extracted helper, not handleBgAttach end to end.

### Info

- session:ack creates counters for unsubscribed ids; no /rehost in-flight guard; ConversationPanel has no sessionId watcher.
- Diff range carries b7d57ed (hook rate-limit bucket) from outside this plan (critic A-2).
- Untracked `packages/hub/src/__tests__/zz-critic-heldout.test.ts` and `packages/hub/src/approvals/zz-critic-old/` predate this check; they still run in the hub suite.

## Ratchet

Not computed: `docs/sweeps/ratchet.json` absent.

## Critic

reject, effort high: LGTM (derived LGTM; 0 confirmed reject findings, 2 advisory).

## Security posture

check-registry-validate 0, startup-validate --strict 0. No injection, token-leak or auth-gap defect found.

## Automation coverage

Deterministic 4/4; e2e_coverage: skipped (no rendered-browser run). Recommendation: needs-human-review.

## Before merge

- Do the spec §Verification manual checks and the chq tmux environment check on deployed hosts.

## Later

- Page adopts the attach mode the hub returns (critic A-1).
- Hub enforces read-only for session:input.
- Flow-control resync after agent auto-resume; retry or clear last-viewer detach on agent reconnect.
