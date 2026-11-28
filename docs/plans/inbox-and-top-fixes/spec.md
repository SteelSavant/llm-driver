---
status: active
priority: P0
created: 2026-11-28
ship: manual
---

# Inbox and top review fixes

## Goal

The 2026-11-28 review found that replying to a waiting Claude session from the dashboard does not work, nothing tells the user a session is waiting, the dashboard is unusable on a phone, and several security and robustness defects exist in the hub and agent. This plan fixes those defects and adds an attention inbox: the hub tracks which sessions need the user, notifies through ntfy, and the user can reply to background sessions from an Inbox page that works on a phone, including a usable terminal.

## Outcomes

- A reply typed in the dashboard reply box, or the Yes/No buttons, is submitted to Claude (carriage return) → T-001
- An agent that reconnects stays connected: a late close of its old socket does not evict it, and half-open sockets are detected by ping → T-002
- No session can be started outside the agent's project root, including through a symlink, and only allowlisted claude flags are accepted → T-003, T-004
- "Remember as rule" approves only the exact command or file approved; default auto-approve never covers sensitive paths; the safe-bash rule matches single safe commands only → T-005
- Normal dashboard use never hits 429; login is limited to 10 attempts per minute per client → T-006
- `/ws/dashboard` rejects foreign origins and responses carry CSP, X-Frame-Options, nosniff and Referrer-Policy → T-007
- When a session stops with a question, asks for permission, errors, or stalls, an attention item appears in `GET /api/attention` and is pushed to open dashboards within one hook round-trip → T-008, T-009, T-010, T-011, T-012, T-013
- The same transition sends one ntfy notification linking to `/inbox` → T-014
- From `/inbox` the user can read the last assistant message and send a reply to a background session, which resumes it and resolves the item → T-015, T-016, T-018
- At 390px wide the drawer is closed, a bottom nav is shown, a phone waking from sleep re-subscribes and shows live output, and notification `?action=` links work → T-017
- On a phone the terminal matches the phone's size, accepts typed input, stays above the soft keyboard, and offers a key bar for Esc, Shift+Tab, Tab, arrows, Ctrl+C and Enter → T-019, T-020, T-021

## Out of scope

- Auto-continue policies, kill switch, LLM judge (response-monitoring recs 7, 8, 11)
- Replying into sessions started in the user's own terminal (`asyncRewake` reply-waiter; needs a spike first)
- Web Push, installable PWA, ntfy action buttons, conversation/transcript view
- Dev-workspace features (projects page, diff view, git actions, previews)
- Deployment-only items: plain HTTP on LAN port 7700, Tailscale HTTPS certificates, node tagging
- Remaining medium/low code-review items not named in a task (global error handler, pagination bounds, dead SDK approval route, lint errors, replay page)
- Rewriting approval rules already stored in the production database

## Assumptions

- `claude --resume <id> --bg "<text>"` sends a follow-up turn to a background session on the devbox's installed Claude Code version. T-015 confirms this on the devbox before coding and records the result in `progress.md`.
- Sessions started interactively in a terminal get attention items and notifications but cannot be replied to from the inbox in this plan (`422`).
- ntfy is the only notification channel in this plan; the user supplies the topic URL through the existing notification config API.
- The dashboard has no test harness; frontend tasks are verified by type-check, grep checks and the manual steps below. Adding a dashboard test harness is not part of this plan.
- Default trusted proxies are loopback and private ranges (SWAG and the Tailscale sidecar); override with `CHQ_TRUST_PROXY`.

## Verification

- `bash /home/lasswellt/.claude/plugins/cache/blitz/blitz/3.16.0/scripts/tasks.sh verify inbox-and-top-fixes <id>` per task; `/blitz:check --scope plan inbox-and-top-fixes` before ship
- Run with Node 24 first on `PATH` (mise); the default Node 22 fails hub tests with a better-sqlite3 ABI error.
- Manual, after deploying hub and agent (`scripts/install-agent.sh` on devbox, rebuild on Unraid):
  1. `scripts/smoke-devbox.sh` passes.
  2. Start a background session that ends with a question; an item appears in `/inbox`, an ntfy notification arrives, and replying from the inbox resumes the session and clears the item.
  3. On a phone (or 390x844 emulation): drawer closed, bottom nav visible, no horizontal scroll on `/inbox`; lock and unlock the phone and confirm the terminal still streams; type into the terminal and use the key bar; `tput cols` in an attached shell-like check matches the phone's columns.
  4. Reply box and Yes/No buttons submit on a session waiting at a prompt.
  5. Navigate 30 pages quickly with full reloads: no 429. Eleven bad logins in a minute: 429.
