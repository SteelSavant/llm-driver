# Claude HQ

A self-hosted workforce management platform for Claude Code. Manage, monitor, and control Claude Code sessions across multiple machines from a single web dashboard.

```
                    Claude HQ Dashboard
                   (Nuxt 3 + Vuetify 3)

  +----------+ +----------+ +----------+
  | Session 1| | Session 2| | Session 3|  + Queue
  | studio-pc| | macbook  | | nuc-srv  |  + Approvals
  | running  | | running  | | queued   |  + Notifications
  +----------+ +----------+ +----------+
                      |
               +------+------+
               |   Hub API   |
               |  (Fastify)  |
               |  + SQLite   |
               +------+------+
                      |
          +-----------+-----------+
          |           |           |
     +----+----+ +----+----+ +----+----+
     |  Agent  | |  Agent  | |  Agent  |
     |studio-pc| | macbook | | nuc-srv |
     | PTY x2  | | PTY x1  | | PTY x2  |
     +---------+ +---------+ +---------+
```

## Features

- **Live Terminal Streaming** -- Watch Claude Code work in real-time via xterm.js in your browser
- **Claude Code Agent View** -- Start, list, attach to and stop Claude Code background sessions (`claude --bg`) on any agent machine
- **Token Login** -- The Hub refuses to start without dashboard/agent/hook tokens; the dashboard signs in with a token and an HttpOnly session cookie
- **Multi-Machine Management** -- Agents on any machine connect to a central Hub over Tailscale
- **Session Queue** -- Queue tasks with priority ordering, auto-advance when slots free up
- **Approval System** -- Policy engine auto-approves safe actions, queues risky ones for human review
- **Session Replay** -- Replay completed sessions with timeline scrubber and speed controls
- **Repository Registry** -- Register repos, auto-detect dependencies, launch jobs against any codebase
- **Job Orchestration** -- Full lifecycle: clone repo, create branch, install deps, run agent, commit, create PR
- **GitHub Integration** -- Auto-create PRs, report status via Checks API, receive webhooks
- **Cost Tracking** -- Per-session token/cost tracking with daily/monthly budgets
- **Scheduled Tasks** -- Cron-based recurring prompts
- **Notifications** -- Webhooks to Discord, Slack, ntfy.sh, or any endpoint
- **Docker Deployment** -- Single `docker compose up` runs everything
- **Dark/Light Theme** -- Vuetify 3 with custom color scheme

## Prerequisites

- **Node.js** >= 24 (`engines` in `package.json`; the Docker image uses `node:24-bookworm-slim`)
- **pnpm** >= 9 (installed via corepack: `corepack enable`)
- **Claude Code** installed on agent machines (`curl -fsSL https://claude.ai/install.sh | bash`)
- **Tailscale** (optional but recommended) for mesh networking between machines
- **Docker** (optional) for containerized deployment

## Quick Start

### 1. Clone and Install

```bash
git clone https://github.com/lasswellt/claudeHQ.git
cd claudeHQ
corepack enable
pnpm install
```

### 2. Build

```bash
pnpm turbo build
```

### 3. Start the Hub

The Hub refuses to start unless `CHQ_DASHBOARD_TOKEN`, `CHQ_AGENT_TOKEN` and `CHQ_HOOK_TOKEN` are set (see [Authentication](#authentication)):

```bash
cd packages/hub
export CHQ_DASHBOARD_TOKEN=$(openssl rand -hex 32)
export CHQ_AGENT_TOKEN=$(openssl rand -hex 32)
export CHQ_HOOK_TOKEN=$(openssl rand -hex 32)
export CHQ_SESSION_SECRET=$(openssl rand -hex 32)
node dist/index.js
```

For throwaway local development only, `CHQ_INSECURE_DEV=1` skips the token check and disables dashboard login.

The Hub starts on `http://localhost:7700`. Verify:

```bash
curl http://localhost:7700/health
# {"status":"ok","version":"0.1.0","uptime":1.23,"machines":0,"connectedAgents":0}
```

### 4. Start the Dashboard (Development)

```bash
cd packages/dashboard
pnpm dev
```

Opens at `http://localhost:3000`. The dashboard proxies API calls to the Hub automatically. You are redirected to `/login`; enter the `CHQ_DASHBOARD_TOKEN` value.

### 5. Configure an Agent

Create `~/.chq/config.json` on each machine that will run Claude Code:

```json
{
  "machineId": "my-machine",
  "displayName": "My Development Machine",
  "hubUrl": "ws://localhost:7700"
}
```

If using Tailscale, replace `localhost` with the Hub machine's Tailscale IP:

```json
{
  "hubUrl": "ws://100.x.x.x:7700"
}
```

### 6. Start the Agent

The agent needs the same `CHQ_AGENT_TOKEN` as the Hub (sent as the `x-agent-token` header on `/ws/agent`) and `CHQ_HOOK_TOKEN` for Claude Code hook callbacks:

```bash
cd packages/agent
export CHQ_AGENT_TOKEN=...   # same value as the Hub
export CHQ_HOOK_TOKEN=...    # same value as the Hub
node dist/cli.js agent start
```

The agent connects to the Hub, registers, and starts sending heartbeats. You should see the machine appear in the dashboard. On start it also adds claudeHQ HTTP hooks to `~/.claude/settings.json`; the hook token is referenced as `$CHQ_HOOK_TOKEN`, never written to the file, so every Claude process on the machine needs `CHQ_HOOK_TOKEN` and `CHQ_MACHINE_ID` in its environment. For a long-running install use [`scripts/install-agent.sh`](#option-d-unraid-hub--devbox-agent), which handles that.

## Docker Deployment

### Option A: Docker on a Linux Server or VM

**Prerequisites:** Docker Engine and Docker Compose installed.

```bash
# Step 1: Clone the repository
git clone https://github.com/lasswellt/claudeHQ.git
cd claudeHQ

# Step 2: Create your environment file
cp .env.example .env
# Edit .env if you want to change the port or log level

# Step 3: Create data directories (Docker will mount these)
mkdir -p data/db data/recordings

# Step 4: Build the Docker image
# This uses a multi-stage build: installs deps, builds TypeScript,
# copies only production artifacts into the final image (~250MB)
docker compose build

# Step 5: Start the Hub
docker compose up -d

# Step 6: Verify it's running
curl http://localhost:7700/health
# {"status":"ok","version":"0.1.0","uptime":1.23,"machines":0,"connectedAgents":0}

# Step 7: Open the dashboard
# Navigate to http://localhost:7700 in your browser
# (In production, the Hub serves the dashboard's static files directly)
```

**Useful commands:**

```bash
docker compose logs -f          # Watch logs
docker compose down             # Stop
docker compose up -d            # Start again (data persists in ./data/)
docker compose build --pull     # Rebuild with latest base image
```

### Option B: Docker on WSL2 (Windows)

If you're running on a Windows machine with WSL2:

```bash
# Step 1: Open your WSL2 terminal (Ubuntu recommended)
# Make sure Docker is available inside WSL2:
docker --version     # Should show Docker version
docker compose version  # Should show Compose version

# If Docker isn't installed in WSL2, install it:
# Option A: Docker Desktop (enable WSL2 backend in Docker Desktop settings)
# Option B: Docker Engine directly in WSL2:
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2
sudo usermod -aG docker $USER
# Log out and back in for group to take effect

# Step 2: Clone the repo INSIDE WSL2's filesystem (NOT /mnt/c/)
# This is critical for performance — /mnt/c/ is 10-50x slower
cd ~
git clone https://github.com/lasswellt/claudeHQ.git
cd claudeHQ

# Step 3: Create environment and data directories
cp .env.example .env
mkdir -p data/db data/recordings

# Step 4: Build and start
docker compose build
docker compose up -d

# Step 5: Verify
curl http://localhost:7700/health

# Step 6: Access from Windows browser
# The dashboard is available at http://localhost:7700
# WSL2 automatically forwards ports to Windows (localhost forwarding)
```

**WSL2-specific notes:**

- Always clone repos to the Linux filesystem (`~/projects/`), NOT `/mnt/c/Users/...`. The Windows mount is dramatically slower for I/O-intensive operations like npm install and SQLite.
- If `localhost` forwarding doesn't work, find your WSL2 IP: `hostname -I` and use that IP in the browser.
- To auto-start the Hub on Windows boot, create a Windows Task Scheduler task that runs `wsl -d Ubuntu -- docker compose -f ~/claudeHQ/docker-compose.yml up -d`.
- Docker Desktop's WSL2 backend is easiest. If using Docker Engine directly in WSL2, make sure systemd is enabled (`[boot] systemd=true` in `/etc/wsl.conf`).

### Option C: Docker with Tailscale (Multi-Machine)

If you want agents on other machines to connect to the Hub:

```bash
# On the Hub machine:
cd claudeHQ

# Edit .env to add your Tailscale auth key
# Get one at: https://login.tailscale.com/admin/settings/keys
echo "TS_AUTHKEY=tskey-auth-xxxxx" >> .env

# Use the Tailscale-enabled compose file
docker compose -f docker-compose.yml up -d

# The Hub will be accessible at its Tailscale IP (100.x.x.x:7700)
# and at claude-hq.<your-tailnet>.ts.net if using Tailscale Serve
```

Compose with Tailscale sidecar:

```yaml
services:
  tailscale:
    image: tailscale/tailscale:latest
    hostname: claude-hq
    environment:
      - TS_AUTHKEY=${TS_AUTHKEY}
      - TS_STATE_DIR=/var/lib/tailscale
    volumes:
      - ts-state:/var/lib/tailscale
    devices: ["/dev/net/tun:/dev/net/tun"]
    cap_add: [net_admin, sys_module]
    restart: unless-stopped

  hub:
    build: { context: ., dockerfile: Dockerfile.hub }
    network_mode: service:tailscale    # Shares Tailscale's network
    environment:
      - CHQ_HUB_PORT=7700
    volumes:
      - ./data/db:/app/data/db
      - ./data/recordings:/app/data/recordings
    depends_on: [tailscale]
    restart: unless-stopped

volumes:
  ts-state:
```

### Option D: Unraid Hub + devbox Agent

The reference deployment: the Hub runs on an Unraid server and one agent runs on a Linux dev VM ("devbox").

**Hub (`deploy/unraid/`)** -- a Compose Manager stack with two containers:

- `claudehq-tailscale` joins the tailnet and serves HTTPS on `:443` with Tailscale Serve (`ts-serve.json`; Funnel is disabled). It also publishes `:7700` on the LAN for the reverse proxy and the agent.
- `claudehq-hub` is built from a checkout on the host (`Dockerfile.hub`), shares the Tailscale container's network, and keeps its data in `/mnt/user/appdata/claudehq/data`. Containers, GitHub, jobs and the scheduler are turned off, and the Docker socket is not mounted.
- `swag/claudehq.subdomain.conf` is an optional SWAG (nginx) proxy config for a LAN/HTTPS hostname, with WebSocket upgrade headers.

```bash
# On the Unraid host
git clone https://github.com/lasswellt/claudeHQ.git /mnt/user/appdata/claudehq/src
cd /mnt/user/appdata/claudehq/src/deploy/unraid
cp .env.example .env     # fill in every secret with `openssl rand -hex 32`, plus TS_AUTHKEY
docker compose up -d --build
```

Compose refuses to start if `CHQ_DASHBOARD_TOKEN`, `CHQ_AGENT_TOKEN`, `CHQ_HOOK_TOKEN` or `CHQ_SESSION_SECRET` is unset.

**Agent (`scripts/install-agent.sh`)** -- installs the agent as a systemd *user* service on the devbox. Run it as your normal user, not root (Claude Code refuses bypass-permissions as root, and the agent must use your `~/.claude`). It needs Node >= 24 and `claude` on `PATH`.

```bash
# On the devbox, from a claudeHQ checkout
export CHQ_AGENT_TOKEN=... CHQ_HOOK_TOKEN=...   # or enter them at the prompt; never pass tokens as args
scripts/install-agent.sh --hub-url ws://<hub-lan-ip>:7700 --machine-id devbox --project-root ~/Projects
claude daemon stop                               # so background sessions pick up the hook env
journalctl --user -u chq-agent -f
```

The script copies the source to `~/.local/share/claudehq` and builds `@chq/agent`. It writes `~/.chq/config.json` (no secrets) and `~/.config/chq/agent.env` (0600), then installs `deploy/systemd/chq-agent.service`, enables linger, and restarts the service. It also exports `CHQ_HOOK_TOKEN`/`CHQ_MACHINE_ID` to every Claude process: systemd `environment.d`, `~/.bashrc`, and `~/.ssh/environment` for non-interactive `ssh devbox claude --bg ...`, which needs `PermitUserEnvironment` in sshd. Running it again upgrades in place. `--uninstall` removes the unit and env files but leaves the hooks in `~/.claude/settings.json`, and prints the command that removes them. The unit uses `KillMode=process` and no `PrivateTmp`, so a `claude daemon` and its background sessions survive agent restarts and stay reachable from SSH shells.

**Smoke test (`scripts/smoke-devbox.sh`)** -- an end-to-end check against the live deployment, run by hand and not in CI. It needs `curl` and `jq`; `websocat` is optional, for the live-output check.

```bash
CHQ_URL=https://claudehq.<tailnet>.ts.net CHQ_DASHBOARD_TOKEN=... CHQ_HOOK_TOKEN=... \
CHQ_SMOKE_CWD=/home/<user>/Projects/chq-smoke scripts/smoke-devbox.sh
```

It checks, in order: unauthenticated `401` → login → machine online → features → start a background session → listed as `agent_view` → attach → approval round-trip → stop → `completed` → logout → `401`. It stops at the first failure and stops the smoke session on exit.

### Connecting an Agent to a Dockerized Hub

The Agent runs on machines where you want Claude Code to execute. It does NOT run inside the Hub's Docker container — it runs separately (bare metal, its own Docker container, or in WSL2).

```bash
# On the agent machine (must have Claude Code installed):
# 1. Install Claude Code
curl -fsSL https://claude.ai/install.sh | bash

# 2. Install Node.js >= 24
# (use mise, nvm, fnm, or system package manager)

# 3. Clone Claude HQ and build the agent
git clone https://github.com/lasswellt/claudeHQ.git
cd claudeHQ
corepack enable
pnpm install
pnpm turbo build --filter=@chq/shared --filter=@chq/agent

# 4. Configure the agent
mkdir -p ~/.chq
cat > ~/.chq/config.json << 'EOF'
{
  "machineId": "my-agent-machine",
  "displayName": "My Agent Machine",
  "hubUrl": "ws://HUB_IP_OR_TAILSCALE_IP:7700",
  "maxConcurrentSessions": 2
}
EOF

# 5. Start the agent (tokens must match the Hub's)
export CHQ_AGENT_TOKEN=... CHQ_HOOK_TOKEN=...
cd packages/agent
node dist/cli.js agent start
# Agent will connect to the Hub and appear in the dashboard
```

On a Linux machine with systemd, prefer `scripts/install-agent.sh` (see [Option D](#option-d-unraid-hub--devbox-agent)).

### What's in the Docker Image

The `Dockerfile.hub` uses a multi-stage build:

```
Stage 1: turbo prune    — Extract only hub + shared packages from the monorepo
Stage 2: pnpm install   — Install dependencies (with native module compilation)
Stage 3: turbo build     — Compile TypeScript
Stage 4: prod deps      — Install production-only dependencies
Stage 5: runtime        — node:24-bookworm-slim with built artifacts + dashboard static files
```

Final image: ~250MB. Base is Debian (not Alpine) because `better-sqlite3` needs glibc.

## Configuration

### Hub (`CHQ_HUB_*` environment variables)

| Variable | Default | Description |
|----------|---------|-------------|
| `CHQ_HUB_PORT` | `7700` | HTTP/WebSocket port |
| `CHQ_HUB_HOST` | `0.0.0.0` | Bind address |
| `CHQ_HUB_DATABASEPATH` | `./data/db/chq.db` | SQLite database path |
| `CHQ_HUB_RECORDINGSPATH` | `./data/recordings` | JSONL recording storage |
| `CHQ_HUB_LOGLEVEL` | `info` | Log level (fatal/error/warn/info/debug/trace) |
| `CHQ_HUB_DASHBOARDSTATICPATH` | - | Path to dashboard static files (production) |

### Authentication

The Hub refuses to start unless all three tokens are set. The only exception is `CHQ_INSECURE_DEV=1`, which disables auth and must never be used outside local development.

| Variable | Used by | Description |
|----------|---------|-------------|
| `CHQ_DASHBOARD_TOKEN` | Dashboard / API | Entered on `/login`. `POST /api/auth/login { token }` sets an HttpOnly `chq_session` cookie (7 days, `Secure` behind an HTTPS proxy). Every `/api/*` route and `/ws/dashboard` need that cookie. |
| `CHQ_AGENT_TOKEN` | Agents | Sent as the `x-agent-token` header on `/ws/agent`; a wrong token closes the socket with `4401`. |
| `CHQ_HOOK_TOKEN` | Claude Code hooks | Checked on the Claude Code `/hooks/*` callbacks (approvals, session events). GitHub webhooks use their own HMAC signature. |
| `CHQ_SESSION_SECRET` | Hub | HMAC key for session cookies. If unset, a random key is used and logins reset on restart. |

Generate each one with `openssl rand -hex 32`. Tokens are compared in constant time, and a failed login is delayed.

### Agent (`~/.chq/config.json`)

```json
{
  "machineId": "studio-pc",
  "displayName": "Studio PC",
  "hubUrl": "ws://100.x.x.x:7700",
  "claudeBinary": "claude",
  "defaultFlags": [],
  "defaultCwd": "/home/user/projects",
  "maxConcurrentSessions": 2,
  "recordingChunkIntervalMs": 100,
  "recordingUploadIntervalMs": 5000
}
```

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `machineId` | Yes | - | Unique machine identifier |
| `hubUrl` | Yes | - | WebSocket URL of the Hub |
| `displayName` | No | machineId | Human-readable name |
| `claudeBinary` | No | `claude` | Path to Claude Code binary |
| `defaultFlags` | No | `[]` | Default CLI flags for sessions |
| `maxConcurrentSessions` | No | `2` | Max parallel PTY sessions |
| `defaultCwd` | No | - | Project root. Background sessions may only start in a `cwd` under it. |

Tokens are not part of `config.json`; they come from the environment (`CHQ_AGENT_TOKEN`, `CHQ_HOOK_TOKEN`).

## Background Sessions (Claude Code Agent View)

Besides PTY sessions that the Hub spawns, the agent mirrors Claude Code's own background sessions: the agent view (`claude --bg`, `claude agents`, `claude attach`, `claude stop`). Only `packages/agent/src/agent-view.ts` talks to that CLI.

- **Discovery** -- every 5 s the agent runs `claude agents --json --all` and sends the list to the Hub (`agent:bgsessions`). The Hub stores each entry as a session with `source = agent_view`. Interactive sessions started outside claudeHQ are listed as view-only.
- **Start** -- `POST /api/machines/:id/bg-sessions { prompt, cwd }` runs `claude --bg <prompt>` in `cwd` on that machine.
- **Attach / input** -- opening the session page calls `POST /api/sessions/:id/attach`. The agent then runs `claude attach <short-id>` in a PTY and streams it to the dashboard terminal, and input goes back through the same PTY. Claude Code 2.1.332 only accepts the 8-character short id, not the full UUID.
- **Stop** -- `POST /api/sessions/:id/stop` runs `claude stop <short-id>`.

How the agent-view `state` maps to claudeHQ:

| Agent-view `state` | Hub `status` | Shown as | Attachable |
|--------------------|--------------|----------|------------|
| (none; interactive) | `running` | `status` from Claude, e.g. `idle`/`busy` | No (view-only) |
| any other state | `running` | the state | Yes |
| `blocked` | `running` | `blocked` (needs input) | Yes |
| `done`, process alive (`pid`) | `running` | `idle` | Yes |
| `done`, no process | `running` | `dormant` | Yes (attach resumes it) |
| `failed`, `stopped`, or gone from the list | `completed` | -- | No |

A `done` session has only finished its turn. It stays resumable, so it stays listed until you stop it.

## Dashboard Pages

| Page | URL | Description |
|------|-----|-------------|
| Overview | `/` | Machine cards, recent sessions, New Session button |
| Jobs | `/jobs` | Job lifecycle tracking (pending, running, completed) |
| Repos | `/repos` | Repository registry, import from GitHub URL |
| Pull Requests | `/prs` | PRs created by agents, review/CI status |
| Sessions | `/sessions` | Search, filter, session history |
| Session Detail | `/sessions/:id` | Live terminal, metadata, input bar, kill/resume |
| Session Replay | `/sessions/:id/replay` | Playback with timeline, speed controls |
| Session Grid | `/sessions/grid` | 2x2 or 1x4 multi-terminal view |
| Machines | `/machines` | Machine cards with health sparklines |
| Machine Detail | `/machines/:id` | Sessions, health charts, queue |
| Queue | `/queues` | Per-machine task queues, add/remove/reorder |
| Approvals | `/approvals` | Pending approval requests, bulk actions |
| Scheduled Tasks | `/scheduled-tasks` | Cron-based recurring tasks |
| Costs | `/costs` | Today/week/month spend, cost by repo/machine |
| Settings | `/settings/approval-policies` | Approval policy rules |
| GitHub | `/settings/github` | GitHub App setup wizard |

## GitHub Integration

Claude HQ can auto-create pull requests when jobs complete.

### Option 1: GitHub App (Recommended)

1. Navigate to **Settings > GitHub** in the dashboard
2. Click **Create GitHub App** -- this uses the GitHub manifest flow
3. GitHub creates the app and returns credentials automatically
4. Install the app on your repositories
5. Claude HQ handles token rotation automatically

### Option 2: Personal Access Token

1. Create a fine-grained PAT at `github.com/settings/personal-access-tokens/new`
2. Grant permissions: Contents (write), Pull Requests (write), Issues (write)
3. Enter the token in **Settings > GitHub**
4. Note: No webhooks, no Checks API with PAT

## Approval System

Claude HQ includes a policy engine that auto-resolves safe actions and queues risky ones:

| Priority | Rule | Action |
|----------|------|--------|
| 10 | Read, Glob, Grep, LS, View | Auto-approve |
| 20 | Bash: rm -rf, sudo, curl\|bash | Auto-deny |
| 30 | Bash: ls, git status, npm test | Auto-approve |
| 40 | Write, Edit (code files) | Auto-approve |
| 50 | All other Bash commands | Require approval |
| 1000 | Default (everything else) | Require approval |

Configure rules in **Settings > Approval Policies** or via `POST /api/approval-policies`.

## API Reference

### Auth

```
POST   /api/auth/login            { token } -> sets chq_session cookie
GET    /api/auth/me               200 when signed in, else 401
POST   /api/auth/logout           Clears the cookie
```

### Sessions

```
GET    /api/sessions              List sessions (?machine=X&status=running)
GET    /api/sessions/:id          Session detail
POST   /api/sessions              Start session { machineId, prompt, cwd }
DELETE /api/sessions/:id          Kill session
POST   /api/sessions/:id/input    Send PTY input { input: "yes\n" }
POST   /api/sessions/:id/resume   Resume with follow-up { prompt }
GET    /api/sessions/:id/recording Stream JSONL recording
POST   /api/machines/:id/bg-sessions  Start agent-view session { prompt, cwd } (201, or 202 pending)
POST   /api/sessions/:id/attach   Attach to agent-view session { cols?, rows? } (202)
POST   /api/sessions/:id/detach   Detach (202)
POST   /api/sessions/:id/stop     Stop agent-view session (202)
```

### Machines

```
GET    /api/machines              List machines
GET    /api/machines/:id          Machine detail + sessions
GET    /api/machines/:id/health   Health history (?hours=24)
```

### Jobs

```
GET    /api/jobs                  List jobs (?repoId=X&status=running)
POST   /api/jobs                  Create job { repoId, title, prompt }
POST   /api/jobs/:id/cancel       Cancel job
POST   /api/jobs/:id/create-pr    Create PR from job
POST   /api/jobs/batch            Batch create { repoIds[], prompt }
```

### Repos

```
GET    /api/repos                 List repositories
POST   /api/repos                 Register repo
POST   /api/repos/import          Import from GitHub URL { url }
PUT    /api/repos/:id             Update repo config
```

### Queue, Templates, Approvals, Notifications, Costs, Scheduled Tasks

See full API at `GET /health` and explore via the dashboard.

## Architecture

```
packages/
  shared/        Zod schemas, TypeScript types, WebSocket protocol
  agent/         Node.js daemon: PTY pool, WS client, recorder, git ops,
                 Docker/SSH spawn, queue, scrubber, devcontainer detection
  hub/           Fastify server: SQLite (9 migrations), REST API (10 route files),
                 WS relay, approval engine, notifications, GitHub client, cron, costs
  dashboard/     Nuxt 3 SPA: Vuetify 3, xterm.js, 17 pages, Pinia stores
```

### Package Boundaries

```
agent     --> shared   (allowed)
hub       --> shared   (allowed)
dashboard --> shared   (allowed, browser entrypoint only)
*         --> *        (forbidden between agent/hub/dashboard)
```

## Development

```bash
# Install dependencies
pnpm install

# Build all packages
pnpm turbo build

# Run all tests (vitest across every package; Node 24 required for better-sqlite3)
npx vitest run

# Type-check
pnpm type-check

# Start Hub in dev mode
cd packages/hub && node dist/index.js

# Start Dashboard in dev mode (with API proxy)
cd packages/dashboard && pnpm dev

# Lint
pnpm lint

# Format
pnpm format
```

### Makefile Shortcuts

```bash
make build     # docker compose build
make up        # docker compose up -d
make down      # docker compose down
make logs      # docker compose logs -f hub
make status    # show health + container status
make backup    # sqlite3 .backup
make test      # vitest run
```

## Security Notes

- **Mandatory token auth** -- the Hub will not start without dashboard, agent and hook tokens; the dashboard uses an HttpOnly signed session cookie
- **Default-deny approval system** -- unresolved tool calls are denied, not allowed
- **No `--dangerously-skip-permissions` by default** -- must be explicitly configured per agent
- **Shell injection protected** -- all git operations use `execFileSync` with argument arrays
- **SQL injection protected** -- parameterized prepared statements everywhere, column whitelisting
- **GitHub webhook verification** -- HMAC-SHA256 signature validation
- **Zod validation** -- all WebSocket messages and API payloads validated at the boundary
- **Secrets never in Hub DB** -- agent secrets resolved locally via env/file references
- **Tailscale network boundary** -- no public exposure required

## License

MIT
