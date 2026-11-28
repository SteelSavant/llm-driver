## 2026-11-27T23:59:00Z plan created

Ruling: class=architectural tasks=19; new auth, a new agent mode on agent view, hook approvals and an Unraid deploy across 4 packages. The user chose v1 = sessions + approvals, access = tailnet + levz.com with a token, extras kept but switched off.
## 2026-11-27T23:38:45Z build T-001 start (attempt 1)
## 2026-11-27T23:39:50Z verify T-001 ok=true
## 2026-11-27T23:39:50Z build T-002 start (attempt 1)
## 2026-11-27T23:41:05Z verify T-002 ok=true
Ruling: defer; T-002 concern (build ran on node 22 in agent shell) resolved on main: clean reinstall + 760/760 tests under node 24.22.3; agents must prefix PATH with mise node 24 (T-002)
## 2026-11-27T23:41:05Z build T-003 start (attempt 1)
## 2026-11-27T23:42:32Z verify T-003 ok=true
Ruling: accept; /ws/dashboard auth enforced in the WS handler (close 4401) instead of the onRequest hook so the client receives 4401 (T-003)
## 2026-11-27T23:42:32Z build T-004 start (attempt 1)
## 2026-11-27T23:43:31Z verify T-004 ok=true
## 2026-11-27T23:43:31Z build T-005 start (attempt 1)
## 2026-11-27T23:44:39Z verify T-005 ok=true
## 2026-11-27T23:44:39Z build T-006 start (attempt 1)
## 2026-11-27T23:45:52Z verify T-006 ok=true
## 2026-11-27T23:45:52Z build T-007 start (attempt 1)
## 2026-11-27T23:46:51Z verify T-007 ok=true
## 2026-11-27T23:46:51Z build T-008 start (attempt 1)
## 2026-11-27T23:48:38Z verify T-008 ok=true
## 2026-11-27T23:48:38Z build T-009 start (attempt 1)
## 2026-11-27T23:50:12Z verify T-009 ok=true
Ruling: accept; T-009 named re-export gap fixed on main as Tier-1 follow-up (index.ts/browser.ts) (T-009)
## 2026-11-27T23:50:12Z build T-010 start (attempt 1)
## 2026-11-27T23:51:46Z verify T-010 ok=true
## 2026-11-27T23:51:46Z build T-011 start (attempt 1)
## 2026-11-27T23:53:49Z verify T-011 ok=true
## 2026-11-27T23:53:49Z build T-012 start (attempt 1)
## 2026-11-27T23:55:15Z verify T-012 ok=true
## 2026-11-27T23:55:15Z build T-013 start (attempt 1)
## 2026-11-27T23:56:40Z verify T-013 ok=true
## 2026-11-27T23:56:40Z build T-014 start (attempt 1)
## 2026-11-27T23:59:32Z verify T-014 ok=true
Ruling: accept; hook-auth tests timed out after T-014 long-poll; test setup now passes waitMs:50 (assertions unchanged) (T-014)
## 2026-11-27T23:59:32Z build T-015 start (attempt 1)
## 2026-11-28T00:01:01Z verify T-015 ok=true
Ruling: defer; hooks resolve CHQ_HOOK_TOKEN/CHQ_MACHINE_ID from the claude process env, so T-018 must export them for login shells and the systemd user manager (claude daemon inherits it) (T-015)
## 2026-11-28T00:01:01Z build T-016 start (attempt 1)
## 2026-11-28T00:02:17Z verify T-016 ok=true
## 2026-11-28T00:02:17Z build T-017 start (attempt 1)
## 2026-11-28T00:02:58Z verify T-017 ok=true
## 2026-11-28T00:02:58Z build T-018 start (attempt 1)
Ruling: split; T-018 scope expanded to packages/agent/src/daemon.ts: WsClient never received agentToken, so the agent could not connect once T-003 made the token mandatory (T-018)
## 2026-11-28T00:04:29Z verify T-018 ok=true
## 2026-11-28T00:04:29Z build T-019 start (attempt 1)
## 2026-11-28T00:06:01Z verify T-019 ok=true
## 2026-11-28T00:09:29Z integration pass: live local run
Ruling: accept; live hub (prod-like env, extras off) + real agent (temp HOME, fake claude) verified: 401 without cookie, login cookie HttpOnly, /api/features all false, /api/agents 404, hook token 401, approval long-poll allow round-trip, 20s timeout -> 200 empty, bg start 201, cwd outside root rejected, 5s sync, attach+input -> session:output over /ws/dashboard, stop -> completed, no-cookie WS close 4401. Fixed 3 integration bugs (agent WS path, hook URL tolerance, nested migrations on rebuild). Full suite 841/841, type-check 5/5, build 4/4.
## 2026-11-28T23:30:42Z check FAIL check-report.md
Ruling: accept; four critic findings fixed on the main thread after the check without --fix because the P0 auth bypass was live; re-check required (T-003, T-008, T-018)
## 2026-11-28T23:50:58Z check CONDITIONAL check-report.md
