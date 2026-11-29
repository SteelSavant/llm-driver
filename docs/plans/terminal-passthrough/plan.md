# Terminal Passthrough: Plan

## Architecture

tmux is the sharing mechanism and a normal tmux client inside an agent-owned PTY is the transport, as built
in 8ea0c3a. Control mode (`tmux -CC`) was rejected: output arrives per pane with no initial screen, and Claude
Code's fullscreen renderer breaks under it (research §1). ptrace-based takeover was rejected: Yama blocks it,
and it moves a process rather than sharing it (§2). Sessions started in a plain terminal reach claudeHQ in two
ways: restart (`claude --resume` inside `tmux -L chq`) or, going forward, the opt-in shell wrapper that
starts them in tmux to begin with.

Work runs in the research doc's order:

1. **Make what is built safe** (T-001–T-009): hub-side guards for terminals, the restart route and button,
   a shipped tmux config, size-neutral and read-only attaches, and a hub refcount so one viewer leaving does
   not detach the others.
2. **Input and output** (T-010–T-014): output goes only to subscribers; keystrokes move from the
   rate-limited REST route to the dashboard WebSocket; ACK-based flow control (xterm.js guide) pauses the
   agent PTY. Pausing the tmux client's PTY makes tmux back off for that client only.
3. **Security baseline** (T-015–T-018): token stripped from child environments, project-root check at
   attach and input, `default` socket opt-in, audit of attach and detach. T-017 must ship before any deploy,
   because the code on `main` exposes the `default` socket on every machine.
4. **Prevention and views** (T-019–T-020): opt-in `claude` shell function, Conversation tab.

Tradeoffs chosen:

- Viewer refcount **in the hub** (by WebSocket subscription), not in the agent. The hub knows which
  dashboards are watching; the agent sees one attach. REST `/detach` stays for explicit use.
- Flow control **pauses the agent PTY**. Dropping output at the hub was rejected because it corrupts the
  terminal state.
- Fit to screen uses **`refresh-client -f '!ignore-size'`** on the agent's own client. `window-size manual`
  with `resize-window` was rejected because it fights `window-size latest` for the user's own clients.
- Busy-session restart is **refused at the hub** (409) and retried with `{interrupt:true}` after a second
  confirmation; the agent keeps its SIGTERM-only, never-SIGKILL behaviour.

## File map

| Path                                                                    | Change                                                                                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/protocol.ts`                                       | attach `mode`, `agent:bg:attached.sharedSize`, `hub:session:fit`, `session:input`, `session:ack`, `hub:session:flow` |
| `packages/shared/src/config.ts`                                         | `exposeDefaultTmuxSocket`                                                                                            |
| `packages/hub/src/routes/sessions.ts`                                   | terminal guards, capacity exclusion, `/rehost`, `/fit`, attach mode, attach/detach audit                             |
| `packages/hub/src/routes/attention.ts`                                  | inbox reply refuses terminals                                                                                        |
| `packages/hub/src/ws/agent-handler.ts`                                  | handle `agent:session:rehosted`; output to subscribers                                                               |
| `packages/hub/src/server.ts`                                            | wire subscriber sender into AgentHandler                                                                             |
| `packages/hub/src/ws/attach-viewers.ts` (new)                           | per-session viewer refcount with grace detach                                                                        |
| `packages/hub/src/ws/flow-control.ts` (new)                             | unacked-byte watermarks, `hub:session:flow`                                                                          |
| `packages/hub/src/ws/dashboard-handler.ts`                              | viewer hooks, `session:input`, `session:ack`                                                                         |
| `packages/agent/src/tmux.ts`                                            | attach flags (`-r`, `-f ignore-size`), fit and list-clients builders                                                 |
| `packages/agent/src/tmux-attach.ts` (new)                               | `planTmuxAttach`, `checkPaneRoot`                                                                                    |
| `packages/agent/src/daemon.ts`                                          | fit, flow, read-only resize, root check, socket opt-in                                                               |
| `packages/agent/src/rehost.ts`                                          | start chq server with `-f deploy/tmux/chq.conf`                                                                      |
| `packages/agent/src/session.ts`                                         | `pause()`/`resume()`, 64 KiB input cap, `childEnv`                                                                   |
| `packages/agent/src/attach-pool.ts`                                     | route flow messages to sessions                                                                                      |
| `packages/agent/src/child-env.ts` (new)                                 | `childEnv()` strips `CHQ_AGENT_TOKEN`                                                                                |
| `packages/agent/src/agent-view.ts`                                      | `claude --bg` execFile uses `childEnv`                                                                               |
| `deploy/tmux/chq.conf` (new)                                            | chq tmux server options                                                                                              |
| `deploy/shell/claude-tmux.sh` (new)                                     | opt-in `claude()` function with guards                                                                               |
| `scripts/install-agent.sh`                                              | `--shell-wrapper` flag                                                                                               |
| `scripts/test-claude-tmux.sh` (new)                                     | wrapper guard tests with stubbed tmux/claude                                                                         |
| `packages/dashboard/app/pages/sessions/[id].vue`                        | restart button, fit, read-only toggle, no unmount detach, Conversation tab                                           |
| `packages/dashboard/app/stores/sessions.ts`                             | `rehostSession`, `fitSession`, attach mode                                                                           |
| `packages/dashboard/app/components/terminal/TerminalView.vue`           | read-only never resizes; WS input; ACK                                                                               |
| `packages/dashboard/app/composables/useTerminal.ts`                     | write callback for ACKs                                                                                              |
| `packages/dashboard/app/components/session/ConversationPanel.vue` (new) | transcript panel extracted from the page                                                                             |

## Coverage

| Outcome                          | Protocol/Config   | Hub                   | Agent                  | Dashboard | Infra                 | Test                  |
| -------------------------------- | ----------------- | --------------------- | ---------------------- | --------- | --------------------- | --------------------- |
| Restart in claudeHQ              | ✓ built (eec0919) | ✓ T-002               | ✓ built, T-004         | ✓ T-003   | ✓ T-004               | ✓ T-002, T-003, T-004 |
| Terminal guards                  | n/a               | ✓ T-001               | ✓ built (refuses stop) | n/a       | n/a                   | ✓ T-001               |
| Shared viewing (size, detach)    | ✓ T-005           | ✓ T-007, T-008        | ✓ T-005, T-006         | ✓ T-009   | ✓ T-004 (window-size) | ✓ T-005–T-009         |
| Input and output                 | ✓ T-011           | ✓ T-010, T-011, T-012 | ✓ T-013                | ✓ T-014   | n/a                   | ✓ T-010–T-014         |
| Security baseline                | ✓ T-017           | ✓ T-018               | ✓ T-015, T-016, T-017  | n/a       | n/a                   | ✓ T-015–T-018         |
| Shareable by default, both views | n/a               | n/a                   | n/a                    | ✓ T-020   | ✓ T-019               | ✓ T-019, T-020        |

No gaps. "Restart" has a manual check in spec §Verification, because how an interactive Claude process
handles SIGTERM is not documented (research Appendix A).

## Risks

- **SIGTERM to interactive Claude is undocumented** (research Risk 1, High). The agent already confirms exit
  and never SIGKILLs; the restart still needs a manual test on a throwaway session before deploy (spec
  §Verification).
- **A dashboard token is a shell on every agent machine** (High). T-015–T-018 are the baseline. T-017 must
  land before deploy: `TMUX_SOCKETS` on `main` exposes `default` everywhere. The hub stays on the tailnet.
  A second factor is out of scope.
- **Attaching joins the whole tmux session**, not one pane. Accepted for now (out of scope); the root check
  in T-016 limits which panes can be targeted.
- **Flow control and old clients**: a dashboard that never ACKs must not pause a session. T-012 counts only
  clients that have ACKed at least once.
- **Shell wrapper changes how `claude` starts** (Medium). It is opt-in, uses its own socket and config, and
  falls through for IDE terminals, nested tmux, non-interactive shells and subcommands.
- **SPIDR soft warnings** (4 files): T-013 (agent session plumbing: session.ts, attach-pool.ts, daemon.ts +
  test) and T-015 (child-env.ts, session.ts, agent-view.ts + test). Each is one behaviour; accepted, no split.
- **Hidden wiring**: T-008, T-010 and T-012 may need small edits in `server.ts` or `agent-handler.ts`
  beyond their listed files to connect the events.
- **Research claim corrected**: the doc says `session:output` goes to every dashboard. Confirmed:
  `agent-handler.ts:306` calls `broadcastToDashboard`, which maps to `DashboardHandler.broadcast`.
  `broadcastToSubscribers` already exists and is reused (T-010).

## Solutions consulted

- `docs/solutions/inbox-and-top-fixes.md`: not matched on tags/files for tmux, terminal or attach; no effect.
- `docs/plans/BACKLOG.md`: absent.

## Research

- `docs/_research/2026-11-29_terminal-passthrough.md` (ingested as `--from-research`; no agents spawned).
  Spot-checked against `daemon.ts`, `tmux.ts`, `rehost.ts`, `session.ts`, `routes/sessions.ts`,
  `ws/agent-handler.ts`, `ws/dashboard-handler.ts`, `TerminalView.vue` and `sessions/[id].vue` before the
  line references above were written.
