---
status: active
priority: P1
created: 2026-11-29
ship: manual
---

# Terminal Passthrough

## Goal

Make claudeHQ a usable passthrough to real terminals that live in tmux, so a desk and a phone can share one
live Claude Code or shell session. Tmux pane discovery, tmux attach and the agent side of "Restart in
claudeHQ" are already on `main` (8ea0c3a, eec0919) but not safe to deploy. This plan finishes the restart
path, fixes the gaps a real terminal exposes (viewer sizing, shared detach, keystroke rate limit, unbounded
output, no audit), sets a security baseline before the user's own tmux server is exposed, adds an opt-in way
to start new terminals inside tmux, and keeps the conversation view beside the terminal. Source:
`docs/_research/2026-11-29_terminal-passthrough.md`, Recommendations 1–8.

## Outcomes

- A user can restart a terminal-run Claude session inside claudeHQ's tmux server from the session page. The
  hub refuses while the session is working unless the user confirms interrupting the turn, and audits the
  restart → T-002, T-003, T-004
- Terminals never count toward machine capacity, and `/stop`, `/continue` and inbox reply refuse them at the
  hub with a 4xx → T-001
- A phone and a desk can watch the same tmux session: the phone does not resize the desk window unless the
  user taps "Fit to this screen", read-only tiles and read-only attaches never resize, and the attach
  survives until the last viewer leaves → T-005, T-006, T-007, T-008, T-009
- Ordinary typing and 64 KiB pastes reach the terminal without hitting the REST rate limit; output reaches
  only subscribed dashboards and pauses the agent PTY when a dashboard falls behind → T-010, T-011, T-012,
  T-013, T-014
- Child processes no longer inherit `CHQ_AGENT_TOKEN`; attach and input re-check the project root; the
  user's `default` tmux socket appears only when the machine opts in; attach and detach are audited → T-015,
  T-016, T-017, T-018
- With `install-agent.sh --shell-wrapper`, typing `claude` in an interactive terminal starts it in the `chq`
  tmux server, so it is shareable without a restart; a Claude session page offers a Conversation tab, which
  phones open by default → T-019, T-020

## Out of scope

- Hosting hub-launched and `claude --bg` sessions in tmux, recording through `pipe-pane` (research Rec 9,
  its own plan)
- Limiting an attach to a single pane instead of the whole tmux session it belongs to
- A second factor for attach, per-user identities, auditing keystrokes
- Taking over a process in a plain terminal (ptrace/reptyr); research §2 rules it out
- Android IME composition fixes in xterm.js (keep the input box and key bar as primary phone input)

## Assumptions

- Scope is Recommendations 1–8 (user chose this in the interview).
- "Busy" means the agent-view state `agent_status = 'working'`.
- Viewer counting lives in the hub and is driven by WebSocket `session` subscriptions, with a 5 s grace
  before detaching; the dashboard stops calling `/detach` on unmount.
- "Fit to this screen" clears `ignore-size` on the agent's own tmux client (`refresh-client -f
'!ignore-size'`) rather than resizing the window manually.
- Flow-control watermarks: pause above 512 KiB unacked, resume below 128 KiB; dashboards ACK every 64 KiB
  written. A dashboard that has never sent an ACK is not counted, so old clients cannot stall a session.
- The `default` socket opt-in is `exposeDefaultTmuxSocket` in the agent config (default false); the `chq`
  socket is always exposed.
- The Conversation tab shows on every agent-view session whose kind is not `terminal` (tmux-hosted and
  background alike); on a coarse-pointer or narrow viewport it is the default tab.
- The shell wrapper targets bash and zsh; other shells are untouched.

## Verification

- `bash /home/lasswellt/.claude/plugins/cache/blitz/blitz/3.16.0/scripts/tasks.sh verify terminal-passthrough <id>`
  per task; `/blitz:check --scope plan terminal-passthrough` before ship
- Hub/agent test commands prefix Node 24 on PATH (better-sqlite3 ABI; see memory `node24-for-tests`)
- Manual, on a throwaway session before deploy (research Risk 1, Appendix A): restart an interactive Claude
  session from the dashboard and confirm the old process exits, `claude --resume` reopens the same id
  inside `tmux -L chq`, and approvals still reach the hub
- Manual: open one tmux session on a desk browser and a phone; type on both; the desk size holds; close the
  phone tab and the desk view stays attached
- Manual: `cat` a large file in an attached terminal; the dashboard stays responsive
