# Plan: claudeHQ × devbox integration (v1)

## Architecture

```
 browser / phone ──https──► tailscale sidecar (claudehq.<tailnet>.ts.net) ─┐
 LAN browser ─────https──► SWAG claudehq.levz.com (allowlist.conf) ────────┤
                                                                            ▼
                                            Unraid Compose stack: hub :7700 (Fastify + SQLite,
                                            Nuxt static, litestream)  — no docker.sock, extras off
                                                       ▲ ws /ws/agent (x-agent-token)
                                                       │ http /hooks/* (x-hook-token, x-chq-machine)
                      devbox VM ── chq-agent (systemd --user) ──► claude agents --json   (list, 5s)
                                                                 claude --bg / stop     (start, stop)
                                                                 PTY: claude attach <id> (live terminal + input)
                                   Claude Code sessions ──http hooks──► hub (SessionStart, Stop, PermissionRequest…)
```

**Chosen approach:** re-base session control on Claude Code's documented surfaces.

- **Agent view** owns session lifecycle: `claude agents --json` to list, `claude --bg` to start, `claude attach` for the terminal, `claude stop` to stop.
- **http hooks** carry events and approvals.
- **claudeHQ** keeps its value-add: a multi-machine dashboard, an approval policy engine, replay and an audit log.
- **Its existing node-pty session path** stays for the (disabled) container jobs.

**Auth:** one shared dashboard token exchanged for a signed HttpOnly cookie. That keeps the ~12 raw `fetch()` call sites and the WebSocket unchanged (same-origin cookies). Agent and hook tokens become mandatory and timing-safe.

**Rejected:**

- **Keep claudeHQ's self-owned PTY model.** It can't see sessions started anywhere else (tmux, agent view, Remote Control), and it duplicates a supervisor Anthropic now maintains.
- **Parse transcript JSONL or `stream-json`.** Both are documented as internal or unstable (thinking blocks dropped in v2.1.8, anthropics/claude-code#20127).
- **Tailscale identity headers as auth.** When `tailscale serve` runs in a sidecar or on the Unraid host, the headers are spoofable by anything that reaches :7700 on the LAN. The user also chose the token for both paths.
- **Adopt CloudCLI or another web UI.** CVE-2026-31975 / GHSA-gv8f-wpm2-m5wr was an unauthenticated WebSocket-shell RCE.
- **Delete the unused subsystems.** The user chose to keep them and switch them off.

## File map

| Path                                                                                                                                                                                                                            | Change                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `packages/hub/src/notifications.ts`                                                                                                                                                                                             | fix TS2554 call-arity bug (T-001)                                                                    |
| `packages/agent/src/__tests__/workspace-provisioner.test.ts`                                                                                                                                                                    | fix Buffer typing (T-001)                                                                            |
| `package.json`, `Dockerfile.hub`, `Dockerfile.agent`                                                                                                                                                                            | Node 24 engines and base images (T-002)                                                              |
| `packages/hub/src/auth.ts` (new)                                                                                                                                                                                                | login/me/logout, signed cookie, onRequest guard, `verifyToken` (T-003)                               |
| `packages/hub/src/server.ts`                                                                                                                                                                                                    | register auth, header-only agent token (T-003); feature-gated registration + `/api/features` (T-006) |
| `packages/hub/src/routes/hooks.ts`, `routes/approvals.ts`                                                                                                                                                                       | mandatory hook token (T-004); long-poll approvals (T-014)                                            |
| `packages/hub/src/approvals/waiter.ts` (new)                                                                                                                                                                                    | in-memory decision waiter keyed by approval id (T-014)                                               |
| `packages/shared/src/config.ts`                                                                                                                                                                                                 | `features` block in hub config (T-006)                                                               |
| `packages/shared/src/protocol.ts`                                                                                                                                                                                               | `agent:bgsessions`, `hub:bg:start/attach/detach/stop` (T-009)                                        |
| `packages/agent/src/agent-view.ts` (new)                                                                                                                                                                                        | CLI adapter + zod schema (T-008)                                                                     |
| `packages/agent/src/attach-pool.ts` (new), `daemon.ts`                                                                                                                                                                          | attach PTYs, sync loop, message handling (T-010)                                                     |
| `packages/agent/src/hooks-config.ts`                                                                                                                                                                                            | PermissionRequest, headers, non-clobbering merge, uninstall (T-015)                                  |
| `packages/hub/src/migrations/019_agent_view_sessions.sql` (new), `dal.ts`, `ws/agent-handler.ts`                                                                                                                                | ingest agent-view sessions (T-011)                                                                   |
| `packages/hub/src/routes/sessions.ts`                                                                                                                                                                                           | bg-session REST (T-012)                                                                              |
| `packages/dashboard/app/pages/login.vue` (new), `middleware/auth.global.ts` (new), `composables/useWebSocket.ts`                                                                                                                | login flow (T-005)                                                                                   |
| `packages/dashboard/app/stores/features.ts` (new), `layouts/default.vue`                                                                                                                                                        | hide disabled features (T-007)                                                                       |
| `packages/dashboard/app/stores/sessions.ts`, `pages/sessions/index.vue`, `pages/sessions/[id].vue`                                                                                                                              | agent-view sessions UI (T-013)                                                                       |
| `deploy/unraid/{docker-compose.yml,ts-serve.json,.env.example}` (new)                                                                                                                                                           | Unraid stack (T-016)                                                                                 |
| `deploy/unraid/swag/claudehq.subdomain.conf` (new)                                                                                                                                                                              | LAN hostname (T-017)                                                                                 |
| `deploy/systemd/chq-agent.service` (new), `scripts/install-agent.sh` (new)                                                                                                                                                      | devbox agent install (T-018)                                                                         |
| `scripts/smoke-devbox.sh` (new)                                                                                                                                                                                                 | end-to-end smoke (T-019)                                                                             |
| tests: `hub/src/__tests__/{auth,hook-auth,features,sessions-agent-view,approval-longpoll}.test.ts`, `dal.test.ts`; `agent/src/__tests__/{agent-view,attach-pool,hooks-config}.test.ts`; `shared/src/__tests__/protocol.test.ts` | per task                                                                                             |

## Coverage

| Outcome             | Config/Schema | Protocol | Agent          | Hub data         | Hub API/guard  | Dashboard                         | Deploy                  | Test                       |
| ------------------- | ------------- | -------- | -------------- | ---------------- | -------------- | --------------------------------- | ----------------------- | -------------------------- |
| Auth                | n/a           | n/a      | n/a            | n/a              | ✓ T-003, T-004 | ✓ T-005                           | ✓ T-016 (.env)          | ✓ T-003/T-004 tests, T-019 |
| See sessions        | n/a           | ✓ T-009  | ✓ T-008, T-010 | ✓ T-011          | ✓ T-011 (WS)   | ✓ T-013                           | ✓ T-018                 | ✓ T-008/T-011 tests, T-019 |
| Drive sessions      | n/a           | ✓ T-009  | ✓ T-010        | ✓ T-011          | ✓ T-012        | ✓ T-013                           | ✓ T-018                 | ✓ T-010/T-012 tests, T-019 |
| Approvals           | n/a           | n/a      | ✓ T-015        | ✓ T-014 (upsert) | ✓ T-014        | existing approvals pages + drawer | ✓ T-018 (hooks install) | ✓ T-014/T-015 tests, T-019 |
| Deploy / extras off | ✓ T-006       | n/a      | n/a            | n/a              | ✓ T-006        | ✓ T-007                           | ✓ T-016, T-017, T-018   | ✓ T-006 test, T-019        |
| Baseline            | ✓ T-002       | n/a      | ✓ T-001        | ✓ T-001          | n/a            | n/a                               | ✓ T-002                 | ✓ T-001                    |

No empty cells. The approvals dashboard surface already exists (`dashboard/app/pages/approvals`, `components/approval/*`, `stores/approvals.ts`). T-019 proves it end to end.

## Risks

- **Agent view is a research preview.** Its flags or JSON may change. Mitigations: one adapter module (T-008), a zod `.passthrough()` schema, a captured fixture, and re-checking the shape after CLI updates.
- **`claude attach` on interactive (non-`--bg`) sessions may not work.** Then they're list-only, and the UI says so (T-010, T-013).
- **The "no decision" response for PermissionRequest is unconfirmed.** If returning nothing doesn't fall back to the terminal prompt, T-014 must use the documented fallback shape. Docs check is in the task notes.
- **http-hook header and env-interpolation field names are unconfirmed.** T-015 checks them against the hooks docs. Fallback: the token goes in the hook URL path, never the query string.
- **The hook timeout (300s) must exceed the hub wait (240s).** Otherwise Claude errors the hook. Both are pinned in the tasks.
- **Dependency drift.** claudeHQ hasn't been touched since 2026-04-10: Nuxt, node-pty, better-sqlite3 and Node 24. T-002's `pnpm build` gate catches it early.
- **Security regressions while partially deployed.** Don't deploy the stack (T-016) before T-003/T-004 pass. T-016 depends on T-006, which depends on T-003.
- **Single shared dashboard token.** Anyone with it controls every agent machine. Store it in Vaultwarden, rotate on suspicion, and keep it LAN/tailnet-only.
- **No live devbox yet.** T-018/T-019 verify statically. The end-to-end run is a manual step in spec §Verification.

## Solutions consulted

- `docs/plans/BACKLOG.md`: absent in this repo.
- `docs/solutions/`: absent in this repo.
- claudeHQ's own `docs/claude-hq-validation-report.md` (recommends hook-based approvals for interactive sessions): adopted in T-014/T-015.
- `docs/roadmap/SUMMARY.md` (claims type-check passes): stale as of 2026-11-27; T-001 fixes it.

## Research

- `/home/lasswellt/Projects/homelab/docs/research/2026-11-27_devbox-management-web-and-laptop.md` (primary, `--from-research`)
- `/home/lasswellt/Projects/homelab/docs/research/2026-11-27_unraid-remote-dev-environment.md` (devbox shape)
- Local evidence captured while planning:
  - `pnpm turbo type-check --continue` errors
  - `claude agents --json` shape (claude 2.1.332)
  - the Unraid SWAG `radarr.subdomain.conf` pattern
  - Unraid Compose Manager and Tailscale plugins present
