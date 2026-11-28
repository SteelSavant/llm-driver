---
title: 'Development Workspace: Evolving claudeHQ from Session Monitor to a Desktop + Phone Dev Environment on the devbox'
date: 2026-11-28
tags:
  [
    architecture,
    workspace,
    ux,
    mobile,
    git,
    worktrees,
    file-browser,
    diff,
    terminal,
    port-preview,
    code-server,
    tailscale,
    security,
    roadmap,
  ]
status: complete
related:
  - claudehq-devbox-integration (docs/plans/claudehq-devbox-integration/spec.md)
  - workforce-management-platform
  - remote-console-patterns
  - container-orchestration-sandboxed-autonomy
  - docker-agent-spawning-github-ux-improvements
  - homelab/2026-11-27_devbox-management-web-and-laptop
  - homelab/2026-11-27_unraid-remote-dev-environment
packages: [shared, agent, hub, dashboard]
---

# Development Workspace: Evolving claudeHQ from Session Monitor to a Desktop + Phone Dev Environment on the devbox

## Summary

claudeHQ today is a good **session console**. It lists `claude --bg` agent-view sessions on the devbox, attaches a live xterm.js terminal, relays input and stop, and answers approvals through hooks, all behind a mandatory login. To become a place where you actually **do development work through Claude sessions**, from a laptop browser or a phone, it is missing everything that happens around a session:

- choosing the project
- seeing what Claude changed
- committing, pushing and opening the PR
- a plain shell
- previewing the dev server

The research points to a small, consistent feature set. Every comparable product (Claude Code Desktop/web, Remote Control, Conductor, vibe-kanban, claude-squad, Nimbalyst, Cursor cloud agents) converges on the same loop: **project → isolated worktree per task → session list with status → diff review (with comments back to the agent) → PR → archive**, plus a per-workspace terminal and optionally a run script with a preview port. None of them rebuilds a full editor.

**Recommendation: build the loop, embed or deep-link the editor, and don't proxy ports through the hub at first.**

- **Build:**
  - a projects page (git status per repo under `~/Projects`)
  - a richer session launcher (worktree, model, permission mode, templates)
  - a per-session **Changes** tab (read-only `git diff` rendered with diff2html, which works on a phone)
  - git actions via `git`/`gh` on the devbox
  - a confined read-only file viewer (CodeMirror 6)
  - a plain shell PTY behind a feature flag
- **Embed or deep-link instead of building an editor:** code-server on the devbox, exposed with the devbox's own `tailscale serve`, plus `vscode-remote://ssh-remote+devbox` links for the laptop. Monaco states it does not support mobile browsers. Rebuilding VS Code is out of scope.
- **Previews:** in v1, the agent lists listening ports and toggles the **devbox's own** `tailscale serve --https=<port>`. The hub never proxies arbitrary ports, which removes the SSRF and same-origin problems. A hub-side preview proxy is P2, only if needed, and only on a dedicated listener and origin.
- **Security work comes first (P0), before any file or shell surface ships:**
  - an Origin allowlist on `/ws/dashboard` and on mutating `/api/*`
  - realpath-based path confinement (today's check is lexical)
  - confining the legacy PTY `POST /api/sessions` path (unconfined `cwd` and arbitrary `flags` today)
  - per-user identity from `Tailscale-User-Login`, trusted only on a loopback listener
  - an audit entry for every write, shell and git action

The disabled subsystems (containers, GitHub App, jobs, scheduler) should mostly **stay off**. The scheduler is the exception: it is cheap to revive, because its cron runner exists but is never started, and it can be re-pointed at `hub:bg:start`. `gh` on the devbox replaces the GitHub App for this single-user deployment.

## Research Questions

1. What does a "development workspace" need here, and for each capability should we build it or embed it? Candidates: projects, launcher, files, diff, git, shell, ports, logs, layout, worktrees, code-server.
2. How do existing products compare, what patterns do they share, and what is the minimal valuable subset?
3. What does claudeHQ already have (file APIs, repos, workspaces, disabled features), with `file:line` citations, and where are the gaps?
4. What is the security model once the hub becomes a remote-code-execution and file-write surface? Covers auth, Tailscale identity headers, path confinement, port-proxy SSRF and the audit log.
5. What phased roadmap (P0/P1/P2) follows, with effort, protocol/API additions and affected packages?

## Findings

### F1. Baseline and prior research (not repeated here)

- **Devbox architecture** (`homelab/2026-11-27_unraid-remote-dev-environment.md`): headless Arch VM, reached by SSH + tmux, VS Code Remote-SSH and Claude Code Remote Control.
  - Dev servers go "through SSH port forwarding or `tailscale serve`" (Q4).
  - The VM is the trust boundary: no `docker.sock`, no `/mnt/user` mounts.
  - **Note:** that document does _not_ evaluate code-server. Editor access there is Remote-SSH only. This document adds the browser-editor question.
- **Management layers** (`homelab/2026-11-27_devbox-management-web-and-laptop.md`): laptop (SSH + agent view + `dbx`), Remote Control for zero-build phone access, and claudeHQ as the fleet/approvals/VM dashboard.
  - Integrate only through documented surfaces (agent view CLI, `http` hooks, OpenTelemetry). Don't parse transcript JSONL.
  - CloudCLI's 2026 unauthenticated WebSocket-shell RCE (GHSA-gv8f-wpm2-m5wr) is the cautionary tale for exactly the shell and file features this document proposes.
- **v1 integration plan** (`docs/plans/claudehq-devbox-integration/spec.md`): mandatory token-cookie auth, agent-view sessions, attach/stop, hook approvals, and the Unraid deploy with containers/GitHub/jobs/scheduler off.
  - VM lifecycle (`devboxctl`) and notifications are "phase 2" (spec.md:44-51). This document does not re-plan them.
- **Earlier claudeHQ research** covered the job/workspace/container model (2026-03-15 workforce, 2026-03-16 containers, 2026-04-09 docker spawning) and console UX patterns (2026-03-15 remote console). This document reuses their worktree and template conclusions and does not revisit container orchestration.

### F2. Current claudeHQ state (code audit, 2026-11-28, `main` @ 951d376)

#### What exists and is wired in prod

| Capability                     | Where                                                                                                            | Notes                                                                                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent-view list (5 s poll)     | `agent/src/daemon.ts:533-567`, `agent/src/agent-view.ts:81-107`                                                  | `.passthrough()` schema. Extra fields such as `waitingFor` are dropped when mapped to `AgentViewSessionInfo` (`shared/src/protocol.ts:96-105`).                                                 |
| Start bg session               | `hub/src/routes/sessions.ts:262-329` → `hub:bg:start` (`protocol.ts:148-153`) → `daemon.ts:577-609`              | Only `prompt` + `cwd`. The adapter already accepts `extraArgs` (`agent-view.ts:119-125`), but nothing passes them.                                                                              |
| Project-root confinement       | `daemon.ts:578-587`, `attach-pool.ts:21-25`                                                                      | `isWithinRoot` is **lexical** (`path.resolve`): symlinks inside `~/Projects` escape it. Only applied to `hub:bg:start`.                                                                         |
| Attach / input / detach / stop | `attach-pool.ts:54-112` (cap 4, `daemon.ts:66`), `sessions.ts:331-386`                                           | `PtySession` is generic (`command`, `args`, `cwd`, `env`: `agent/src/session.ts:21-26`), so it is reusable for a plain shell.                                                                   |
| Terminal                       | `dashboard/app/composables/useTerminal.ts:34-52`                                                                 | Fit + WebGL addons. The ResizeObserver only refits locally. **No resize message exists after attach** (cols/rows only on `hub:bg:attach`, `protocol.ts:156-161`).                               |
| Hook events stored             | `hub/src/routes/hooks.ts:65-73` (PostToolUse) → `dal.ts:193,462`                                                 | Edit/Write `tool_input` (file paths) is already captured per session. **No REST route exposes `listSessionEvents`.**                                                                            |
| Auth                           | `hub/src/auth.ts:73-127`, `server.ts:112-164`                                                                    | HMAC cookie, `SameSite=Strict`, HttpOnly. Logout only clears the cookie (stateless, so a leaked cookie stays valid up to 7 days). **No Origin check on `/ws/dashboard`** (`server.ts:158-164`). |
| Audit log                      | `hub/src/audit-log.ts`, e.g. `sessions.ts:314-320`                                                               | `actor` is the constant `'dashboard'`/`'user'`, so there is no identity. `POST /api/sessions/:id/input` is not audited.                                                                         |
| Templates                      | `shared/src/templates.ts`, `hub/src/routes/templates.ts:75-98`                                                   | Has prompt/cwd/flags/machine/variables. `launch` only resolves params, targets the PTY path, and builds a `RegExp` from unescaped variable names (`templates.ts:84`).                           |
| Git helpers (agent)            | `agent/src/git-ops.ts` (`getStatus`, `getDiffSummary`, `isGitRepo`, commit/push), `container-worktree.ts:20-112` | All use `execFileSync` with arg arrays. Only used by container/workspace code paths today.                                                                                                      |

#### Legacy and partial pieces

- **PTY sessions** (`POST /api/sessions`, `sessions.ts:69-142` → `daemon.ts:482-511`):
  - `cwd` is not confined, and `flags` are passed straight to `claude`.
  - The dashboard's `NewSessionModal.vue:35` still posts here with a free-text `cwd` (`:88`). Only `sessions/index.vue:50` uses the bg path.
  - This is the biggest existing hole relative to a "workspace" threat model.
- **Repos registry** (`hub/src/routes/repos.ts:6-132`): a hub-side table of _remote_ git URLs plus setup commands for the jobs pipeline. It does not know what is checked out in `~/Projects`.
- **Workspaces** (`migrations/007_workforce.sql:25-39`, `dashboard/app/pages/workspaces/index.vue:11-15`): the table exists, but the page is a placeholder. The agent ignores `hub:workspace:*` (`daemon.ts:339-342`). The page is gated behind `github` (`dashboard/app/stores/features.ts:7-15`).
- **Not implemented on the agent:** `hub:session:resume` and the queue messages (`daemon.ts:295-302`).
- **Dashboard → hub WS** carries only `subscribe`/`unsubscribe` (`protocol.ts:362-365`). Terminal input goes over REST.

#### Disabled in prod (`deploy/unraid/docker-compose.yml:79-82`, `server.ts:37-57, 100-110, 187-196`)

| Flag         | What it is                                                                                                        | Revive for the workspace?                                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `containers` | `ContainerOrchestrator` (dockerode) + `/api/agents/spawn` + agent `ContainerPool`/setup pipeline/egress allowlist | **No on Unraid.** It needs `docker.sock`, the documented escape path. If sandboxed runs are ever wanted, run the agent-side `ContainerPool` against the **devbox's own** Docker (P2+).                                                         |
| `github`     | GitHub App/PAT client, PR tracking, webhooks, Checks                                                              | **Mostly no.** `gh` on the devbox (already authenticated per the homelab bootstrap) covers PR create/status for one user. Webhooks would need public ingress (Funnel is off).                                                                  |
| `jobs`       | Clone → worktree → container → commit → PR pipeline (requires `github`)                                           | **No.** The workspace loop (bg session in a worktree → diff → commit/PR) replaces it with documented Claude primitives.                                                                                                                        |
| `scheduler`  | Scheduled-task CRUD routes                                                                                        | **Yes, cheaply.** `startCronRunner` (`hub/src/cron.ts:60-110`) is **never started**: only `isValidCron`/`calculateNextRun` are imported (`routes/scheduled-tasks.ts:5`). Wire `onTrigger` to `hub:bg:start` with project-root confinement (S). |

### F3. Comparable products (fetched 2026-11-28)

**Claude-session orchestration UIs**

- **Claude Code Desktop / on the web:**
  - parallel sessions with an optional **Worktree** ("an isolated copy of the project")
  - a **Changes** card that opens a diff where you comment on lines and send them; Claude's fix returns "as a new diff you can review"
  - PRs shown "with the status of its CI checks", with Auto-fix and Merge-when-ready (needs `gh`)
  - a Browser pane that starts a dev server from `.claude/launch.json`
  - a file pane (view-only for SSH/cloud sessions) and an integrated terminal
- **Remote Control:** chat, `@` file completion, attachments and model switching on the phone. "A connected device's diff pane shows your changes" against the default branch. Push notifications: "Push when actions required". No file browser or terminal is listed. Outbound HTTPS only.
- **Agent view:**
  - background sessions move into `.claude/worktrees/` on first edit (`worktree.bgIsolation: "none"` disables this)
  - `claude agents --json` exposes `state` (`working|blocked|done|failed|stopped`), `status`, and **`waitingFor`** (`permission prompt|input needed|…`)
  - the docs say not to read `~/.claude/jobs/`, whose contents "aren't a stable interface"
- **Conductor:** each task gets a "workspace, branch, files, terminal, diff, and review path". Setup, run and archive scripts. `CONDUCTOR_PORT` with ten ports per workspace. Active: 0.101.0 on 2026-11-25.
- **vibe-kanban:** each workspace has "a branch, a terminal, and a dev server". Diff with inline comments sent to the agent, a built-in preview browser, AI-written PRs. The company shut down (2026-04-10); the project is community-maintained (v0.1.46, 2026-11-15).
- **claude-squad:** tmux plus a worktree per instance. Toggle preview/diff; commit+push or commit+pause. v1.0.20, 2026-08-20.
- **Crystal:** deprecated (last release 2026-02-26) and replaced by **Nimbalyst**: worktree opt-in, "Every AI edit is surfaced as a diff you can inspect and approve", kanban, iOS app.
- **Others:**
  - **Omnara** pivoted to a managed agent platform with per-tool approvals.
  - **opcode** (Tauri) does checkpoint timelines, CLAUDE.md editing and usage analytics, but no worktrees or PRs.
  - **CloudCLI** has a shell, a file tree with "live editing", git stage/commit, and a mobile layout. Very active (v1.37.11), but it has the 2026 RCE history.
- **Cursor cloud agents:** one isolated VM per agent, `.cursor/environment.json`, branch → "merge-ready PRs", web/iOS/PWA access, and takeover of the remote desktop/browser.

**Remote dev environments**

- **code-server:**
  - Ports: `/proxy/<port>/` (prefix stripped, so the app needs relative URLs), `/absproxy/<port>/` (the app needs base-path config), or `--proxy-domain` (one subdomain per port, recommended; needs wildcard DNS and cert).
  - Auth: password (Argon2 option) or `--auth none` behind an authenticating proxy. "Never expose code-server directly to the internet without some form of authentication and encryption."
  - iPad PWA works, but the terminal has known issues: keyboard dismissal, `ctrl+c`, copy/paste. Safari needs a trusted cert for WebSockets.
  - Nothing documented about iframing.
- **OpenVSCode Server:** no auth by default since v1.64 ("anyone can access the IDE using just the hostname and port"). `--connection-token[-file]`. No port proxy.
- **VS Code Remote Tunnels:** GitHub/Microsoft sign-in, relayed through Azure dev tunnels, vscode.dev URL usable in any browser, "designed for one user or client at a time". You can deep-link to it but not embed it.
- **Coder:**
  - Subdomain apps `<port>--<agent>--<workspace>--<user>--apps.<domain>`, with sharing levels owner/authenticated/public.
  - Path apps "share the same origin as the Coder API… can expose the deployment to cross-site-scripting (XSS) attacks", and "A malicious workspace could reuse Coder cookies to call the API". Coder recommends `--disable-path-apps`.
  - Vite, Next and React dev servers need wildcard (subdomain) access.
- **Codespaces:** `https://CODESPACENAME-PORT.app.github.dev`, private by default, with "authentication cookies with a 3-hour expiry period".
- **Ona (formerly Gitpod):** one URL per port with admission levels (`creator_only` by default); strips client `X-Forwarded-*`. Now "background agents in the cloud". Joined OpenAI in August 2026, so it is not a self-host option.

### F4. Security facts (fetched 2026-11-28)

**Tailscale Serve identity** (kb/1312/serve)

- Serve sets `Tailscale-User-Login`, `-Name` and `-Profile-Pic`.
- "not populated for traffic originating from tagged devices". Funnel traffic "does not include identity headers".
- Serve strips incoming copies "to avoid header spoofing".
- Best practice is that the backend "only … listen on localhost".
- `Tailscale-App-Capabilities` (v1.92+, `--accept-app-caps`) can carry grant-based capabilities.
- `tailscale whois [--json] <ip:port>` maps a tailnet IP to a user (kb/1080/cli).
- **What this means here:** the hub also listens on `0.0.0.0:7700` for SWAG and the agent, so LAN clients can forge these headers there.

**Cookies and "site"** (MDN, Public Suffix List)

- `SameSite=Strict` is scoped to the **site** (registrable domain), not the origin.
- `ts.net` is on the Public Suffix List, so every `*.<tailnet>.ts.net` host is **same-site** with the hub. The same applies to every `*.levz.com` host relative to `claudehq.levz.com`.
- Cookies also ignore ports, so `claudehq.levz.com:8443` receives `claudehq.levz.com`'s host-only cookie.

**WebSocket hijacking (CSWSH)** (OWASP WebSocket cheat sheet)

- "Browsers include cookies in WebSocket handshake requests."
- "Validate the Origin header on every handshake" with "an explicit allowlist".

**SSRF** (OWASP SSRF cheat sheet)

- "Do not accept complete URLs from the user". Build the target from an allowlisted entry.
- Deny-lists are bypass-prone. Allowlisting a domain does not stop DNS rebinding. Don't follow redirects.

**Dev servers**

- Vite `server.allowedHosts` defaults to localhost and IPs; `true` "allows any website to send requests to your dev server through DNS rebinding attacks".
- Vite CVE-2025-24010: missing Origin/Host validation let "Any websites… send any requests to the development server and read the response".
- webpack-dev-server CVE-2025-30360: Origin bypass via IP addresses enabled CSWSH and source theft.

**Node path confinement**

- `fs.realpath` resolves symlinks, but "Hard links and bind mounts can expose a file system entity through many pathnames".
- `O_NOFOLLOW` fails on symlinks.
- Avoid check-then-use races: "open/read/write the file directly and handle the error".
- The Node permission model (now Stable) "does not protect against malicious code", follows symlinks outside granted paths, and is bypassed by existing file descriptors. It is not a boundary.

**Editors**

- Monaco's README answers "Is the editor supported in mobile browsers…?" with **"No."** Issue #246 ("Any Plan for Mobile") is open.
- CodeMirror 6 uses "the platform's native selection and editing features on phones". `@codemirror/merge` offers `MergeView` and `unifiedMergeView` with `collapseUnchanged` and `mergeControls`.
- diff2html renders a unified `git diff` as line-by-line or side-by-side HTML with no editor.

## Analysis

### A1. What "development workspace" means for this deployment

The constraint that shapes everything is **phone + desktop over Tailscale, one user, one devbox, Claude does most of the typing**. On a phone you don't write code. You:

1. pick a project
2. start or steer a session
3. answer prompts
4. review what changed
5. ship it (commit / PR)
6. occasionally run a command or open the running app

On a desktop you add real editing, but the laptop already has VS Code Remote-SSH (homelab doc), and code-server can cover the browser-only case. So claudeHQ's job is the **review-and-ship loop around Claude sessions**, plus thin access to shell, files and previews. It is not an IDE.

### A2. Build vs embed, per capability

| #   | Capability                              | Verdict                                                         | Why / how                                                                                                                                                                                                                                                                                                                                                   |
| --- | --------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Project picker / repo list + git status | **Build** (agent scan)                                          | No product gives this for an arbitrary `~/Projects`. Agent scans depth ≤2 for `.git`, then runs `git status --porcelain=v2 --branch` and `git worktree list --porcelain`. Reuse `git-ops.ts:getStatus`. Hub caches per machine.                                                                                                                             |
| 2   | New-session launcher + templates        | **Build** (extend)                                              | Structured options (`worktree`, `model`, `permissionMode`, `name`, `agent`) mapped by the agent to an **allowlist** of `claude` flags through the existing `extraArgs`. Re-point `templates/:id/launch` at bg sessions.                                                                                                                                     |
| 3   | Diff viewer ("what Claude changed")     | **Build** (read-only)                                           | The core review screen in every comparable product. Agent runs `git diff <base>...` plus untracked files in the session's worktree. Render with **diff2html** (mobile-friendly, no editor). Add CodeMirror `unifiedMergeView` per file on desktop. Use PostToolUse events as the "touched files" index.                                                     |
| 4   | Review comments → session               | **Build** (small)                                               | Comments get serialized into a message written to the attach PTY (the same path as typed input). This is the Claude Desktop/vibe-kanban pattern, and its value is high.                                                                                                                                                                                     |
| 5   | File tree + viewer                      | **Build read-only**; editing **P2**                             | Confined `list`/`stat`/`read` with size cap and binary sniff. CodeMirror 6 read-only (mobile-capable). For editing, deep-link to code-server first and build in-place editing later only if the phone actually needs it.                                                                                                                                    |
| 6   | Git ops (branch, commit, push, PR)      | **Build** (thin wrappers over `git`/`gh` on the devbox)         | `gh pr create --fill`, `gh pr view --json` for status. Confirmation dialogs. No GitHub App.                                                                                                                                                                                                                                                                 |
| 7   | Worktree management                     | **Build** (list/open/remove/prune)                              | Agent view creates `.claude/worktrees/*` automatically. Users need to see orphans and clean them up ("archive" in Conductor terms). Never delete a dirty worktree without explicit confirmation.                                                                                                                                                            |
| 8   | Plain shell PTY                         | **Build** (reuse `PtySession`)                                  | `$SHELL -l` in a confined cwd. Same xterm component, separate session kind, feature-flagged. Marginal risk is modest: a bypass-permissions Claude session is already arbitrary code execution, but audit it.                                                                                                                                                |
| 9   | Dev-server port preview                 | **Delegate to devbox `tailscale serve`** (P1); hub proxy **P2** | Agent lists listening TCP ports owned by the user (`/proc/net/tcp*` or `ss -ltnp`) and maps them to project cwd. "Expose" runs `tailscale serve --bg --https=<port> http://127.0.0.1:<port>` on the devbox, giving a real cert and tailnet ACLs, off the hub's host so the hub's host-only cookie is never sent. The hub never connects to arbitrary ports. |
| 10  | Logs                                    | **Build** (small)                                               | `claude logs <id>` for agent-view sessions (documented CLI). `journalctl --user -u <unit>` for user services, from a fixed allowlist.                                                                                                                                                                                                                       |
| 11  | Multi-pane layout                       | **Build** (desktop); tabs on phone                              | Session page becomes Terminal / Changes / Files / Preview. On desktop, a two-pane split (terminal + changes). Vuetify `VTabs`/`VWindow` covers mobile. A split component is the only new UI dependency.                                                                                                                                                     |
| 12  | Full editor                             | **Embed / deep-link** code-server; don't rebuild                | code-server as a devbox systemd user service on `127.0.0.1`, exposed by devbox `tailscale serve --https=8443`. claudeHQ shows "Open in editor" links (and `vscode-remote` links for the laptop). Iframing is undocumented and same-site cookie issues apply, so open it in a new tab.                                                                       |
| 13  | VS Code tunnel / vscode.dev             | **Optional deep-link**                                          | Works from any browser but goes through Microsoft's relay and sign-in. Remote-SSH from the laptop is already the primary path.                                                                                                                                                                                                                              |

### A3. Minimal valuable subset (from the product comparison)

The shared core across products is: (1) a worktree per task, (2) a session list with needs-input status, (3) a diff against base with comments back to the agent, (4) commit/PR, (5) archive or cleanup, (6) a terminal per workspace.

claudeHQ already has (2) and (6), and (1) comes free from agent view. **The minimal increment is (3) + (4) + (5) plus a project picker.** Preview, the file browser and the shell are second-tier: valuable, but every product treats them as auxiliary. Push on `waitingFor` is the highest-value phone feature after the diff (Remote Control's "Push when actions required"), and the agent already receives the field.

### A4. Security model: what changes when files, shell and git ship

Threat sources, in order of likelihood:

1. **Code Claude runs or writes** (a dev server, a test, a postinstall script) attacking the dashboard from the browser. Previews are the delivery vehicle.
2. **A stolen or replayed session cookie** (7-day TTL, no server-side revocation).
3. **LAN clients** reaching `:7700` directly, which bypasses Tailscale.
4. **Path escapes** from confinement bugs.

Design consequences:

- **Origin checks are now mandatory.** A preview on any same-site host, meaning any `*.<tailnet>.ts.net` or `*.levz.com` host including the devbox's own Serve URL, gets the `SameSite=Strict` cookie attached to requests it makes to the hub. The hub's `/ws/dashboard` accepts any Origin (`server.ts:158-164`), so a malicious preview could open a dashboard socket today.
  - REST mutations are partly protected by the JSON-only content-type parser (`server.ts:168-175`) plus CORS. Add an explicit Origin/`Sec-Fetch-Site` check anyway.
- **Never serve previews on the hub's origin** (Coder's path-app warning). Don't forward the hub cookie upstream if a hub proxy is ever built.
- **Identity:** keep the token cookie as the auth gate, and add actor identity.
  - Run a second Fastify listener (or a socket check) on `127.0.0.1:7700` that Tailscale Serve uses. Trust `Tailscale-User-Login` only on that listener, because Serve strips client copies.
  - On the LAN `0.0.0.0:7700` listener (SWAG, agent), ignore those headers entirely.
  - Optional hardening: require the header to match an allowlisted login for privileged actions (shell, git push, file write) when the request came via Serve, and refuse those actions on the LAN/SWAG path unless explicitly enabled.
  - Record the login as `actor` in the audit log.
- **Path confinement belongs on the agent**, because the agent does the FS operations:
  1. `realpath` both the root and the target, then check that the prefix plus separator matches.
  2. Open with `O_NOFOLLOW` on the final component.
  3. Do all work through the opened fd (no stat-then-open).
  4. Reject hard-linked files (`nlink > 1`) for writes.
  5. Deny-list `.git/` internals for writes and `.env*`/key files for reads unless opted in.
  6. Cap read size (e.g. 2 MB) and directory listing length.

  Apply the same `realpath` check to `hub:bg:start` and to the legacy PTY path. The Node permission model is not a substitute.

- **Command surfaces stay closed-world.** Git and `gh` operations are fixed verbs with `execFile` argument arrays (the existing pattern). Branch names are validated (`git check-ref-format`). No free-form "run git command". The shell is the only free-form surface: it is explicit, feature-flagged and audited.
- **Audit everything that mutates:** shell open/close (not keystrokes), file write, git commit/push/PR, worktree delete, port expose/unexpose, session start/stop/input. Include the actor, the machine and the realpath.
- **Revocation:** add a server-side session nonce or epoch, so "log out everywhere" invalidates cookies. Consider a shorter TTL when shell or write features are enabled.

## Recommendations

Effort: **S** ≤ 1 day, **M** 2–4 days, **L** 1–2 weeks. Packages: sh = shared, ag = agent, hb = hub, db = dashboard.

### P0: Make it safe to grow and close the review loop

1. **Security prerequisites (M; sh/ag/hb/db).**
   - Origin allowlist (config `CHQ_ALLOWED_ORIGINS`, defaulting to the Serve and SWAG hostnames) on the `/ws/dashboard` handshake and on non-GET `/api/*`.
   - Replace lexical `isWithinRoot` (`attach-pool.ts:21-25`) with a realpath check.
   - Make `POST /api/sessions` (PTY) honour `defaultCwd` and an allowlist of flags, or disable it when `defaultCwd` is set. Point `NewSessionModal` at bg sessions.
   - Loopback-only trust for `Tailscale-User-Login` → `actor` in the audit log. Audit `POST /api/sessions/:id/input`.
   - Session epoch for revocation.
2. **Projects page (M; sh/ag/hb/db).**
   - Protocol: `hub:projects:list {requestId}` → `agent:projects {requestId, projects: ProjectInfo[]}`, where `ProjectInfo = {path, name, branch, upstream?, ahead, behind, dirty, untracked, lastCommit:{sha,subject,at}, worktrees:[{path,branch,isClaude}]}`.
   - REST: `GET /api/machines/:id/projects` (cached 10 s).
   - UI: `pages/projects/index.vue` with cards (VSkeletonLoader / VAlert empty / VAlert error + retry) and a "New session here" action.
3. **Launcher v2 + templates on bg sessions (S–M; sh/ag/hb/db).**
   - Extend `hubBgStartSchema` with `options: {worktree?: boolean, model?: string, permissionMode?: enum, name?: string}`.
   - The agent maps these to an allowlist of CLI flags via the existing `extraArgs`. Verify each flag against `claude --bg --help` on the devbox first.
   - Re-point `POST /api/templates/:id/launch` to create a bg session, and escape variable names in the `RegExp`.
4. **Changes tab (M; sh/ag/hb/db).**
   - Protocol: `hub:git:diff {requestId, cwd, base?, path?}` → `agent:git:diff {requestId, files:[{path,status,additions,deletions}], patch (≤1 MB, truncated flag)}`.
   - REST: `GET /api/sessions/:id/changes`, which resolves the session's cwd/worktree. Also `GET /api/sessions/:id/events` to expose the existing `listSessionEvents` (`dal.ts:462`) for the "touched files" list.
   - UI: diff2html line-by-line on phone, side-by-side on desktop.
5. **Session ergonomics (S; sh/ag/db).**
   - Add `hub:bg:resize {sessionId, cols, rows}` (and the same for shells), wired to `useTerminal`'s ResizeObserver.
   - Carry `waitingFor` through `agentViewSessionSchema` and show it as the status chip.
   - A mobile key bar (Esc, Tab, Ctrl-C, arrows, Enter) above the input.

### P1: Ship from the browser

6. **Git actions (M; sh/ag/hb/db).**
   - `hub:git:op {requestId, cwd, op: 'commit'|'push'|'branch'|'switch'|'pr-create'|'pr-status', args}` with per-op Zod schemas.
   - The agent runs fixed `git`/`gh` argv. Results are `{ok, stdout≤64 KB, stderr}`.
   - REST: `POST /api/machines/:id/git/:op`. Every op is audited. Push and PR require a confirm dialog.
7. **Review comments → session (S; db/hb).** Collect line comments in the Changes tab and send them as one composed message through the existing input path (attach PTY write). Show that the next diff refreshes on the PostToolUse/Stop hook.
8. **Worktree manager (S–M; ag/hb/db).** List from `git worktree list --porcelain` per project, marking `.claude/worktrees/*`. Actions: open session there, remove (refuse dirty unless forced with confirm), prune.
9. **Read-only file browser (M; sh/ag/hb/db).**
   - Protocol: `hub:fs:list|stat|read {requestId, path}` → `agent:fs:result`. Confinement as in A4.
   - REST: `GET /api/machines/:id/fs?path=` and `/fs/content?path=`.
   - UI: VTreeview plus a CodeMirror 6 read-only viewer, linked from Changes rows.
10. **Plain shell (S–M; sh/ag/hb/db).**
    - New feature flag `features.shell` (default off).
    - Protocol: `hub:shell:open {shellId, cwd, cols, rows}` / `hub:shell:close`. Output reuses `agent:session:output`, input reuses `hub:session:input`. The agent spawns `PtySession({command: $SHELL, args:['-l']})`.
    - Cap 2 per machine, 30-minute idle kill. Sessions are stored with `source='shell'` and are not recorded by default.
11. **Port previews via devbox Tailscale Serve (M; sh/ag/hb/db).**
    - Protocol: `agent:ports {ports:[{port, pid, cmd, cwd?, exposed, url?}]}` pushed on change.
    - `hub:ports:expose|unexpose {port}`: the agent runs `tailscale serve --bg --https=<port> http://127.0.0.1:<port>` (requires `tailscale set --operator=$USER` on the devbox) and reports the URL.
    - Only ports > 1024 owned by the agent's uid. UI: "Open preview" opens a new tab.
    - Document Vite `server.allowedHosts: ['devbox.<tailnet>.ts.net']`.
12. **Editor deep-links (S; sh/db).** Machine config `editor: {webUrl?: "https://devbox.<tailnet>.ts.net:8443/?folder={path}", sshHost?: "devbox"}`. Buttons: "Open in code-server" and "Open in VS Code (laptop)" (`vscode://vscode-remote/ssh-remote+{sshHost}{path}`). code-server is installed on the devbox (devbox build plan), bound to localhost, with password auth.
13. **Needs-input push (S; hb).** When `waitingFor` transitions to set, fire the existing notification webhooks (ntfy). Make sure the phone gets a link straight to the session.
14. **Revive the scheduler (S; hb).** Start `startCronRunner` (`cron.ts:60`) from `server.ts`, with `onTrigger` → `hub:bg:start` (confined cwd). Keep `features.scheduler` as the gate.

### P2: Only if usage shows the need

15. **In-browser file editing (M; ag/hb/db).** `hub:fs:write {path, content, expectedMtime|sha}` gives optimistic concurrency. Write atomically (temp file in the same dir, then rename) with `O_NOFOLLOW`, and audit the diff hash. CodeMirror 6 editable (works on mobile, unlike Monaco).
16. **Multi-pane workspace layout (M; db).** A desktop split view (terminal | changes | preview iframe for Serve-exposed ports), with the layout persisted per project in `localStorage`.
17. **Hub-proxied previews (L; hb/ag/db).** Only if devbox Serve is unsuitable.
    - A dedicated listener and origin, on a separate registrable domain or at least a separate host that never receives the hub cookie.
    - A port allowlist from `agent:ports`, the upstream fixed to `127.0.0.1` on the devbox via an agent tunnel (no hub-side DNS), no redirects followed, hub cookies stripped, and a separate short-lived preview token.
18. **Clone into `~/Projects` (S–M; ag/hb/db).** "New project from GitHub URL" runs `git clone` via the agent (URL validated as `https://github.com/<owner>/<repo>` or an `ssh` form), reusing parts of the repo registry UI.
19. **Devbox-local sandboxed runs (L; ag).** If wanted, point the existing `ContainerPool` and setup pipeline at the devbox's own Docker, never Unraid's.

## Risks

| Risk                                                                                        | Likelihood | Impact | Mitigation                                                                               |
| ------------------------------------------------------------------------------------------- | ---------- | ------ | ---------------------------------------------------------------------------------------- |
| Malicious preview/dev-server JS hijacks `/ws/dashboard` (same-site cookie, no Origin check) | Medium     | High   | P0 Origin allowlist; previews never on the hub origin; Serve previews on the devbox host |
| Symlink in `~/Projects` escapes confinement (lexical check)                                 | Medium     | High   | realpath + `O_NOFOLLOW` + fd-based ops on the agent (rec 1, 9)                           |
| Legacy PTY path launches Claude anywhere with arbitrary flags                               | Medium     | High   | Confine or disable `POST /api/sessions` (rec 1)                                          |
| Forged `Tailscale-User-Login` via the LAN listener / SWAG                                   | Medium     | Medium | Trust only on a loopback listener; ignore on `0.0.0.0`                                   |
| Stolen session cookie (7-day, no revocation) gives shell + git push                         | Low        | High   | Session epoch revocation; shorter TTL with shell on; tailnet-only; audit                 |
| Agent-view CLI/JSON changes (research preview)                                              | Medium     | Medium | Keep `agent-view.ts` the only adapter; `.passthrough()`; verify flags per release        |
| `claude --bg` flag set differs from interactive (model/permission flags)                    | Medium     | Low    | Verify with `--help` on the devbox before exposing options; allowlist                    |
| Large diffs or binary files freeze the phone                                                | Medium     | Low    | Truncate patch at 1 MB; per-file lazy load; binary detection                             |
| Scope creep toward an IDE                                                                   | High       | Medium | Editing via code-server deep-link; in-app editing only P2                                |
| code-server terminal/keyboard quirks on iOS                                                 | Medium     | Low    | Use claudeHQ's own xterm shell on the phone; code-server for desktop                     |
| `tailscale serve` requires operator rights on the devbox                                    | Low        | Low    | `tailscale set --operator=$USER` in devbox bootstrap; document                           |
| Dev servers reject the Serve Host header (Vite `allowedHosts`)                              | High       | Low    | Document the per-project `allowedHosts`; show a hint on 403                              |

## Sources

Fetched 2026-11-28 unless noted. The prior research documents were read locally.

**Claude Code and orchestration UIs**

- https://code.claude.com/docs/en/desktop
- https://code.claude.com/docs/en/claude-code-on-the-web
- https://code.claude.com/docs/en/remote-control
- https://code.claude.com/docs/en/agent-view
- https://cursor.com/docs/cloud-agent
- https://conductor.build (home, /docs/, /changelog, /docs/reference/scripts, /docs/reference/conductor-json)
- https://github.com/stravu/crystal
- https://nimbalyst.com
- https://github.com/smtg-ai/claude-squad
- https://github.com/BloopAI/vibe-kanban and https://vibekanban.com/blog/shutdown
- https://github.com/omnara-ai/omnara
- https://github.com/getAsterisk/opcode
- https://github.com/siteboon/claudecodeui

**Remote dev environments**

- https://coder.com/docs/code-server/guide
- https://coder.com/docs/code-server/FAQ
- https://coder.com/docs/code-server/ipad
- https://github.com/gitpod-io/openvscode-server
- https://code.visualstudio.com/docs/remote/tunnels
- https://code.visualstudio.com/docs/debugtest/port-forwarding
- https://coder.com/docs/admin/networking/port-forwarding
- https://coder.com/docs/admin/networking/wildcard-access-url
- https://coder.com/docs/tutorials/best-practices/security-best-practices
- https://docs.github.com/en/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace
- https://docs.github.com/en/codespaces/reference/security-in-github-codespaces
- https://ona.com/docs/ona/integrations/ports
- https://ona.com/ and https://ona.com/stories/ona-joins-openai

**Security**

- https://tailscale.com/kb/1312/serve
- https://tailscale.com/kb/1242/tailscale-serve
- https://tailscale.com/kb/1080/cli
- https://nodejs.org/docs/latest/api/fs.html
- https://nodejs.org/api/permissions.html
- https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html
- https://vite.dev/config/server-options
- https://github.com/vitejs/vite/security/advisories/GHSA-vg6x-rcgg-rjx6
- https://github.com/advisories/GHSA-9jgg-88mc-972h
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
- https://developer.mozilla.org/en-US/docs/Glossary/Site
- https://publicsuffix.org/list/public_suffix_list.dat

**Editors and diff**

- https://github.com/microsoft/monaco-editor
- https://github.com/microsoft/monaco-editor/issues/246
- https://codemirror.net/ and https://codemirror.net/docs/ref/
- https://github.com/codemirror/merge
- https://github.com/rtfpessoa/diff2html

**Prior research and plans (local)**

- `docs/plans/claudehq-devbox-integration/spec.md`
- `docs/_research/2026-03-15_workforce-management-platform.md`
- `docs/_research/2026-03-15_remote-console-patterns.md`
- `docs/_research/2026-03-16_container-orchestration-sandboxed-autonomy.md`
- `docs/_research/2026-04-09_docker-agent-spawning-github-ux-improvements.md`
- `~/Projects/homelab/docs/research/2026-11-27_devbox-management-web-and-laptop.md`
- `~/Projects/homelab/docs/research/2026-11-27_unraid-remote-dev-environment.md`

## Appendix

### A. Proposed protocol additions (`packages/shared/src/protocol.ts`; add to the protocol first, then to handlers)

```ts
// hub → agent
hub:bg:start      + options?: { worktree?: boolean; model?: string; permissionMode?: 'default'|'acceptEdits'|'plan'|'auto'; name?: string }
hub:bg:resize     { sessionId: uuid; cols; rows }
hub:projects:list { requestId }
hub:git:diff      { requestId; cwd; base?: string; path?: string }
hub:git:op        { requestId; cwd; op: 'commit'|'push'|'branch'|'switch'|'pr-create'|'pr-status'; args: <per-op schema> }
hub:worktree:op   { requestId; repo; op: 'list'|'remove'|'prune'; path?; force?: boolean }
hub:fs:list|stat|read { requestId; path }          // P1
hub:fs:write      { requestId; path; content; expectedSha } // P2
hub:shell:open    { shellId: uuid; cwd; cols; rows } / hub:shell:close { shellId } / hub:shell:resize
hub:ports:expose|unexpose { requestId; port }

// agent → hub
agent:projects    { requestId; projects: ProjectInfo[] }
agent:git:result  { requestId; ok; files?; patch?; truncated?; stdout?; stderr? }
agent:fs:result   { requestId; ok; entries? | content? (base64 if binary) ; error? }
agent:ports       { machineId; ports: { port; pid; cmd; cwd?; exposed; url? }[] }
agentViewSessionSchema + waitingFor?: string
```

Request/response pairs reuse the `requestId` + EventEmitter pattern from `sessions.ts:273-312`. All agent replies stay under the 1 MB WebSocket frame budget (truncate and flag).

### B. Proposed REST additions (`packages/hub/src/routes/`)

```
GET  /api/machines/:id/projects
GET  /api/sessions/:id/changes            GET /api/sessions/:id/events
POST /api/machines/:id/git/:op            POST /api/machines/:id/worktrees/:op
GET  /api/machines/:id/fs?path=           GET /api/machines/:id/fs/content?path=
POST /api/machines/:id/shells             DELETE /api/shells/:id
GET  /api/machines/:id/ports              POST /api/machines/:id/ports/:port/expose|unexpose
```

New route files would be `routes/projects.ts`, `routes/git.ts`, `routes/fs.ts`, `routes/shells.ts` and `routes/ports.ts`. Each is an async plugin, validates with Zod, and returns 400/404/409/502 as the existing bg routes do.

### C. Dashboard surface

- `pages/projects/index.vue` and `pages/projects/[machine]/[...path].vue` (project home: branch, worktrees, sessions, ports, "New session").
- `pages/sessions/[id].vue` gets tabs: **Terminal** (existing), **Changes**, **Files**, **Preview** (port links). On desktop, Terminal and Changes split side by side.
- New components: `DiffView.vue` (diff2html), `FileViewer.vue` (CodeMirror 6), `MobileKeyBar.vue`, `ProjectCard.vue`, `PortList.vue`.
- New stores: `projects.ts`, `git.ts`.
- Nav: add "Projects" first. Hide Jobs/Repos/PRs/Agents when their flags are off (already done by `features.ts`).

### D. Open questions to verify on the devbox before implementation

- Which flags does `claude --bg` accept (`--model`, `--permission-mode`, `--name`, `--agent`)? Check `claude --bg --help`.
- Does `claude agents --json` on 2.1.332 emit `waitingFor`, and with which exact strings? The doc lists them; the adapter's passthrough keeps them.
- Does code-server honour `?folder=` in the URL, and does it send `X-Frame-Options`? Not documented in the pages fetched. Assume new-tab links.
- Does devbox `tailscale serve --https=<port>` forward the original `Host` (affecting Vite `allowedHosts`)? Does it work without root after `tailscale set --operator`?
- Is `claudehq.levz.com` via SWAG still required once Tailscale Serve identity is used? Dropping it would let the hub bind only to loopback plus a LAN agent port, which simplifies header trust.
