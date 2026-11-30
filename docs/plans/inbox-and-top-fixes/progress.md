## 2026-11-28T16:41:07Z plan created
Ruling: class=architectural tasks=21; seven review fixes plus attention inbox, ntfy, background-session reply and phone terminal, derived from the 2026-11-28 review and research docs
## 2026-11-28T17:33:49Z build T-001 start (attempt 1)
## 2026-11-28T17:34:26Z verify T-001 ok=true
## 2026-11-28T17:34:26Z build T-002 start (attempt 1)
## 2026-11-28T17:35:05Z verify T-002 ok=true
## 2026-11-28T17:35:05Z build T-003 start (attempt 1)
## 2026-11-28T17:35:40Z verify T-003 ok=true
Ruling: defer; handleBgStart still accepts any cwd when defaultCwd is unset (daemon.ts ~577); production sets the project root, fold into T-009 which edits daemon.ts (T-003)
## 2026-11-28T17:35:41Z build T-004 start (attempt 1)
## 2026-11-28T17:36:20Z verify T-004 ok=true
Ruling: accept; ALLOWED_SESSION_FLAGS chosen by the dev (skip-permissions, verbose, model, permission-mode, max-turns, allowedTools, disallowedTools); no in-repo client sends any other flag; list needs user review (T-004)
## 2026-11-28T17:36:20Z build T-005 start (attempt 1)
## 2026-11-28T17:38:56Z verify T-005 ok=true
Ruling: accept; two fix rounds beyond verify: safe-bash list reduced to read-only commands, and untouched default rows (default-safe-bash-approve, default-sensitive-path-require) are upgraded at startup because the fixed matcher would otherwise make the legacy stored pattern start auto-approving node/npx in production; overrides the spec out-of-scope line for those two default ids only (T-005)
## 2026-11-28T17:38:56Z build T-006 start (attempt 1)
## 2026-11-28T17:40:14Z verify T-006 ok=true
Ruling: accept; unauthenticated /api requests are rejected 401 by the auth guard before the limiter counts them; cheap to reject and login itself is limited to 10/min, so no reorder of auth.ts hooks (T-006)
## 2026-11-28T17:40:14Z build T-007 start (attempt 1)
## 2026-11-28T17:41:49Z verify T-007 ok=true
Ruling: accept; CSP script-src keeps 'unsafe-inline' because the generated Nuxt index.html has an inline bootstrap script; nonce/hash is build-time work outside this plan (T-007)
## 2026-11-28T17:41:57Z build T-008 start (attempt 1)
## 2026-11-28T17:43:02Z verify T-008 ok=true
Ruling: split; T-008 typed agentViewSessionSchema.state as the attention enum, but it carries claude's own agent-view state strings; T-009 scope expanded to packages/shared/src/protocol.ts (+test) to make it a free string, and to close the T-003 handleBgStart gap (T-008)
## 2026-11-28T17:43:02Z build T-009 start (attempt 1)
## 2026-11-28T17:43:48Z verify T-009 ok=true
## 2026-11-28T17:43:48Z build T-010 start (attempt 1)
## 2026-11-28T17:44:47Z verify T-010 ok=true
## 2026-11-28T17:44:47Z build T-011 start (attempt 1)
## 2026-11-28T17:46:51Z verify T-011 ok=true
## 2026-11-28T17:46:51Z build T-012 start (attempt 1)
Ruling: split; user asked mid-build to add the asyncRewake trial as a final task; added T-022 (spike, doc-only outcome) (T-022)
## 2026-11-28T17:49:23Z verify T-012 ok=true
Ruling: accept; one fix round: hook and agent-view reports of one wait merge into a single attention item so only one notification fires (T-012)
## 2026-11-28T17:49:23Z build T-013 start (attempt 1)
## 2026-11-28T17:50:36Z verify T-013 ok=true
## 2026-11-28T17:50:36Z build T-014 start (attempt 1)
## 2026-11-28T17:50:36Z build T-015 start (attempt 1)
## 2026-11-28T17:52:34Z verify T-014 ok=true
Ruling: accept; one fix round: attention event types on by default, including saved configs with no attention.* entry; opt-out is an 'attention.off' entry the settings UI does not expose yet (T-014)
## 2026-11-28T17:52:34Z build T-016 start (attempt 1)
Ruling: spec-defect; devbox check on Claude Code 2.1.332: `claude --resume <id> --bg "text"` starts a COPY of the session (short id and full UUID both forked; note says the session is 'already running in the background'). Spec assumption was wrong. Reply path changed: primary = attach via AttachPool and write text+CR to the PTY (same session continues), fork via --resume --bg only as fallback, hub adopts forkedSessionId (T-015)
## 2026-11-28T17:54:04Z verify T-016 ok=true
## 2026-11-28T17:54:04Z build T-017 start (attempt 1)
## 2026-11-28T17:55:06Z verify T-017 ok=true
Ruling: defer; REST 401 -> /login redirect skipped: stores call fetch directly and there is no shared helper; expired cookie still shows 'HTTP 401' on REST pages (WS expiry does redirect) (T-017)
## 2026-11-28T17:55:06Z build T-018 start (attempt 1)
## 2026-11-28T17:55:21Z verify T-015 ok=true
Ruling: accept; reply now goes through the attach PTY (packages/agent/src/bg-reply.ts), fork only on attach failure; live devbox check confirmed typing into `claude attach <id>` continues the same session id. Bracketed paste and quiet-detection covered by unit tests only (T-015)
## 2026-11-28T17:55:21Z build T-019 start (attempt 1)
## 2026-11-28T17:56:24Z verify T-019 ok=true
## 2026-11-28T17:56:35Z verify T-018 ok=true
## 2026-11-28T17:56:36Z build T-020 start (attempt 1)
## 2026-11-28T17:56:46Z build T-022 start (attempt 1)
## 2026-11-28T17:57:51Z verify T-020 ok=true
## 2026-11-28T17:57:51Z build T-021 start (attempt 1)
## 2026-11-28T17:58:42Z verify T-021 ok=true
## 2026-11-28T18:10:08Z verify T-022 ok=true
Ruling: accept; asyncRewake spike verdict 'viable with limits' on claude 2.1.332; follow-up plan needs a per-session singleton waiter and hub-side claim (T-022)
## 2026-11-28T19:24:09Z check FAIL check-report.md
Ruling: spec-defect; reply route keyed on sessions.kind instead of source/attachable, fixtures wrote the wrong column; fixed in 266879a after a live 422 (T-016)
Ruling: defer; reject critic not spawned because confirmed findings already fail the check; T-023..T-027 added from check
## 2026-11-28T19:42:45Z build T-023 start (attempt 1)
## 2026-11-28T19:42:45Z build T-024 start (attempt 1)
## 2026-11-28T19:42:45Z build T-025 start (attempt 1)
## 2026-11-28T19:42:46Z build T-026 start (attempt 1)
## 2026-11-28T19:42:46Z build T-027 start (attempt 1)
## 2026-11-28T19:43:22Z verify T-023 ok=true
## 2026-11-28T19:43:37Z verify T-024 ok=true
## 2026-11-28T19:43:40Z verify T-026 ok=true
## 2026-11-28T19:43:55Z verify T-025 ok=true
## 2026-11-28T19:44:00Z verify T-027 ok=true
## 2026-11-28T19:51:11Z check FAIL check-report.md
Ruling: spec-defect; safe-bash matcher blocks find actions only as bare tokens, quoted/escaped forms auto-approve; T-028 added (T-005)
## 2026-11-28T20:46:10Z build T-028 start (attempt 1)
## 2026-11-28T20:47:40Z verify T-028 ok=true
## 2026-11-28T20:54:30Z check FAIL check-report.md
## 2026-11-28T21:19:25Z build T-029 start (attempt 1)
## 2026-11-28T21:20:31Z verify T-029 ok=true
## 2026-11-28T21:45:16Z check CONDITIONAL check-report.md
## 2026-11-30T04:46:27Z next row 3 deferred for inbox-and-top-fixes
Ruling: defer; inbox-and-top-fixes, claudehq-devbox-integration and console-redesign are CONDITIONAL only on checks a person must make in a browser; terminal-passthrough has no check report, so this tick checks it (next --loop)
## 2026-11-30T05:00:12Z next row 3 deferred for inbox-and-top-fixes
Ruling: defer; still CONDITIONAL only on browser checks a person must make; this tick re-checks terminal-passthrough after T-022..T-024 (next --loop)
