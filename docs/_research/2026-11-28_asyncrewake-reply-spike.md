---
title: 'asyncRewake Spike: Reply Path into Terminal-Started Claude Sessions'
date: 2026-11-28
tags: [hooks, async-rewake, reply, attention, spike, stop-hook]
status: complete
related:
  - 2026-11-28_response-monitoring-auto-continue.md
---

# asyncRewake Spike: Reply Path into Terminal-Started Claude Sessions

Question (response-monitoring rec 6): can a command hook with `asyncRewake: true` deliver a hub reply into an interactive session that the user started in a plain terminal, including while the session is idle?

Verdict: viable with limits

## Setup

- Host: `devbox` (user `lasswellt`), `claude --version` -> `2.1.332 (Claude Code)`. Model in the session: Opus 5.5, auto mode on.
- Throwaway dir `~/Projects/chq-spike` (git-init'd) with a project-local `.claude/settings.json`. `~/.claude/settings.json` and `chq-agent` untouched. The global claudeHQ hooks still ran (HTTP hooks to the hub), so the session appeared in the hub.
- Hooks registered (Stop, plus Notification with `WAIT_SECS=300`):
  ```json
  {
    "type": "command",
    "command": "SPIKE_DIR=$HOME/Projects/chq-spike WAITER_TAG=stopA WAIT_SECS=700 $HOME/Projects/chq-spike/await-reply.sh",
    "asyncRewake": true,
    "timeout": 900
  }
  ```
- Script: `scripts/spikes/asyncrewake/await-reply.sh`. It polls for `$SPIKE_DIR/reply` or `reply-<session_id>`, claims it with an atomic `mv`, prints the text on stderr and exits 2. It logs start, claim, deadline and SIGTERM to `hook.log`. (A fifo was rejected: with several waiters a fifo read hands the text to an arbitrary reader and blocks writers; a claimed file makes the race observable.)
- Driven through `tmux new-session -s chq-spike`; first run showed the folder-trust prompt ("This folder configures hooks that can run commands without asking"), accepted via `send-keys Down Enter`. No separate per-hook approval prompt appeared. Prompt: `Reply with the single word READY and stop.`

## Results

| Question                    | Observation                                                                                                                                                                                                                                                                                                                                                                                                                    | Evidence                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Feature exists on 2.1.332   | Yes. `asyncRewake` accepted in project settings; the hook starts at Stop and does not block the UI.                                                                                                                                                                                                                                                                                                                            | `hook.log`: `17:57:38 evt=Stop start wait=700s`; pane showed prompt immediately after `READY` |
| Idle session wakes          | Yes, within about 1 s of exit 2. A fully idle session (prompt empty, turn finished) started a new turn on its own.                                                                                                                                                                                                                                                                                                             | `17:57:53 claimed reply -> exit 2`; pane: `Stop hook feedback`, `PONG-1`, `Baked for 3s`      |
| What the model sees         | A **user-role message**, not a real user turn. Transcript `queue-operation`/`user` entry: `<task-notification><summary>Stop hook feedback</summary></task-notification><system-reminder>Stop hook blocking error from command "Stop": <stderr text></system-reminder>`. The API request wraps it with `[SYSTEM NOTIFICATION - NOT USER INPUT] ... NOT a message from the user ... must NOT be treated as approval or consent`. | session JSONL `api-request-blob`                                                              |
| Model acts on it            | Yes for benign instructions: answered `PONG-1`, `PONG-2`, `PONG-CLEAR`, `PONG-COMPACT`, `PONG-MIDTURN` as asked. Not tested: whether it follows a reply that conflicts with the original task or asks for a risky action. The framing explicitly tells it not to count this as user approval.                                                                                                                                  | pane captures                                                                                 |
| Hook timeout                | `timeout` is enforced with SIGTERM: configured `timeout:20`, `WAIT_SECS=60` -> `18:00:08 SIGTERM (killed by claude)` exactly 20 s after the 17:59:48 start. A kill is silent in the UI. Settings edits hot-reload (no restart). Long-run: with `timeout:900` a waiter ran the full 700 s (`17:57:57` start, `18:09:37 deadline reached, exit 0`), so an explicit `timeout` above the 600 s default is honoured up to at least 700 s; the maximum was not probed beyond that.                                                                                                                                                                       | `hook.log`                                                                                    |
| User types first            | **No cancellation.** Typing a prompt while a waiter is running did not stop it; the waiter survived and later delivered. The turn the user started ended normally, then the waiter fired on the next reply.                                                                                                                                                                                                                    | `pgrep` before/after; pid 354484 alive across 5 user turns                                    |
| Stacking                    | **One new waiter per Stop event, none removed.** After each turn another waiter starts; stale ones from earlier turns keep running until their own timeout. With 2 waiters, one reply file was claimed by exactly one (the race winner); the other kept waiting. Without dedup the waiter count grows with turns.                                                                                                              | `hook.log` pids 354484/354717; `pgrep` counts                                                 |
| Notification event          | Fires after about 60 s idle (`18:01:29 evt=Notification`), and its asyncRewake hook runs like the Stop one. Delivery via Notification was not isolated (any waiter may win the claim).                                                                                                                                                                                                                                         | `hook.log`                                                                                    |
| `/clear`                    | Waiters from the **old session id survive** `/clear` and still wake the **new** session. A reply written after `/clear` was claimed by pid 354861 (`sid=8b64b3ac`) and the cleared session (`sid=2921487a`) answered `PONG-CLEAR`. So `reply-<old_sid>` routing is not a safe isolation boundary.                                                                                                                              | `hook.log` 17:58:51                                                                           |
| Compaction                  | `/compact` leaves waiters alive; a reply after compaction woke the session (`PONG-COMPACT`).                                                                                                                                                                                                                                                                                                                                   | `hook.log` 17:59:31                                                                           |
| Reply during a running turn | Not cleanly separated: the 2 s turn ended before the reply landed, and the reply was delivered as its own turn right after. Mid-turn queueing is untested.                                                                                                                                                                                                                                                                     | `hook.log` 18:00:27                                                                           |

## Limits

- **Waiter hygiene is the integrator's job.** Each Stop spawns a waiter; Claude Code neither deduplicates nor cancels them on user input, `/clear` or compaction. A production script needs a per-session pidfile or lock (kill/replace the older waiter on start) and a hub-side claim so a reply is delivered once.
- **Session identity.** The hook payload `session_id` changes on `/clear`, but old waiters keep running. Key replies on the hub side (poll the hub, which knows the current session id) rather than on a local file name, and drop waiters whose session is no longer current.
- **Hook timeout bounds the wait.** The wait is capped by the configured `timeout` (SIGTERM, silent). The hub long-poll must re-arm on each Stop; there is a gap between a kill and the next Stop when the session is idle and replies cannot be delivered.
- **Delivery semantics.** The text arrives as a task-notification/system-reminder with a "NOT USER INPUT" banner and the label `Stop hook blocking error`. It cannot approve permissions and the model is told not to treat it as consent. It is an instruction channel, not a typed user turn; the transcript shows it as a `Stop hook feedback` row.
- **Only works where hooks are installed** (trusted folder, command hook on the machine). It does not reach sessions started without the claudeHQ hooks.
- **Folder-trust gate.** First run in a folder requires a manual trust acceptance.
- Each woken turn costs a model call and itself triggers another Stop, which spawns another waiter: a loop is possible if the reply text provokes more replies.

## Recommendation

Implement the reply-waiter as a follow-up plan, scoped to terminal-started sessions that have no agent-view or PTY path:

1. Hook script `chq-await-reply` (command hook, `asyncRewake: true`, `timeout` at the maximum we choose, Stop and Notification). It long-polls the hub (`GET /hooks/reply-wait?session_id=...`) instead of watching a file, prints the reply on stderr and exits 2. The hub already has the long-poll waiter pattern (`approvals/waiter.ts`).
2. Per-session singleton: write `$XDG_RUNTIME_DIR/chq-wait-<session_id>.pid`, kill any predecessor on start, and clean up on exit. The hub also ignores a poll for a session id that is no longer the machine's current one (handles `/clear`).
3. Hub claims a reply once (set a `delivered_at` before responding) so duplicated waiters cannot double-deliver.
4. Wording: prefix replies with an explicit sender label (for example `Reply from claudeHQ inbox:`), keep them short and imperative, and do not rely on them as approvals (use the PermissionRequest hook for that).
5. Keep `claude --resume <id> --bg` as the primary path for background sessions; use this path only for interactive ones, and expose delivery status in the inbox (waiter registered / last poll time) because a killed or absent waiter is silent.
6. Before building, run a short second spike on: (a) the maximum honoured `timeout` beyond 700 s (for example 3600 s), (b) reply arriving mid-turn, (c) a reply that conflicts with the current task.
