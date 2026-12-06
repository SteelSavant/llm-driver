# Services

This repo builds three services that run on different machines. They share one contract, `packages/shared`. Every package lives flat under `packages/`; inherited packages stay where claudeHQ put them, so merges from upstream stay clean.

| Service | Packages | Runs on | Build | Deployed as | Owner |
|---------|----------|---------|-------|-------------|-------|
| Hub | `hub`, `dashboard` (static files served by the hub) | Home server, behind nginx | `pnpm build:hub` | Docker image from `Dockerfile.hub`; our compose in `deploy/hub/` | OPS-002 |
| Agent | `agent` | Each sandbox | `pnpm build:agent` | systemd user unit, installed by `scripts/install-agent.sh` (`deploy/systemd/chq-agent.service`); sandbox extras in `deploy/sandbox/` | OPS-003 |
| Advisor | `advisor` | Each GPU machine | `pnpm build:advisor` | Docker image from `Dockerfile.advisor`, run with GPU access and no published ports by `deploy/advisor/docker-compose.yml` | ADV-006, OPS-001 |

A script, file or folder that an open ticket owns doesn't exist until that ticket is done: `packages/advisor`, `build:advisor`, `Dockerfile.advisor` and the `deploy/{hub,advisor,sandbox}/` folders.

`packages/shared` is not a service. It holds every type that crosses a package: Zod schemas, the WebSocket protocol, and the advisor kinds. tsup bundles it into each service's `dist` (`noExternal`), so a built service needs only its own outside dependencies at runtime.

## Boundaries

- Each service package imports only `@chq/shared`, never another service package. `shared` imports no other package.
- The advisor imports only `@chq/shared/advisor`: the advisor protocol messages and kinds. That module is the whole contract between the hub and the advisor.
- The dashboard imports `@chq/shared/browser`, the subset that is safe in a browser.
- ESLint enforces these rules (`eslint.boundaries.js`), so the commit gate fails on an import across the line.

## Keeping each machine's install to its own service

- **Hub image:** `turbo prune @chq/hub @chq/dashboard` leaves the agent and the advisor out.
- **Sandboxes:** `install-agent.sh` installs only `@chq/agent...` plus the root's build tools, so node-llama-cpp and its CUDA binaries never reach a sandbox.
- **Advisor image:** `turbo prune @chq/advisor`.
- **Development:** a plain `pnpm install` installs everything, including node-llama-cpp. Tests never load a real model.

## `deploy/`

| Folder | Whose | Used |
|--------|-------|------|
| `deploy/hub/`, `deploy/advisor/`, `deploy/sandbox/` | Ours | Yes. Created by OPS-002, ADV-006 and OPS-003. |
| `deploy/systemd/chq-agent.service` | Inherited | Yes, by `install-agent.sh` |
| `deploy/docker-compose.yml`, `deploy/unraid/`, `deploy/docker-compose.tailscale.yml`, `deploy/tailscale-funnel.sh`, `deploy/ts-config/`, `deploy/docker/`, root `docker-compose.yml` | Upstream | No. Left untouched for clean merges. We never use Tailscale. |

`Dockerfile.hub` and `Dockerfile.agent` are upstream's and stay unchanged. `Dockerfile.advisor` sits beside them at the root, because `turbo prune` needs the whole repo as its build context.
