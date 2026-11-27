---
status: active
priority: P1
created: 2026-11-27
ship: manual
---

# claudeHQ × devbox integration (v1)

## Goal

Make claudeHQ the web control panel for the planned Arch "devbox" VM on Unraid.

It sees every Claude Code session on the devbox, and from the browser you can start sessions, open a live terminal, type into it, stop it, and approve permission prompts. It sits safely behind a mandatory login, on the tailnet and on the LAN-only `claudehq.levz.com`.

It builds on Claude Code's own background-session supervisor (agent view) and documented hooks, instead of claudeHQ's self-owned PTYs. The heavier subsystems stay in the code but are switched off on the Unraid deploy. The laptop (SSH, agent view, `dbx`) and Remote Control layers come with the devbox build and are not part of this plan.

## Outcomes

- **Auth:** the hub refuses dashboard, API and WebSocket access without a valid login.
  - Login is a token-based HttpOnly cookie.
  - Agent and hook tokens are mandatory and checked timing-safe.
  - The hub refuses to start without its tokens unless `CHQ_INSECURE_DEV=1`.

  Tasks: T-003, T-004, T-005

- **See sessions:** the dashboard lists every Claude session on the devbox (interactive and background) from `claude agents --json`, with kind, status, name and cwd, updated within about 5s. Tasks: T-008, T-009, T-010, T-011, T-013
- **Drive sessions:** from the dashboard a user can start a background session (`claude --bg`) in a chosen project, open it to a live terminal (`claude attach`), type into it, detach without killing it, and stop it. Tasks: T-010, T-012, T-013
- **Approvals:** a permission prompt in any devbox session appears in the dashboard and can be approved or denied.
  - With no answer within `CHQ_APPROVAL_WAIT_SECONDS` (default 240), Claude falls back to its normal terminal prompt instead of being denied.
  - Installing the hooks never removes the user's own hooks.

  Tasks: T-014, T-015

- **Deploy:** the hub runs on Unraid via Compose Manager.
  - No `docker.sock`; container, GitHub, jobs and scheduler features are off and hidden.
  - Reachable at `https://claudehq.<tailnet>.ts.net` and `https://claudehq.levz.com` (allowlisted).
  - The devbox agent runs as a systemd user service.

  Tasks: T-006, T-007, T-016, T-017, T-018, T-019

- **Baseline:** type-check and the full test suite are green on Node 24. Tasks: T-001, T-002

## Out of scope

- VM lifecycle (start, stop, snapshot) via `devboxctl` and a dashboard panel: phase 2.
- Cost tracking (OpenTelemetry) and finish/needs-input notifications: phase 2.
- The laptop `dbx` wrapper, Remote Control server and devbox provisioning: the devbox build plan, from `~/Projects/homelab/docs/research/2026-11-27_unraid-remote-dev-environment.md`.
- Running a claudeHQ agent on the laptop (the same binary works later).
- Deleting the container, GitHub App, jobs, queue, workforce or scheduler subsystems (kept, switched off).
- Public internet exposure of any kind.

## Assumptions

- The devbox VM exists before T-018/T-019 can be exercised end to end. Every other task verifies locally.
- The dashboard login is a single shared token (`CHQ_DASHBOARD_TOKEN`), with no per-user accounts. The user chose "both" access paths, and both use the token.
- The hub lives on Unraid, not in the devbox, so it stays up when the devbox is stopped.
- The agent connects to the hub over the LAN (`ws://<unraid-lan-ip>:7700`). The tailnet is for browsers.
- `claude agents --json` keeps the 2026-11-27 shape (claude 2.1.332). The adapter parses with `.passthrough()` and is the only module that knows the CLI.
- A PermissionRequest http hook that returns no decision leaves Claude's normal prompt in place. T-014 must confirm this against the hooks docs.
- Interactive sessions started outside `--bg` are listed, but may not be attachable. That is surfaced as status, not faked.

## Verification

- `bash /home/lasswellt/.claude/plugins/cache/blitz/blitz/3.16.0/scripts/tasks.sh verify claudehq-devbox-integration <id>` per task; `/blitz:check --scope plan claudehq-devbox-integration` before ship.
- Manual end to end, once the devbox exists and the stack is deployed:
  - `CHQ_URL=https://claudehq.<tailnet>.ts.net CHQ_DASHBOARD_TOKEN=... scripts/smoke-devbox.sh` (T-019) exits 0.
  - Open the dashboard on the phone over the tailnet, attach to a running session, and approve one prompt.
  - From a LAN client, `curl -s -o /dev/null -w '%{http_code}' https://claudehq.levz.com/api/sessions` returns 401.
  - From outside the LAN and tailnet, the same returns 403 (allowlist).
