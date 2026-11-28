---
title: 'Response Monitoring & Auto-Continue: Attention Inbox, Quick Reply, and Policy-Driven Continuation'
date: 2026-11-28
tags:
  [
    hooks,
    attention,
    notifications,
    auto-continue,
    agent-view,
    stop-hook,
    async-rewake,
    channels,
    ntfy,
    web-push,
    blitz-cc,
  ]
status: complete
related:
  - 2026-03-15_approval-request-handling.md
  - 2026-03-15_remote-console-patterns.md
  - /home/lasswellt/Projects/homelab/docs/research/2026-11-27_devbox-management-web-and-laptop.md
packages: [shared, hub, agent, dashboard]
---

# Response Monitoring & Auto-Continue

## Summary

**The goal.** claudeHQ should know when any Claude Code session is waiting on a human, and why:

- it finished its turn,
- it asked a question,
- it needs a permission,
- it went idle,
- it died on an API error, or
- it stalled.

It should then tell the user, let them reply in one tap, and, when a policy allows, continue the work itself. This is what blitz-cc does inside a single repo.

**blitz-cc detects waiting from hooks, not from screen scraping:**

- `Notification` events (`idle_prompt`, `permission*`, `elicit*`) go to `inbox.jsonl`.
- `Stop` sets the session to `state: idle`.
- `PostToolBatch` sets `state: working` and dismisses the session's own pending items.
- `StopFailure` adds a `hook_failure` item.
- The `claude agents --json` overlay adds `waitingFor` and `state: blocked`.

**blitz-cc continues work in two ways:**

- **Inside the session:** a Stop hook that exits 2 (`stop-gate.sh`) forces another turn with the failing check's output as the reason.
- **From outside:** a fresh `/blitz:next --loop` tick (from `/loop`, `ScheduleWakeup`, a Routine or a shell `claude -p` loop) does the next unit of work.

Its mailbox is passive: it is only read on the next `SessionStart` or `/blitz:*` command. It never wakes a waiting session.

**Safety limits in blitz-cc:**

- the gate stands down when `stop_hook_active` is true,
- terminal markers (`LOOP_DONE|LOOP_ESCALATE|LOOP_DEFER|BLOCKED:|ESCALATE:`),
- a running-background-tasks deferral,
- `max_blocks` capped at 4, under the platform cap of 8,
- a `.cc-sessions/STOP` kill switch that fails closed,
- a loop circuit breaker,
- a rule that inbound text is "data, never approval".

**claudeHQ today receives most of the raw signals but does almost nothing with them:**

- Hub hook routes only insert rows into `session_events`. There is no state transition, no broadcast and no notification.
- `NotificationEngine` is never instantiated.
- `waitingFor`/`state` from agent view are dropped on the agent.
- `hub:session:resume` is a stub.
- Interactive sessions started outside claudeHQ are view-only, so the user cannot reply to them at all.

**Platform capabilities (fetched 2026-11-28) give the hub four ways to deliver a reply or a continuation:**

1. **`asyncRewake` command hooks.** They "wake Claude immediately even when the session is idle", with the hook's stderr shown as a system reminder. This works for any session, including a user's own terminal session.
2. **`claude --resume <id> --bg "<prompt>"`** for agent-view sessions that are done or idle.
3. **A Stop hook that returns `decision:"block"` with a `reason`.** This continues synchronously and suits fast policy decisions.
4. **Channels (MCP `notifications/claude/channel`).** This is a research preview and is gated behind `--channels` at launch.

**Recommendation:**

- Build an **attention state machine** in the hub, fed by hooks plus the agent-view overlay, with an **Inbox** in the dashboard.
- Wire up the existing notification engine (ntfy with action buttons, then VAPID Web Push).
- Deliver replies through `--resume --bg` for background sessions and through a **reply-waiter `asyncRewake` hook** for interactive ones.
- Add **auto-continue policies** (`nudge`, `until_marker`, `gate`, `judge`). They run through the hub's Stop hook for fast decisions and through the reply-waiter for slow ones, with blitz-style guardrails plus a budget, wall-clock and quiet-hours layer.

## Research Questions

1. How does blitz-cc detect that a session is waiting on the user, and how does it continue work? What are its safety limits?
2. Which of those signals already reach the claudeHQ hub, and what is missing (file:line)?
3. What does Claude Code document for:
   - (a) knowing a session awaits input and what it said,
   - (b) injecting a reply into a running or background session,
   - (c) continuing safely?
4. What should the attention inbox look like: state model, notification fan-out, auto-continue policies, guardrails, and protocol additions? In what order should it be built?

## Findings

### 1. blitz-cc's mechanism (from `/home/lasswellt/Projects/blitz-cc`)

#### 1.1 Wiring (`hooks/hooks.json`)

| Event                         | Script                                | Mode                                                   | Role in "waiting on user"                                                  |
| ----------------------------- | ------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------- |
| `Stop`                        | `stop-turn.sh` then `stop-gate.sh`    | sync; 20 s and 600 s timeouts (hooks.json:225-245)     | sets state to idle; forced continuation                                    |
| `Notification` (no matcher)   | `notification-log.sh`                 | async (hooks.json:247-259)                             | detects needs_input and permission                                         |
| `PostToolBatch`               | `heartbeat.sh`                        | `async`, `asyncRewake: true`, 180 s (hooks.json:68-79) | sets state to working, dismisses stale items, delivers test-failure digest |
| `StopFailure`                 | `stop-failure.sh`                     | async (hooks.json:81-90)                               | records an errored turn                                                    |
| `SessionStart` / `SessionEnd` | `session-start.sh` / `session-end.sh` | sync                                                   | session record lifecycle, mailbox drain, HANDOFF surfacing                 |
| `PreCompact` (`auto\|manual`) | `pre-compact-snapshot.sh`             | sync                                                   | writes HANDOFF.json                                                        |
| `PreToolUse` (every tool)     | `kill-switch.sh`                      | `onFailure: "block"` (hooks.json:117-129)              | kill switch                                                                |

#### 1.2 Detection

- **`notification-log.sh`** reads `notification_type` (or `type`) and `message` (or `title`) (notification-log.sh:20-23), then classifies:
  - `*permission*` becomes `permission`.
  - `*input*|*idle*|*elicit*` becomes `needs_input` (:26-29).
  - Both kinds are appended to `.cc-sessions/inbox.jsonl` as `status: pending`, sanitized to 200 chars, along with a feed event `needs_input` (:33-35).
- **`stop-turn.sh`** only patches the record (`state: "idle"`, `last_activity`) (stop-turn.sh:22). It deliberately does **not** store `last_assistant_message` (:10, containment TB-1).
- **`heartbeat.sh`** (PostToolBatch) does three things:
  - sets `state: "working"` (:19);
  - rewrites this session's own pending `needs_input`/`permission` inbox lines to `dismissed` (:27-33), because "a tool batch running proves this session is no longer waiting on the user";
  - runs the tests selected for touched files, and prints a failure digest of 10 lines or fewer that `asyncRewake` delivers into the model (:35-97).
- **`stop-failure.sh`** appends an inbox `hook_failure` line: "turn ended with <failure_type>; unattended loops stall until this clears" (:20).
- **The agent-view overlay** comes from `blitz_agent_view` in `_lib/common.sh:173-191`:
  - It calls `claude agents --json --all` and normalizes the result to `{sessionId,state,status,waitingFor,name,pid,kind,cwd}`.
  - It maps the legacy `status` values: `busy` becomes `working`, `waiting` becomes `blocked`, `idle` stays `idle`.
  - Staleness: a listed session counts as live unless `state ∈ {done, failed, stopped}`. Without an overlay, the time rules apply: 30 min since last activity, or 4 h since start (:219-245).
- **`/blitz:sessions attention`** (skills/sessions/SKILL.md:72-86) queues a session when any of these holds:
  1. the overlay's `waitingFor` is non-null (`permission prompt` / `input needed` / `sandbox request` / `dialog open`);
  2. the overlay's `state == blocked`;
  3. the session's last feed event is `needs_input`/`permission_denied` and is newer than its last `idle`/`session_end`;
  4. it has pending inbox lines.

  An empty queue prints exactly `HEARTBEAT_OK`.

#### 1.3 Continuation

1. **The Stop gate (`stop-gate.sh`)** forces continuation from inside the session.
   - It is a strict no-op unless `.cc-sessions/sessions/<sid>/gate.json` exists: `{checks:[{name,cmd,timeout}], blocks, max_blocks, until}` (:4-7, :47-48).
   - Checks run in order. On the first failure it does three things:
     - exits 2, with `check "<name>" failed (rc, block n/max). Fix it before ending the turn. Tail: <200 chars>` on stderr;
     - increments `blocks` (:91-112);
     - lets Claude Code feed stderr back, so the model keeps working.
   - When every check passes, `blocks` resets to 0 (:115-117).
   - Only `build`, `check --fix` and `next --loop` arm the gate; interactive runs never write the file (loop.reference.md:135).
2. **`/goal`** is the native prompt-type Stop hook evaluator. The operator pastes the goal line and blitz only prints it (loop.reference.md:199-205). Never wire a second prompt-type Stop hook, because the two fight (stop-gate.sh:29-31).
3. **`/blitz:next --loop` ticks** continue from outside.
   - Each tick does one unit: observe (`next-state.sh`), triage the inbox, decide on one row (0–5), dispatch one skill, commit and push with a `Task:` trailer, then exit (skills/next/SKILL.md:12-19, 95-177).
   - Rows 0, 1 and 5 print `LOOP_DEFER`, `LOOP_ESCALATE` and `LOOP_DONE`. Row 0 fires whenever `inbox_pending > 0`, `sessions_waiting > 0` or the kill switch is set (:66-73).
   - Runtimes (loop.reference.md:180-190):
     - `/loop 15m` (CronCreate, expires after 7 days);
     - self-paced `ScheduleWakeup` (about 270 s; **not restored on `--resume`**);
     - Desktop tasks;
     - Routines;
     - the preferred shell loop `while :; do claude -p "/blitz:next --loop" --permission-mode auto --max-turns 80 --max-budget-usd 8 | … grep -qE 'LOOP_DONE|LOOP_ESCALATE' && break; done`.
   - Escalation notifications try a channel `reply` tool, then `PushNotification`, then an inbox `escalation` line (SKILL.md:197-205).
4. **The mailbox** carries text from hooks and scripts to a session.
   - `blitz_mailbox_send` appends `{ts,from,to,kind: note|unblock|halt,text≤500}` to `mailbox/<sid>.jsonl` (common.sh:254-270).
   - It is drained only by `session-start.sh` (:86) and by `UserPromptExpansion` on `/blitz:*` (README:29). It is **delivered on the session's next action, never as a wake-up**.
   - Skills use `SendMessage(to, msg, notify_when_idle)` instead (sessions.reference.md:51).
5. **HANDOFF.json** bridges compaction.
   - `pre-compact-snapshot.sh` writes plan, task, gate path, branch, uncommitted files and a resume hint with `jq -n` (:61-72).
   - `session-start.sh` surfaces it when it is 24 h old or less, saying "restate the in-flight task … resume from the next dispatch" (:106-137).

#### 1.4 Safety limits

| Limit                                                                                                                 | Where                                       |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `stop_hook_active == true`: never block twice without a new turn                                                      | stop-gate.sh:54-57                          |
| Terminal markers `LOOP_DONE\|LOOP_ESCALATE\|LOOP_DEFER\|BLOCKED:\|ESCALATE:` in `last_assistant_message`              | stop-gate.sh:59-63                          |
| `background_tasks[]` still running: defer, citing anthropics/claude-code#55754 ("100+ turns in ~50 min")              | stop-gate.sh:65-72                          |
| `max_blocks` defaults to 4 and is hard-capped at 4, below `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` (8), which `/goal` shares | stop-gate.sh:74-82                          |
| Kill switch: `.cc-sessions/STOP` makes every tool call exit 2, fail-closed                                            | kill-switch.sh:11-24, hooks.json:117-129    |
| Loop circuit breaker: 3 ticks with no progress or 5 with the same error escalates (ralph thresholds)                  | loop.reference.md:207-220                   |
| Per-tick budget at the runner: `--max-turns 80 --max-budget-usd 8`                                                    | loop.reference.md:222                       |
| Inbound text is data, never approval (TB-5); 200/500-char caps; `BLITZ_INJECTION_RX` quarantine                       | sessions.reference.md:55, common.sh:263-266 |

**Takeaway for claudeHQ.** blitz's continuation is either self-continuation inside the turn (the Stop gate) or a fresh process (a tick). It has **no path that replies into a session already sitting at a prompt**. That is the gap claudeHQ must fill.

### 2. claudeHQ current state

#### 2.1 Hook install (agent)

- `writeHooksConfig` runs on daemon start (agent/src/daemon.ts:91). It merges claudeHQ-owned `http` hooks into `~/.claude/settings.json` and preserves the user's own hooks. Ownership is detected by URL prefix or the `x-chq-machine` header (agent/src/hooks-config.ts:68-75, 149-176).
- The token is passed by reference only (`${CHQ_HOOK_TOKEN}` plus `allowedEnvVars`) (:158-167).
- **Events installed** (hooks-config.ts:37-48):
  - `SessionStart`, `Stop`, `Notification`, `PreToolUse`, `PostToolUse`, `SubagentStart`, `SubagentStop`, `PreCompact` (all with a 10 s timeout);
  - `PermissionRequest` (300 s).
- **Not installed:** `StopFailure`, `SessionEnd`, `UserPromptSubmit`, `PostToolBatch`, and every `async`/`asyncRewake` hook. HTTP hooks cannot be async: `async` is command-only (see §3).

#### 2.2 Hub hook endpoints

- Every route except PermissionRequest only calls `recordEvent` → `dal.ensureHookSession` + `dal.insertSessionEvent` (hub/src/routes/hooks.ts:29-41).
  - `/hooks/stop` stores and logs (:43-52).
  - `/hooks/notification` stores and logs the payload (:96-105).
  - `/hooks/pre-tool-use` "always allow — approval system comes in EPIC-016" (:54-63).
- None of these routes:
  - parses `last_assistant_message`, `notification_type` or `stop_hook_active`;
  - changes the session's status;
  - broadcasts to the dashboard;
  - dispatches a notification.
- `ensureHookSession` is `INSERT OR IGNORE … status 'running'` (hub/src/dal.ts:182-190). As a result, **`last_activity_at` never advances from hooks**, and a session first seen through a hook stays `running` forever.

#### 2.3 Approvals

- `/hooks/permission-request` handles permissions (hub/src/routes/approvals.ts:92-227):
  - classifies risk and evaluates policy, which can auto-approve or auto-deny (:118-145);
  - otherwise inserts an `approval_requests` row, broadcasts `approval:requested`, and **long-polls** `waiter.wait` (:147-189);
  - on timeout, returns an empty 200 so the terminal prompt takes over (:191-211).
- This is the one "awaiting" state that works end to end. It does not cover `-p` sessions, where PermissionRequest does not fire (prior research §1).

#### 2.4 Session kinds and how input reaches them

| Kind                          | How it runs                                                                                               | How input reaches it today                                                                                                                                                                          | Gap                                                                                                                                                                 |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hub-spawned job               | `claude -p <prompt> -n chq:… --dangerously-skip-permissions` under node-pty (agent/src/pty-pool.ts:53-59) | none after exit; `POST /api/sessions/:id/resume` sends `hub:session:resume` (hub/src/routes/sessions.ts:149-196), but the agent logs **"Resume not yet implemented"** (agent/src/daemon.ts:295-297) | cannot continue a finished job                                                                                                                                      |
| Agent-view `--bg`             | `claude --bg` (agent/src/agent-view.ts:119-138)                                                           | `claude attach <short-id>` PTY (attach-pool.ts:54-83) plus `hub:session:input` writing to that PTY (daemon.ts:639-649; attach-pool.ts:89-98)                                                        | only while attached; raw keystrokes; the comment at agent-view.ts:5-7 rules out `--resume` (see §3.3, which shows `--resume <id> --bg` is the documented follow-up) |
| Interactive (user's terminal) | outside claudeHQ                                                                                          | none: the dashboard says "Interactive sessions started outside claudeHQ are view-only" (dashboard/app/pages/sessions/[id].vue:28,175,230)                                                           | most real sessions; all 7 listed on this machine today are `kind: interactive`                                                                                      |

#### 2.5 The agent-view overlay

- The agent polls every 5 s (daemon.ts:29, 533-567).
- `agentSessionSchema` is `.passthrough()` (agent-view.ts:12-29), but the daemon maps each session to `{sessionId,kind,status: agentDisplayStatus(s),name,cwd,startedAt,pid,attachable}` and **drops `state` and `waitingFor`** (daemon.ts:540-550).
- The shared `agentViewSessionSchema` has no field for either (packages/shared/src/protocol.ts:96-105).
- Locally, `claude agents --json --all` (Claude Code 2.1.332) emits `cwd, kind, name, pid, sessionId, startedAt, status` for interactive sessions. It emits `state`/`waitingFor` only when set; the docs list both.

#### 2.6 Notifications

- `NotificationEngine` handles webhook, Discord, Slack and ntfy transports, plus an SSRF guard (hub/src/notifications.ts:12-283). It is **never instantiated**: `grep NotificationEngine` finds only its own file.
- `PUT /api/notifications/config` accepts `format: json|discord|slack` but **not `ntfy`** (hub/src/routes/notifications.ts:35). The default events are `session_completed`/`session_failed` (:23).
- The SSRF guard blocks `10.*`/`192.168.*`/`172.16-31.*` (notifications.ts:72-74), which would block a LAN-hosted ntfy. Tailscale `100.64/10` addresses pass.
- `notifications/batcher.ts` (5 s debounce) and `notifications/escalation.ts:26` (risk/age severity) are pure modules and also unused.
- Browser notifications are **foreground only**: there is no VAPID/Web Push (dashboard/app/composables/useBrowserNotifications.ts:5-11; dashboard/public/sw.js:4-6).

#### 2.7 Types and UI

- `sessionStatusSchema = ['queued','blocked','running','completed','failed','cancelled']` (packages/shared/src/types.ts:4). The agent-view fields are `source/kind/display_name/agent_status/attachable` (:28-32).
- `StatusIndicator.vue:11-12` already knows a "Waiting for Input" state, but nothing feeds it.

**Signal coverage summary**

| Signal                                                                                                            | Arrives at hub?        | Used?                               |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------- | ----------------------------------- |
| Stop + `last_assistant_message`                                                                                   | yes (raw JSON row)     | no                                  |
| Notification `idle_prompt` / `permission_prompt` / `agent_needs_input` / `agent_completed` / `elicitation_dialog` | yes (raw row)          | no                                  |
| PermissionRequest                                                                                                 | yes                    | yes (long-poll)                     |
| PreToolUse / PostToolUse (liveness)                                                                               | yes                    | no (`last_activity_at` not updated) |
| StopFailure (`error`: rate_limit, billing_error, …)                                                               | **no** (not installed) | —                                   |
| SessionEnd (`reason`)                                                                                             | **no**                 | —                                   |
| UserPromptSubmit (the human replied in the terminal)                                                              | **no**                 | —                                   |
| Agent view `state`, `waitingFor`                                                                                  | dropped on the agent   | —                                   |
| Cost per session (OTel)                                                                                           | yes (`hub/src/costs/`) | not tied to autonomy                |

### 3. Claude Code platform capabilities (official docs, fetched 2026-11-28)

#### 3.1 Knowing a session awaits input, and what it said

- **The Stop hook's input** contains `stop_hook_active`, `last_assistant_message`, `background_tasks`, `session_crons`, plus the common fields.
  - The transcript "is written asynchronously and may lag" and "isn't guaranteed to include the final message at Stop time". Use `last_assistant_message` instead of parsing the JSONL. [hooks]
- **Notification `notification_type` matchers:** `permission_prompt`, `idle_prompt`, `auth_success`, `auth_storage_failure`, `elicitation_dialog`, `elicitation_url_dialog`, `elicitation_complete`, `elicitation_response`, `agent_needs_input`, `agent_completed`, `quota_auto_resume_fired|stale|disabled`, `plugin_notification`. [hooks]
  - `idle_prompt` fires "about 60 seconds after Claude finishes responding", and only if the user hasn't typed since and no background agent is still running. That makes it a good proxy for "nobody is at the terminal".
  - `permission_prompt` fires only after the prompt "has waited about six seconds".
  - Notification hooks "can't block or modify notifications". [hooks]
- **StopFailure `error`** is one of `rate_limit`, `authentication_failed`, `oauth_org_not_allowed`, `account_on_hold`, `billing_error`, `invalid_request`, `model_not_found`, `server_error`, `max_output_tokens`, `cloud_credential_error`, `unknown`. It also carries `error_details` and `last_assistant_message`, and has no decision control. [hooks]
- **SessionEnd `reason`** is one of `clear|resume|logout|prompt_input_exit|other`. **UserPromptSubmit** carries `prompt` and can block or add context. **SessionStart `source`** is one of `startup|resume|clear|compact|fork`; on resume or fork it also gets `seconds_since_last_response`. [hooks]
- **Agent view `--json` fields** [agent-view]:
  - `state ∈ {working, blocked, done, failed, stopped}`;
  - `status ∈ {busy, waiting, idle}`;
  - `waitingFor ∈ {permission prompt, input needed, sandbox request, worker request, dialog open}`.

  "A session that finished its turn and is waiting for your next instruction reads `done`, not `blocked`."

- **PreToolUse `defer`** "ends the turn so the tool can be resumed later". It is `-p` only and ignored in interactive sessions. [hooks]

#### 3.2 Hook response semantics relevant to continuing

- **Stop `{"decision":"block","reason":"…"}`** keeps Claude working, and `reason` is required. Exit code 2 does the same. `continue:false` takes precedence. [hooks]
- **Cap:** "after stop hooks have continued the turn eight times in a row, Claude Code overrides the next block". The count resets whenever Claude calls a tool. `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` changes it (default 8; 0 disables). [hooks, env-vars] The guide recommends exiting early on `stop_hook_active`. [hooks-guide]
- **HTTP hooks** POST the input JSON.
  - A 2xx JSON body is parsed for decisions.
  - Non-2xx, a plain-text body or a connection failure is a non-blocking error unless `onFailure:"block"` is set.
  - Default `timeout` is 600 s; `headers` support `$VAR` interpolation through `allowedEnvVars`. [hooks]
- **Prompt hooks (`type:"prompt"`)** return `{ok, reason, impossible?}`. On Stop, `ok:false` continues with `reason`; `impossible:true` lets the stop happen. Agent hooks run up to 50 turns. [hooks]
- **`async: true`** is command-only. **`asyncRewake: true`** "runs in the background and wakes Claude on exit code 2". stderr (or stdout) is shown to Claude as a system reminder, and this "wakes Claude immediately even when the session is idle". `timeout` is still enforced. [hooks]

#### 3.3 Injecting a reply into a session

| Path                                                            | Applies to                                                             | Documented semantics                                                                                                                                                                                                                                 | Notes                                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `claude --resume <id> --bg "<prompt>"`                          | agent-view sessions (done, idle, dormant)                              | continues under the same ID, or "starts a copy and says so when the session is already running" (v2.1.257+) [agent-view; local `claude --help` on 2.1.332]                                                                                           | clean; no PTY; must parse the `note:` line on a fork                                        |
| PTY write via `claude attach`                                   | attached bg sessions                                                   | interactive TUI keystrokes                                                                                                                                                                                                                           | brittle (dialog state, needs `\r`); only for "interject now"                                |
| `asyncRewake` command hook                                      | **any** session with claudeHQ hooks, including the user's own terminal | wakes an idle session with stderr as a system reminder [hooks]                                                                                                                                                                                       | needs a command hook (script on the machine); arrives as a system reminder, not a user turn |
| Stop hook `decision:block`                                      | any session, at Stop time only                                         | continues the same turn with `reason` [hooks]                                                                                                                                                                                                        | synchronous; holding it open blocks the UI, so use it only for fast policy answers          |
| Cross-session messaging socket (`CLAUDE_CODE_MESSAGING_SOCKET`) | bg, interactive and `-p` sessions (not `--bare`)                       | "When the receiving session is idle, Claude Code starts a new turn with the message"; cannot approve permissions; `crossSessionInbound` accept/hold/refuse [cross-session-messaging]                                                                 | **line format undocumented**; the hub would need each session's socket path. Spike only     |
| Channels (`notifications/claude/channel`)                       | interactive sessions launched with `--channels plugin:<n>@<mkt>`       | events queue into the session; permission relay via `channel/permission_request`; "doesn't acknowledge notifications"; not with `-p`; custom servers need `--dangerously-load-development-channels`; research preview [channels, channels-reference] | best long-term "chat into a live session"; launch-time opt-in                               |
| Agent SDK streaming input                                       | hub-owned headless jobs                                                | async generator of `SDKUserMessage`, `interrupt()`; a message sent mid-tools arrives after they finish [agent-sdk/streaming-vs-single-mode]                                                                                                          | replaces the `-p` PTY for queued jobs                                                       |
| `-p --input-format stream-json`                                 | headless                                                               | multi-turn over stdin [cli-reference]                                                                                                                                                                                                                | stream-json format has drifted (prior homelab research)                                     |
| Remote Control                                                  | claude.ai and the mobile app                                           | no third-party API; claude.ai login only [remote-control]                                                                                                                                                                                            | complements claudeHQ; not an integration point                                              |

#### 3.4 Budget levers

- `--max-turns` and `--max-budget-usd` are print-only. [cli-reference]
- Idle unattached bg sessions stop after about 1 h and resume on the next attach or reply. [agent-view]

## Analysis

### Detection: which signal is authoritative

There are three sources, and they disagree in predictable ways:

1. **Hooks** are push-based, sub-second, and carry content (`last_assistant_message`, `message`).
2. **The agent-view overlay** is polled every 5 s, covers sessions that predate the hooks, and has the authoritative `waitingFor`.
3. **Liveness** comes from PreToolUse and PostToolUse (and PostToolBatch, if added) plus agent heartbeats.

Rule: **hooks set the state, the overlay corrects it, and liveness clears it.** This is blitz's heartbeat-dismisses-inbox rule (heartbeat.sh:27-33) applied hub-side. `UserPromptSubmit` is the missing "the human answered at the terminal" signal. Without it, every item would stay open until the next tool call.

### Telling a question from "done"

`Stop` fires on every turn end. Classify `last_assistant_message`, cheapest check first:

1. **A terminal marker means `idle_done`.** Markers include `CHQ_DONE`, the blitz markers and `BLOCKED:`. `ESCALATE:`/`BLOCKED:` mean `awaiting_reply` with high urgency.
2. **A question means `awaiting_reply`.** Signs: the last paragraph ends with `?`, or it matches `(should I|do you want|would you like|which|let me know|please confirm)`.
3. **Otherwise the state is `idle_done`.** Optionally an LLM classifier (judge mode) refines this.

`AskUserQuestion` and elicitation dialogs show up as `Notification` (`elicitation_dialog`, `agent_needs_input`) and as `waitingFor: dialog open|input needed`. They are `awaiting_reply` with structured options. Seeing the options in the hub needs a `PreToolUse` matcher on `AskUserQuestion`. Answering them through a hook is UNCONFIRMED; the prior approvals research routes this through SDK `canUseTool`.

### When to notify

If the hub pushes on every `Stop`, the user sitting at the terminal gets spammed. Instead:

- update the dashboard immediately;
- push to the phone only when one of these holds:
  - (a) `idle_prompt`/`agent_needs_input`/`agent_completed` arrives, meaning about 60 s with nobody typing;
  - (b) the session is a bg or hub job with no attached viewer;
  - (c) the state is `awaiting_approval` or `errored`.
- cancel a pending push on `UserPromptSubmit` or new tool activity.

The existing 5 s batcher and severity ladder (notifications/batcher.ts, escalation.ts) fit this as they are.

### Reply delivery: choose by session kind

```
reply(sessionId, text):
  kind == background && state in {done, idle, dormant}  -> agent: claude --resume <short> --bg "<text>"
  kind == background && attached && state == working   -> PTY write (text + "\r") [interject]
  reply-waiter registered for session (any kind)        -> hub resolves long-poll; hook exits 2 -> asyncRewake
  hub job (-p) finished                                 -> implement hub:session:resume = claude -p --resume <claude_sid> "<text>"
  else                                                  -> 409 "not deliverable" + suggest attach / Remote Control
```

**The reply-waiter** is the piece that unlocks the user's own terminal sessions, which are most sessions today:

- The agent installs one **command** hook on `Stop` with `async: true, asyncRewake: true, timeout: 3600`. It runs a tiny script (`chq-await`) that long-polls `GET /hooks/await-reply?session_id=…`.
- The hub holds the request, reusing the `waiter` pattern from approvals (hub/src/approvals/waiter.ts).
- When the user replies from the dashboard or phone, the hub answers `{text}`. The script prints `"[claudeHQ reply from <user>]: <text>"` to stderr and exits 2, which wakes Claude.
- On `UserPromptSubmit`, a new Stop, SessionEnd or kill, the hub answers 204 and the script exits 0.
- Because the hook is async, the terminal UI is never blocked.

**Caveats to spike first:**

- the delivery is a system reminder, not a user message, so the model may weigh it differently;
- the maximum `timeout` value;
- whether several pending async hooks pile up across turns;
- behavior when the hub is unreachable (the script must exit 0 quickly).

### Auto-continue: same mechanics as blitz, moved into the hub

**blitz's stop-gate** is a per-session file plus a shell gate. claudeHQ has a central hub that already receives every `Stop` over HTTP, so the gate becomes a **hub policy evaluated in `/hooks/stop`**:

- **Fast and deterministic** policies (`nudge`, `until_marker`): the Stop response carries `{"decision":"block","reason":"<continue message>"}` within the 10 s hook timeout.
- **Slow** policies (`gate` checks run on the agent; an LLM `judge`): the Stop hook returns at once. The decision is delivered asynchronously through the reply-waiter (`asyncRewake`), so the hub never holds the Stop hook for long.

**The `stop_hook_active` question.**

- blitz stands down whenever `stop_hook_active` is true. That is right for a verification gate, which must never block twice in a row without new work.
- A "continue N times" policy needs consecutive continuations. The hub therefore keeps its own counter (`auto_continue_count`, reset on `UserPromptSubmit`) and caps it at or below 4, under the platform's 8. When `stop_hook_active` is true, it requires evidence of progress before blocking again. The platform resets its counter on tool calls, and the hub uses the PostToolUse events it sees between Stops.
- A continue that produced zero tool calls is the "spinning" signature, and it trips the breaker.

**The judge versus `/goal`.**

- `/goal` is the native answer for one session (a prompt-type Stop hook) and survives compaction.
- The hub should not install a global prompt-type Stop hook: blitz documents that two prompt-type Stop hooks fight (stop-gate.sh:29-31).
- The hub's judge runs out-of-band on `last_assistant_message` plus the policy's goal text. It is either an Anthropic API call from the hub or `claude -p --json-schema` on the agent, and it returns `{verdict: continue|done|needs_human, reason}`.

## Recommendations

1. **(S) Wire up the notification plumbing that already exists.**
   - Instantiate `NotificationEngine` in `server.ts` and route it through `createBatcher` and `computeSeverity`.
   - Add `ntfy` (and `pushover`) to the `PUT /api/notifications/config` enum (routes/notifications.ts:35).
   - Add an explicit `allowPrivateHosts` allowlist, so a LAN or tailnet ntfy works without disabling the SSRF guard.
   - Add the event types `attention.awaiting_reply|awaiting_approval|errored|stalled|idle_done`.
2. **(S) Install the missing hooks and parse payloads with types.**
   - Add `StopFailure`, `SessionEnd` and `UserPromptSubmit` (plus optional `PostToolBatch`) to `EVENTS` (hooks-config.ts:37-48).
   - Replace the `.passthrough()` body with per-event Zod schemas in `@chq/shared`.
   - Make every hook update `sessions.last_activity_at`; `ensureHookSession` is INSERT-OR-IGNORE today (dal.ts:182-190).
   - Map `SessionEnd`/`StopFailure` to session status.
3. **(S) Pass agent-view `state` and `waitingFor` through.** Add them to `agentViewSessionSchema` (protocol.ts:96-105) and to the daemon mapping (daemon.ts:540-550).
4. **(M) Build the hub attention state machine and Inbox.**
   - New `attention_items` table and `sessions.attention_state`.
   - Transitions per Appendix A; Stop-message classifier; stall sweeper (no hook or overlay activity for 10 min while `working`, or machine offline).
   - `attention:upserted|resolved` broadcasts.
   - Dashboard `/inbox` page: tabs for Needs reply, Approvals (existing), Errors, Done; a nav badge; a reply box per item showing the last assistant message (rendered as text, not HTML).
5. **(M) Quick reply for background sessions.**
   - `sendFollowUp(id, text)` in `agent-view.ts` (`claude --resume <short> --bg <text>`, `execFile` with no shell, text ≤ 64 KiB); parse the "starts a copy" `note:` and register the fork.
   - Fall back to a PTY write when attached and `working`.
   - Fix the misleading comment at agent-view.ts:5-7.
6. **(S spike, then M) Reply-waiter `asyncRewake` hook** for interactive sessions.
   - Spike: confirm the wake behavior, the maximum timeout, stacking, and what the model sees, on 2.1.332.
   - Then: `chq-await` script (Node, no deps) installed by `writeHooksConfig` as a `command` hook; `GET /hooks/await-reply` long-poll with hook-token auth; cancellation on UserPromptSubmit, Stop and SessionEnd.
   - This turns "view-only" interactive sessions into replyable ones.
7. **(M) Auto-continue v1** (`nudge`, `until_marker`) evaluated in `/hooks/stop`.
   - `continue_policies` table (per session, per tag, or global default `off`).
   - Guardrails from Appendix C, an audit row for every auto action (`audit.append`), and a dashboard toggle per session.
8. **(S) Kill switch.**
   - A global and per-session `autonomy_paused` flag. While set, the hub never returns `block` on Stop and never resolves a waiter.
   - Optionally, a **PreToolUse deny** for sessions tagged autonomous; hooks.ts:54-63 already receives every call. This mirrors blitz kill-switch.sh.
   - Also a "stop all bg sessions" bulk action (`claude stop`).
9. **(M) Phone delivery.**
   - ntfy `X-Actions`: `view, Open, <dashboard url>` and `http, Continue, <hub>/api/attention/<id>/quick?t=<single-use token>`. Up to 3 actions [ntfy].
   - Then VAPID Web Push (service worker `push` handler; subscription storage) so the PWA alerts with the tab closed [MDN Push API].
   - Action tokens must be single-use, short-lived (15 min), bound to one item and one canned reply. The bearer token is never put in a notification.
10. **(S) Implement `hub:session:resume`** (daemon.ts:295-297) as `claude -p --resume <claude_session_id> "<text>"` under the existing PTY pool, so hub jobs can be continued and auto-continued.
11. **(L) `gate` and `judge` policies.**
    - `gate`: the agent runs allowlisted check templates (tsc, test or lint commands chosen by the user in the hub, never taken from the repo) in the session cwd and returns the tail.
    - `judge`: an LLM verdict.
    - Both are delivered through the reply-waiter. Show a `/goal` suggestion for bg sessions as the native alternative.
12. **(L, later) Channels plugin and SDK jobs.**
    - A claudeHQ channel plugin (`--channels plugin:chq@…`) for live chat plus permission relay into interactive sessions, once channels leave preview.
    - Move queued jobs from a `-p` PTY to Agent SDK streaming input, so replies and `interrupt()` are first-class.

**Suggested order:** 2 → 3 → 1 → 4 → 5 → 6-spike → 8 → 7 → 6 → 9 → 10 → 11 → 12. Items 1–5 make a useful "attention inbox with notifications and bg replies" in about a week. Items 6–8 add interactive replies and safe auto-continue.

## Risks

| Risk                                                                                                     | Likelihood | Impact | Mitigation                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------- | ---------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runaway auto-continue burns quota (cf. #55754, 100+ turns in about 50 min; #15909, 300+ repeats)         | Medium     | High   | Hub counter capped at 4 or fewer; no-progress breaker (no tool calls between continues, or same message hash twice); defer while `background_tasks` are running; per-session budget from OTel costs; max wall-clock; default `off`      |
| Auto-continue fights a user's `/goal` or a blitz stop-gate in the same session                           | Medium     | Medium | Stand down when `stop_hook_active` is true and the session has a blitz `gate.json` or a `/goal` (both push `stop_hook_active`); never install prompt-type Stop hooks; let the hub count all continuations against the platform cap of 8 |
| `asyncRewake` reply arrives as a system reminder, so the model under-weights it or treats it as injected | Medium     | Medium | Spike first; fixed prefix naming the dashboard user; keep `--resume --bg` as the primary path for bg sessions                                                                                                                           |
| Agent view JSON or `--resume --bg` semantics change (research preview)                                   | Medium     | Medium | Keep all CLI knowledge in `agent-view.ts` (already the rule); Zod `passthrough`; contract test against `claude agents --json` after updates                                                                                             |
| Notification spam while the user is at the terminal                                                      | High       | Low    | Push only after `idle_prompt` or for unattended kinds; cancel on `UserPromptSubmit`; 5 s batcher; quiet hours                                                                                                                           |
| Notification action links leak authority (a phone lock screen or ntfy topic can be read)                 | Medium     | High   | Single-use, item-bound, 15 min tokens with canned replies only; self-hosted ntfy with an access token; never the bearer token                                                                                                           |
| Reply text used for injection or commands                                                                | Low        | High   | Replies are authenticated dashboard input; `execFile` with no shell; length cap; replies can never resolve approvals (permissions stay on the PermissionRequest path)                                                                   |
| Classifier mislabels "done" versus "question"                                                            | High       | Low    | User can re-label; the judge refines it; markers in the job prompt template (`end with CHQ_DONE or a question`)                                                                                                                         |
| Hub down during a Stop hook                                                                              | Low        | Low    | HTTP hooks fail open (non-blocking error); `chq-await` exits 0 on a connection error                                                                                                                                                    |
| Cross-session socket or channels used before they are stable                                             | Low        | Medium | Kept to spikes and later work (rec. 12); not on the critical path                                                                                                                                                                       |

## Sources

Official docs (fetched 2026-11-28):

- https://code.claude.com/docs/en/hooks — events, Stop/Notification/StopFailure/SessionEnd/UserPromptSubmit/PermissionRequest/PreToolUse inputs and outputs, HTTP/prompt/agent hooks, `async`/`asyncRewake`, the 8-block cap, transcript lag
- https://code.claude.com/docs/en/hooks-guide — `stop_hook_active` early-exit guidance
- https://code.claude.com/docs/en/env-vars — `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`
- https://code.claude.com/docs/en/agent-view — `--bg`, `agents --json` fields, `state`/`status`/`waitingFor`, `--resume <id> --bg`, idle stop after about 1 h
- https://code.claude.com/docs/en/cli-reference — `--input-format stream-json`, `--max-turns`, `--max-budget-usd`, `--resume`, `--session-id`
- https://code.claude.com/docs/en/headless — `-p` output formats
- https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode — streaming input, `interrupt()`
- https://code.claude.com/docs/en/agent-sdk/sessions — resume/fork, `listSessions`, `getSessionMessages`
- https://code.claude.com/docs/en/agent-sdk/user-input — `canUseTool`, long waits and `defer`
- https://code.claude.com/docs/en/remote-control — Remote Control scope and auth
- https://code.claude.com/docs/en/channels and https://code.claude.com/docs/en/channels-reference — channel notifications, permission relay, gating
- https://code.claude.com/docs/en/cross-session-messaging — messaging socket, `crossSessionInbound`

Notification transports (fetched 2026-11-28):

- https://docs.ntfy.sh/publish/ — headers `X-Title`, `X-Priority` 1–5, `X-Tags`, `X-Click`, `X-Actions` (up to 3; `view`/`http`/`broadcast`/`copy`)
- https://developer.mozilla.org/en-US/docs/Web/API/Push_API — service-worker push, capability-URL endpoint

Local evidence:

- `claude --help` and `claude agents --json --all` on Claude Code 2.1.332 (this machine).
- blitz-cc: `hooks/hooks.json`, `hooks/scripts/{stop-gate,stop-turn,stop-failure,heartbeat,notification-log,session-start,session-end,pre-compact-snapshot,kill-switch}.sh`, `hooks/scripts/_lib/common.sh`, `hooks/scripts/README.md`, `skills/sessions/SKILL.md`, `skills/next/SKILL.md`, `skills/_shared/{loop,loop.reference,sessions,sessions.reference}.md`.
- claudeHQ files cited inline. Issues anthropics/claude-code#55754 and #15909 are quoted as blitz-cc cites them; they were not fetched here.

## Appendix

### A. Attention state model

```
                 SessionStart / UserPromptSubmit / PreToolUse / PostToolUse / overlay working
            ┌──────────────────────────────────────────────────────────────────────┐
            v                                                                      │
        [working] ──PermissionRequest pending / Notification permission_prompt──> [awaiting_approval]
            │      ──waitingFor permission|sandbox──────────────────────────────>      │ decided/timeout
            │                                                                          └──> working
            ├──Stop: question / idle_prompt / agent_needs_input / elicitation / waitingFor input|dialog──> [awaiting_reply]
            ├──Stop: no question / marker / agent_completed / overlay done────────────────────────────────> [idle_done]
            ├──StopFailure / overlay failed / exit≠0────────────────────────────────────────────────────────> [errored]
            ├──no activity > stallAfter (10m) while working, or machine offline──────────────────────────────> [stalled]
            └──SessionEnd / overlay stopped / kill──────────────────────────────────────────────────────────> [ended]
  awaiting_reply | idle_done | errored | stalled ──reply delivered / auto-continue / user typed──> working
```

| State             | Default notify                     | Auto-continue eligible                                                                                                |
| ----------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| awaiting_approval | urgent (existing approvals ladder) | **never** (permissions only via PermissionRequest)                                                                    |
| awaiting_reply    | high, after the idle grace         | only `judge` mode, and only when the verdict is `continue` with an answerable question                                |
| idle_done         | low or digest                      | yes (`nudge`, `until_marker`, `gate`, `judge`)                                                                        |
| errored           | high; `rate_limit` normal          | `rate_limit`/`server_error`: one delayed retry (rely on the platform's `quota_auto_resume_*`); billing or auth: never |
| stalled           | normal                             | no (notify; offer stop or respawn)                                                                                    |

### B. Protocol and API sketch (`packages/shared/src/attention.ts`, re-exported from `protocol.ts`)

```ts
import { z } from 'zod';

export const attentionStateSchema = z.enum([
  'working',
  'awaiting_reply',
  'awaiting_approval',
  'idle_done',
  'errored',
  'stalled',
  'ended',
]);
export type AttentionState = z.infer<typeof attentionStateSchema>;

export const attentionReasonSchema = z.enum([
  'stop_question',
  'stop_done',
  'terminal_marker',
  'idle_prompt',
  'agent_needs_input',
  'agent_completed',
  'elicitation',
  'permission_prompt',
  'waiting_for',
  'stop_failure',
  'stall',
]);

export const attentionItemSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string(),
  machineId: z.string(),
  state: attentionStateSchema,
  reason: attentionReasonSchema,
  summary: z.string().max(500),
  lastAssistantMessage: z.string().max(8000).optional(),
  notificationType: z.string().optional(),
  waitingFor: z.string().nullable().optional(),
  error: z.string().optional(), // StopFailure.error
  autoContinueCount: z.number().int().min(0),
  createdAt: z.number().int(), // unix seconds
  resolvedAt: z.number().int().optional(),
  resolution: z
    .enum(['replied', 'auto_continued', 'user_typed', 'dismissed', 'superseded', 'ended'])
    .optional(),
});
export type AttentionItem = z.infer<typeof attentionItemSchema>;

// Hook payloads (parse in hub/src/routes/hooks.ts)
export const stopHookSchema = z
  .object({
    session_id: z.string().uuid(),
    stop_hook_active: z.boolean().default(false),
    last_assistant_message: z.string().optional(),
    background_tasks: z.array(z.object({ status: z.string().optional() }).passthrough()).optional(),
  })
  .passthrough();
export const notificationHookSchema = z
  .object({
    session_id: z.string().uuid(),
    notification_type: z.string(),
    message: z.string().optional(),
    title: z.string().optional(),
  })
  .passthrough();
export const stopFailureHookSchema = z
  .object({
    session_id: z.string().uuid(),
    error: z.string(),
    error_details: z.unknown().optional(),
    last_assistant_message: z.string().optional(),
  })
  .passthrough();
export const userPromptSubmitHookSchema = z
  .object({ session_id: z.string().uuid(), prompt: z.string() })
  .passthrough();
export const sessionEndHookSchema = z
  .object({
    session_id: z.string().uuid(),
    reason: z.enum(['clear', 'resume', 'logout', 'prompt_input_exit', 'other']).or(z.string()),
  })
  .passthrough();

// Agent view overlay: extend agentViewSessionSchema
//   state: z.string().nullable().optional(), waitingFor: z.string().nullable().optional()

// Hub -> Agent
export const hubSessionReplySchema = z.object({
  type: z.literal('hub:session:reply'),
  requestId: z.string(),
  sessionId: z.string().uuid(),
  text: z.string().min(1).max(65536),
  via: z.enum(['resume_bg', 'pty']),
});
// Agent -> Hub
export const agentSessionReplyResultSchema = z.object({
  type: z.literal('agent:session:reply:result'),
  requestId: z.string(),
  sessionId: z.string().uuid(),
  ok: z.boolean(),
  via: z.enum(['resume_bg', 'pty']),
  forkedSessionId: z.string().uuid().optional(), // when --resume --bg "starts a copy"
  error: z.string().max(500).optional(),
});
// Hub -> Dashboard
export const attentionUpsertedSchema = z.object({
  type: z.literal('attention:upserted'),
  item: attentionItemSchema,
});
export const attentionResolvedSchema = z.object({
  type: z.literal('attention:resolved'),
  id: z.string().uuid(),
  resolution: attentionItemSchema.shape.resolution,
});

// Policy
export const continuePolicySchema = z.object({
  id: z.string().uuid(),
  scope: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('global') }),
    z.object({ kind: z.literal('tag'), tag: z.string() }),
    z.object({ kind: z.literal('session'), sessionId: z.string() }),
  ]),
  mode: z.enum(['off', 'nudge', 'until_marker', 'gate', 'judge']).default('off'),
  message: z
    .string()
    .max(2000)
    .default('Continue with the next step. If everything is finished, reply with CHQ_DONE.'),
  maxContinues: z.number().int().min(1).max(4).default(3),
  markers: z
    .array(z.string())
    .default(['CHQ_DONE', 'LOOP_DONE', 'LOOP_ESCALATE', 'BLOCKED:', 'ESCALATE:']),
  gateCheckIds: z.array(z.string()).optional(), // ids of hub-defined, allowlisted check templates
  judge: z.object({ goal: z.string().max(4000), model: z.string().default('haiku') }).optional(),
  budgetUsd: z.number().positive().optional(),
  maxWallMinutes: z.number().int().positive().optional(),
  quietHours: z
    .object({
      start: z.string(),
      end: z.string(),
      tz: z.string(),
      behavior: z.enum(['mute_notify', 'pause_autocontinue']),
    })
    .optional(),
  enabled: z.boolean().default(true),
});
export type ContinuePolicy = z.infer<typeof continuePolicySchema>;
```

**REST:**

- `GET /api/attention?state=&machineId=`
- `POST /api/attention/:id/reply {text}` (the hub chooses the path per §Analysis)
- `POST /api/attention/:id/dismiss`
- `POST /api/attention/:id/quick?t=` (single-use notification action)
- `GET|PUT /api/continue-policies`
- `POST /api/autonomy/pause|resume {sessionId?}`

**Hooks:**

- `/hooks/stop-failure`, `/hooks/session-end`, `/hooks/user-prompt-submit`
- `/hooks/await-reply` (GET long-poll for `chq-await`)

**Migration:**

- `attention_items`; `continue_policies`; `autonomy_check_templates`
- `sessions.attention_state TEXT`, `sessions.last_hook_at INTEGER`, `sessions.auto_continue_count INTEGER`

### C. Auto-continue guardrails (evaluated in order in `/hooks/stop`; the first hit stands down)

1. Global or per-session `autonomy_paused` (the kill switch).
2. The policy is `off`, or the session state is `awaiting_approval`.
3. A terminal marker appears in `last_assistant_message`, which closes the item as `idle_done`.
4. `background_tasks` has any non-terminal status, so defer (blitz #55754 rule).
5. The last event was a `StopFailure` with billing or auth errors (never) or `rate_limit` (leave it to `quota_auto_resume_*`).
6. `auto_continue_count >= maxContinues` (≤ 4), which notifies "auto-continue exhausted".
7. No-progress breaker: no PreToolUse or PostToolUse since the last auto-continue, or `last_assistant_message` hash equal to the previous one. Escalate.
8. Session cost ≥ `budgetUsd` (OTel `claude_code.cost.usage`), or wall-clock ≥ `maxWallMinutes`.
9. Quiet hours with `pause_autocontinue`.
10. Otherwise: increment the counter, write the audit row, and return `{"decision":"block","reason": policy.message}` (fast modes). Slow modes return `{}` and schedule the decision through the reply-waiter.

The counter resets on `UserPromptSubmit` (a human took over) and when a reply is delivered.

### D. `chq-await` reply-waiter (sketch)

```jsonc
// added by writeHooksConfig alongside the http Stop hook
{
  "matcher": "",
  "hooks": [
    {
      "type": "command",
      "command": "chq-await",
      "async": true,
      "asyncRewake": true,
      "timeout": 3600,
    },
  ],
}
```

```
chq-await: read stdin JSON -> session_id
  GET $CHQ_HUB/hooks/await-reply?session_id=… (x-hook-token, x-chq-machine), held up to ~3500 s
  200 {text}   -> print "[claudeHQ reply via dashboard]: <text>" to stderr; exit 2  (wakes Claude)
  204 / error  -> exit 0 (no wake)
hub: one waiter per session; a new Stop supersedes the old one (204); UserPromptSubmit/SessionEnd/pause -> 204
```
