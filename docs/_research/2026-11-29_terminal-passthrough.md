---
title: 'Terminal Passthrough: Sharing Real Terminals Through claudeHQ'
date: 2026-11-29
tags: [agent, terminal, tmux, sessions, attach, mobile, security, xterm, claude-code]
status: complete
related: [remote-console-patterns, mobile-friendly-dashboard, console-redesign-implementation]
packages: [agent, hub, dashboard, shared]
---

# Terminal Passthrough: Sharing Real Terminals Through claudeHQ

## Summary

claudeHQ can become a true terminal passthrough, but only for terminals that live inside a multiplexer.
tmux is the right one: it is the only widely deployed tool that combines a server-side screen model, any
number of simultaneous clients, and a redraw for a client that joins late, and it is what the comparable
tools build on. A session started by hand in a plain terminal window cannot be taken over without root, and
no surveyed product does it; the workable route is the one already proposed, "Restart in claudeHQ"
(end the process, reopen the same conversation with `claude --resume` inside a tmux session the agent owns).

Recommendation: keep the tmux design that is partly built, fix five gaps in the output and input pipeline
that a real terminal exposes (viewer sizing, shared detach, keystroke rate limit, no replay, no audit), make
new sessions start inside tmux by default so restarts become rare, and keep the read-only conversation view
beside the terminal because phone users handle approvals and replies better in a chat-shaped view.

## Research Questions

1. Which mechanisms can share one live terminal between a desk and a phone, and which fit claudeHQ?
2. Can a session already running in a plain terminal be taken over without restarting it?
3. How do comparable tools give remote access to coding-agent sessions?
4. What does Claude Code itself guarantee about resuming, stopping and running under tmux?
5. What in the current agent, hub and dashboard has to change for real passthrough?

Not repeated here: phone shell, key bar and PWA (`mobile-friendly-dashboard`), and approvals
(`approval-request-handling`).

## Findings

### 1. Sharing mechanisms

Only tmux, GNU screen and zellij keep a parsed screen on the server, allow several clients at once, and can
repaint for a late joiner. The lighter tools do not: dtach relays raw bytes and "does not have a terminal
emulation layer" ([dtach README](https://raw.githubusercontent.com/crigler/dtach/master/README)); shpool
allows one client per session
([shpool README](https://raw.githubusercontent.com/shell-pool/shpool/master/README.md)). Web terminal servers
such as ttyd, gotty and upterm document putting tmux underneath when sharing is wanted
([ttyd examples](https://github.com/tsl0922/ttyd/wiki/Example-Usage)). Every one of these requires the
process to be started under it.

tmux 3.8 is installed on the laptop and the devbox. Points that matter for claudeHQ, tested locally by the
research agent on a throwaway socket:

- **Sizing.** With the default `window-size latest`, a 160x49 desk client and a 45x29 phone client made the
  window flip between the two sizes each time the other one typed. A client attached with
  `-f ignore-size` did not affect the size; it sees a cropped view of the larger window and can pan it with
  `refresh-client -U/-D/-L/-R` ([tmux man page](https://man.openbsd.org/tmux.1)).
- **Read-only.** `attach -r` is `read-only,ignore-size`. It is a client flag, not a permission: the socket is
  the whole security boundary.
- **Control mode** (`-C`) gives structured notifications and `pause-after` flow control, but output arrives
  per pane, octal-escaped, with no initial screen state
  ([Control Mode wiki](https://github.com/tmux/tmux/wiki/Control-Mode)), and Claude Code's fullscreen
  renderer breaks under `tmux -CC` ([fullscreen docs](https://code.claude.com/docs/en/fullscreen.md)). A
  normal client inside a PTY, which is what the agent now does, is the lower-risk path for xterm.js.
- **Sockets.** `-S` with a long path fails with "File name too long"; use `-L <name>`.

### 2. Taking over a plain terminal

There is no unprivileged route.

- reptyr, neercs, injcode, retty and gdb tricks all use ptrace, which Yama blocks at `ptrace_scope` 1
  ([Yama docs](https://www.kernel.org/doc/html/latest/admin-guide/LSM/Yama.html)); that is the value on this
  laptop.
- They move a process, they do not share it. reptyr's manual says "Attaching to a process with children
  doesn't work right" ([reptyr(1)](https://man.archlinux.org/man/reptyr.1.en)), and Claude Code always has
  children. `reptyr -T` keeps the tree but replaces the original window's pty master with `/dev/null`
  ([author's post](https://blog.nelhage.com/2014/08/new-reptyr-feature-tty-stealing/)).
- Terminal emulators: only wezterm's CLI works on a running window with no prior setup, and kitty only when
  remote control was enabled beforehand; both give polled snapshots, not a stream. foot (used on this
  laptop), alacritty and ghostty on Linux expose nothing
  ([ghostty discussion](https://github.com/ghostty-org/ghostty/discussions/2353)).

So an existing plain-terminal session has three honest options: hand it over from inside (`/bg`), restart it
under claudeHQ, or read it without controlling it.

### 3. How comparable tools do it

Three families ([details and sources](#sources)):

| Family            | Examples                                                                | Consequence                                            |
| ----------------- | ----------------------------------------------------------------------- | ------------------------------------------------------ |
| Own the PTY       | VibeTunnel (`vt` wrapper), CCManager, sshx, ttyd                        | Sessions must be born under the tool                   |
| Sit on tmux       | Claude Squad, Agentboard, Agent of Empires; Termius and Blink workflows | Any tmux window is reachable; attach as another client |
| Skip the terminal | Claude Code Remote Control, Happy remote mode, Conductor, Sculptor      | Chat UI over the SDK or vendor channel; no terminal    |

- No surveyed tool adopts a bare hand-started process. What exists: the session opts itself in
  (`/remote-control`, chat view only), the tool attaches as another tmux client (Agentboard discovers all
  tmux windows; VibeTunnel runs `tmux attach-session`), or a new process resumes the transcript (opcode,
  claude-code-webui).
- Users are told to prefix commands with a wrapper or to always start inside tmux.
- Screen-scraping TUIs has been abandoned: Omnara moved to the SDK and Coder's AgentAPI is deprecated.
- Phone experience, anecdotal: approvals and progress are "dramatically easier to read" in a chat view than
  in an SSH terminal; terminal complaints centre on typing and lag. The tools that are liked offer both
  views.

### 4. Claude Code behaviour

From the Claude Code docs:

- **Resume keeps the id.** `claude --resume <id>` reopens the same session with its conversation, model and
  permission mode. A tool call that was running when the old process ended is not rerun, and background
  shells and monitors are not restored ([sessions](https://code.claude.com/docs/en/sessions.md)).
- **Stopping from outside is undocumented for interactive sessions.** `claude stop` is documented for
  background sessions only. SIGTERM handling is documented only for `claude -p` (exit 143, turn left
  unfinished, SessionEnd hooks run, [headless](https://code.claude.com/docs/en/headless.md)). The restart
  action therefore relies on behaviour that must be tested, not assumed.
- **Two processes on one session can lose messages**, so "continue as a copy" must stay a fork and the
  restart must confirm the old process is gone first (the built code does both).
- **tmux settings Anthropic recommends:** `allow-passthrough on`, `focus-events on`, `extended-keys on`,
  `terminal-features 'xterm*:extkeys'`; without them Shift+Enter submits and notifications do not reach the
  outer terminal ([terminal config](https://code.claude.com/docs/en/terminal-config.md)). Fullscreen mode
  needs `mouse on` for wheel scrolling and leaves no conversation in tmux scrollback. Application
  synchronized output needs tmux 3.7 or later
  ([tmux CHANGES](https://raw.githubusercontent.com/tmux/tmux/master/CHANGES)); 3.8 is installed.
- **HTTP hook headers** only interpolate variables listed in `allowedEnvVars`
  ([hooks](https://code.claude.com/docs/en/hooks.md)); the hook token must stay in the hosted session's
  environment for approvals to work.

### 5. Current code: what real passthrough exposes

From the codebase analysis (file references are in the appendix notes):

| Area      | Today                                                                                                                                                                                                                                                                    | Problem for a real terminal                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Viewers   | One attach PTY per session; any viewer leaving detaches it for everyone (`sessions/[id].vue:197-204`)                                                                                                                                                                    | A phone closing the page drops the desk view of the same attach                    |
| Size      | Resize is last-writer-wins, and read-only grid tiles also resize (`daemon.ts:360-364`, `TerminalView.vue:42-45`); no tmux size policy is set                                                                                                                             | The phone shrinks the desk window, and tmux flips sizes as each side types         |
| Input     | Keystrokes are REST POSTs every 20 ms under a 100/min limit (`TerminalView.vue:17-38`, `server.ts:200-205`); input capped at 4096 chars with OSC/DCS/APC stripped                                                                                                        | Ordinary typing exceeds the limit; large pastes are cut                            |
| Output    | 100 ms batches, no backpressure, dropped while the agent is disconnected; `session:output` goes to every dashboard regardless of subscription (`server.ts:162-165`)                                                                                                      | A busy terminal floods all clients                                                 |
| Late join | No replay for any session type; attach and tmux sessions are not recorded                                                                                                                                                                                                | tmux repaints the current screen, but there is no history                          |
| Identity  | Terminals are stored as agent-view Claude sessions, forced `running`, and count against machine capacity (`dal.ts:76-85`, `routes/sessions.ts:157-160`)                                                                                                                  | Open shells block new sessions; "continue" and inbox reply would type into a shell |
| Stop      | `/stop` answers 202 and audits before the agent refuses a terminal                                                                                                                                                                                                       | Misleading success                                                                 |
| Security  | One shared dashboard token; attach, detach and keystrokes unaudited; project root checked when listing panes, not at attach or input; attaching joins the whole tmux session; PTY and `claude --bg` children inherit `CHQ_AGENT_TOKEN` (only the restart path strips it) | A dashboard login is a shell on every machine, with no trail                       |

Work already on `main` (not deployed): tmux pane discovery and attach, the restart action in the agent, and
their protocol messages. Not built: the hub route that sends `hub:session:rehost` (the agent's answer is
currently dropped) and the dashboard button.

## Analysis

- **tmux is the mechanism; a normal client in a PTY is the transport.** This matches the tools that work and
  avoids control mode's incompatibility with Claude Code's renderer.
- **Restart is the only adoption path, and it is lossy at one point.** The conversation survives; a tool call
  in flight and background shells do not. The action needs a confirmation that says so, and should refuse or
  warn when the session is mid-turn.
- **Prevention beats restart.** If terminals start inside tmux, nothing needs adopting. That is a shell or
  terminal-emulator setting on the user's machines, so it must be opt-in.
- **Exposing every tmux pane turns a dashboard login into a general shell.** That is the stated goal, but it
  raises the bar for the single shared token: audit, per-machine opt-in for the user's own tmux server, and a
  read-only mode become necessary, not optional.
- **Terminal and conversation views are complements.** Claude's fullscreen renderer keeps no scrollback in
  tmux, so the transcript view is the history; the terminal is the control surface.
- **Hosting everything in tmux would simplify the agent** (one identity, no `claude --bg` id discovery, no
  view-only mode) but needs tmux equivalents for exit codes, recording, kill and capacity. That is a later
  phase, after the passthrough path has been used for a while.

## Recommendations

1. **Finish the held work, with changes** (small): hub route and dashboard button for "Restart in
   claudeHQ"; before sending SIGTERM, refuse when the session reports `busy` unless the user confirms
   "interrupt the running turn"; never count kind `terminal` against capacity; refuse `/stop`, "continue"
   and inbox reply for terminals at the hub, not after the agent answers.
2. **Give the claudeHQ tmux server a config** (small): Anthropic's four options plus `mouse on`,
   `escape-time 0`, `history-limit 50000`, `status off`, and `window-size latest`. Apply it at server start
   from a file shipped in `deploy/`, not per session.
3. **Fix sizing** (small to medium): when another client is attached to the same tmux session, the dashboard
   client attaches with `-f ignore-size` and offers "Fit to this screen" to take over the size; read-only
   tiles attach with `-r` and never resize.
4. **Fix shared detach** (small): reference-count viewers per session in the hub or agent; detach the attach
   client only when the last viewer leaves.
5. **Move keystrokes to the WebSocket** (medium): the REST route with a 100/min limit cannot carry typing.
   Add a size-bounded input message on the existing dashboard socket, raise the paste cap, and add
   ACK-based flow control for output ([xterm.js guide](https://xtermjs.org/docs/guides/flowcontrol/)).
   Send `session:output` only to subscribed dashboards.
6. **Security baseline before exposing the user's own tmux server** (medium): strip `CHQ_AGENT_TOKEN` from
   every child environment; audit attach, detach and restart (not keystrokes); enforce the project-root
   check at attach and input; expose the `chq` socket by default and the `default` socket only with a
   per-machine opt-in in the agent config; add a read-only attach.
7. **Make new sessions shareable by default, opt-in** (small): an install flag that adds a `claude` shell
   function which, in an interactive terminal outside tmux, starts the command in a new session on the `chq`
   socket. Guard against nested tmux, non-interactive shells, IDE terminals and subcommands such as `-p`,
   `agents`, `attach` and `daemon`.
8. **Keep both views** (small): on a tmux-hosted Claude session, add a Conversation tab beside the terminal
   (the transcript reader already exists). On a phone, default to Conversation with the action bar, one tap
   to the terminal.
9. **Later, as its own plan:** host hub-launched and background sessions in tmux too, with recording through
   the attach stream or `pipe-pane`.

Suggested order: 1, 2, 3 and 4 together (they make what is built safe to use), then 5, then 6 before turning
on the default socket, then 7 and 8.

## Risks

| Risk                                                                                                                                  | Severity | Mitigation                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| SIGTERM to an interactive Claude session is undocumented; a restart could lose more than the running turn                             | High     | Test on a throwaway session first; confirm the process exited before resuming; never SIGKILL (built that way) |
| A dashboard token now grants a shell on every agent machine                                                                           | High     | Recommendation 6; keep the hub on the tailnet; consider a second factor for attach                            |
| Phone resizes or detaches the desk terminal                                                                                           | Medium   | Recommendations 3 and 4                                                                                       |
| Typing is throttled or dropped by the REST rate limit                                                                                 | Medium   | Recommendation 5                                                                                              |
| Android keyboards mis-handle composition in xterm.js (open since 2022, [issue 3600](https://github.com/xtermjs/xterm.js/issues/3600)) | Medium   | Keep the plain input box and key bar as the primary phone input                                               |
| Shell wrapper changes how `claude` starts on the user's machines (scrollback, copy and paste, key bindings)                           | Medium   | Opt-in flag; dedicated socket and config so the user's own tmux is untouched                                  |
| Transcript reader depends on an internal file format                                                                                  | Low      | Tolerant parser (built); view degrades to fewer messages                                                      |
| Two clients typing at once interleave                                                                                                 | Low      | Inherent to shared terminals; show who else is attached                                                       |

## Sources

- [tmux man page](https://man.openbsd.org/tmux.1), [Control Mode wiki](https://github.com/tmux/tmux/wiki/Control-Mode), [CHANGES](https://raw.githubusercontent.com/tmux/tmux/master/CHANGES) — client flags, sizing, control mode, synchronized output
- [dtach README](https://raw.githubusercontent.com/crigler/dtach/master/README), [shpool README](https://raw.githubusercontent.com/shell-pool/shpool/master/README.md), [ttyd examples](https://github.com/tsl0922/ttyd/wiki/Example-Usage) — lighter alternatives and their limits
- [Yama](https://www.kernel.org/doc/html/latest/admin-guide/LSM/Yama.html), [reptyr(1)](https://man.archlinux.org/man/reptyr.1.en), [reptyr TTY stealing](https://blog.nelhage.com/2014/08/new-reptyr-feature-tty-stealing/) — taking over a running process
- [ghostty discussion 2353](https://github.com/ghostty-org/ghostty/discussions/2353) — emulator remote control
- Claude Code docs: [sessions](https://code.claude.com/docs/en/sessions.md), [agent view](https://code.claude.com/docs/en/agent-view.md), [headless](https://code.claude.com/docs/en/headless.md), [terminal config](https://code.claude.com/docs/en/terminal-config.md), [fullscreen](https://code.claude.com/docs/en/fullscreen.md), [hooks](https://code.claude.com/docs/en/hooks.md), [env vars](https://code.claude.com/docs/en/env-vars.md), [remote control](https://code.claude.com/docs/en/remote-control)
- [VibeTunnel forwarder](https://github.com/amantus-ai/vibetunnel/blob/main/docs/forwarder.md), [multiplexer integration](https://github.com/amantus-ai/vibetunnel/blob/main/web/docs/multiplexer-integration.md), [security](https://github.com/amantus-ai/vibetunnel/blob/main/docs/security.md) — PTY-owning design that also attaches to tmux
- [Agentboard](https://github.com/gbasin/agentboard), [opcode](https://github.com/winfunc/opcode), [HAPI](https://github.com/tiann/hapi), [AgentAPI](https://github.com/coder/agentapi) — tmux discovery, transcript resume, dual views, deprecated scraping
- [oh-my-zsh tmux plugin](https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/plugins/tmux/tmux.plugin.zsh), [zellij integration](https://zellij.dev/documentation/integration.html) — autostart guards
- [xterm.js flow control](https://xtermjs.org/docs/guides/flowcontrol/), [xterm.js issue 3600](https://github.com/xtermjs/xterm.js/issues/3600) — backpressure and Android input
- [Remote Control from a phone, one user's account](https://dev.to/shimo4228/claude-code-from-iphone-plugging-3-holes-in-remote-control-17cf) — chat versus terminal on a phone (anecdotal)

## Appendix

### A. Not verified

- How an interactive Claude Code process handles SIGTERM or SIGHUP (transcript flush, SessionEnd hooks).
- Whether `claude stop` accepts an interactive session.
- A TUI coding agent under tmux 3.8 viewed through xterm.js was not tested hands-on; the tmux guidance is
  from documentation and changelogs.
- Ubuntu's default `ptrace_scope` from a primary source; the Arch value was read on this machine.
- reptyr's behaviour in practice (no surveyed product uses it); CRIU with TUI apps.
- Most phone-UX specifics come from individual project issues, not xterm.js documentation.
- Product descriptions are mostly vendor-written; nothing was run.

### B. State of the build when this was written

- Deployed: transcript read (`GET /api/sessions/:id/transcript`), "continue as a copy"
  (`POST /api/sessions/:id/continue`), conversation view on view-only sessions.
- Committed, not deployed: tmux pane discovery and tmux attach in the agent (8ea0c3a), restart action in the
  agent with protocol messages (eec0919).
- Held: hub route and dashboard button for restart; everything in Recommendations 2 to 8.

### C. Detailed notes

The four agents' full notes, with per-claim file and URL references, were written to the session scratchpad
(`research-tp-mechanisms.md`, `research-tp-products.md`, `research-tp-codebase.md`); the scratchpad is
temporary, so anything needed later should be copied from this document.
