## 2026-11-29T20:17:38Z plan created

Ruling: class=architectural tasks=20; research Recs 1–8 across shared/hub/agent/dashboard/deploy, ingested from docs/\_research/2026-11-29_terminal-passthrough.md; TP-1/TP-2 (8ea0c3a, eec0919) already on main and treated as built.
## 2026-11-29T20:25:52Z build T-001 start (attempt 1)
## 2026-11-29T20:27:19Z verify T-001 ok=true
## 2026-11-29T20:27:19Z build T-002 start (attempt 1)
## 2026-11-29T20:28:36Z verify T-002 ok=true
## 2026-11-29T20:28:52Z build T-003 start (attempt 1)
## 2026-11-29T20:30:05Z verify T-003 ok=true
## 2026-11-29T20:30:12Z build T-004 start (attempt 1)
## 2026-11-29T20:31:23Z verify T-004 ok=true
## 2026-11-29T20:31:30Z build T-005 start (attempt 1)
## 2026-11-29T20:32:44Z verify T-005 ok=true
Ruling: accept; T-005 concerns low (no protocol round-trip test; listTmuxClients thin wrapper) (T-005, round 1)
## 2026-11-29T20:32:47Z build T-006 start (attempt 1)
## 2026-11-29T20:34:17Z verify T-006 ok=true
Ruling: accept; attach-pool.ts pid() accessor Tier-1 outside scope; fit uses local execFile since runTmux swallows errors; replier attach made size-neutral by main thread (T-006, round 1)
## 2026-11-29T20:34:24Z build T-007 start (attempt 1)
## 2026-11-29T20:36:27Z verify T-007 ok=true
Ruling: accept; sessions-agent-view.test.ts updated to fake timers for the 5 s attach wait, assertions unchanged; sharedSize reaches dashboards via the attach 200 body (T-007, round 1)
## 2026-11-29T20:36:37Z build T-008 start (attempt 1)
## 2026-11-29T20:37:53Z verify T-008 ok=true
## 2026-11-29T20:37:56Z build T-009 start (attempt 1)
Ruling: split; dashboard-vs-dashboard sizing gap found during T-009 -> new T-021 (hub size owner), client claim folded into T-014 (T-009, round 1)
## 2026-11-29T20:39:19Z verify T-009 ok=true
Ruling: accept; read-only is a per-viewer client mode, initial attach always control (no read-only entry point yet) (T-009, round 1)
## 2026-11-29T20:39:20Z build T-010 start (attempt 1)
## 2026-11-29T20:40:22Z verify T-010 ok=true
## 2026-11-29T20:40:25Z build T-011 start (attempt 1)
## 2026-11-29T20:41:52Z verify T-011 ok=true
## 2026-11-29T20:42:20Z build T-012 start (attempt 1)
## 2026-11-29T20:43:50Z verify T-012 ok=true
## 2026-11-29T20:43:54Z build T-013 start (attempt 1)
## 2026-11-29T20:44:58Z verify T-013 ok=true
## 2026-11-29T20:45:00Z build T-021 start (attempt 1)
## 2026-11-29T20:45:58Z verify T-021 ok=true
## 2026-11-29T20:46:02Z build T-014 start (attempt 1)
## 2026-11-29T20:48:25Z verify T-014 ok=true
Ruling: accept with main-thread fix; claim-on-attach removed (a second viewer would steal size), Fit shown on every confirmed control attach; TerminalView WS input/ACK untested at component level (T-014, round 1)
## 2026-11-29T20:48:32Z build T-015 start (attempt 1)
## 2026-11-29T20:49:36Z verify T-015 ok=true
Ruling: accept; spawn-ssh/docker/wsl inherit process.env implicitly but ssh/docker exec/wsl.exe do not forward env to the remote side (no SendEnv/-e/WSLENV for it); left as is (T-015, round 1)
## 2026-11-29T20:49:38Z build T-016 start (attempt 1)
## 2026-11-29T20:51:16Z verify T-016 ok=true
Ruling: accept; input rejections reported with op 'attach' (protocol has no 'input' op) (T-016, round 1)
## 2026-11-29T20:51:18Z build T-017 start (attempt 1)
## 2026-11-29T20:52:18Z verify T-017 ok=true
## 2026-11-29T20:52:21Z build T-018 start (attempt 1)
## 2026-11-29T20:53:38Z verify T-018 ok=true
Ruling: accept; automatic detach audited when the grace fires even if the agent send is a no-op (T-018, round 1)
## 2026-11-29T20:53:42Z build T-019 start (attempt 1)
## 2026-11-29T20:55:47Z verify T-019 ok=true
Ruling: accept with main-thread fix; -p/--print/--help/--version anywhere in argv bypass tmux (was first-arg only, output would vanish with the session); zsh not installed so zsh path unexercised (T-019, round 1)
## 2026-11-29T20:55:54Z build T-020 start (attempt 1)
## 2026-11-29T20:58:10Z verify T-020 ok=true
Ruling: accept with main-thread fix; terminal v-window item made lazy (eager mounted xterm inside display:none -> 0x0 cell measure); untested in a real browser (T-020, round 1)
## 2026-11-29T20:59:45Z build complete 21/21 done
Ruling: sequential (parallel refused: worktree.baseRef=fresh); T-021 added mid-build for dashboard-vs-dashboard sizing; final sweep green: tsc x4, vitest shared 198 / agent 325 / hub 704 / dashboard 113, wrapper test, eslint 0 errors; manual checks in spec §Verification still outstanding
## 2026-11-30T04:52:11Z check FAIL check-report.md
Ruling: defer; reject critic not spawned because confirmed findings already fail the check; T-022..T-024 added from check (survey backend/patterns/security/frontend)
## 2026-11-30T04:55:20Z build T-022 start (attempt 1)
## 2026-11-30T04:56:05Z verify T-022 ok=true
## 2026-11-30T04:56:05Z build T-023 start (attempt 1)
## 2026-11-30T04:57:35Z verify T-023 ok=true
Ruling: accept; tests cover the extracted resolveAttachState helper, not Daemon.handleBgAttach end to end, and the hub reported-mode path has no new test (tsc + existing suites only); the 202 attaching path still records the requested mode (T-023, round 1)
## 2026-11-30T04:57:35Z build T-024 start (attempt 1)
## 2026-11-30T04:58:24Z verify T-024 ok=true
## 2026-11-30T04:58:24Z build complete 24/24 done
## 2026-11-30T05:06:27Z check CONDITIONAL check-report.md
Ruling: cannot-verify; spec manual checks (rehost, desk+phone sizing, large cat) and the chq tmux env token check need a person on real hosts
## 2026-11-30T05:40:34Z build T-025 start (attempt 1)
## 2026-11-30T05:41:17Z verify T-025 ok=true
Ruling: accept; PostToolUse formatter reformatted [id].vue (64+/43-), behaviour unchanged (T-025, round 1)
## 2026-11-30T05:41:17Z build T-026 start (attempt 1)
## 2026-11-30T05:42:42Z verify T-026 ok=true
## 2026-11-30T05:42:42Z build T-027 start (attempt 1)
## 2026-11-30T05:43:44Z verify T-027 ok=true
Ruling: accept; no dashboard test covers the viewer-mode sends (role frontend, tests off-limits); ws.send drops while disconnected, the reconnect watcher re-sends after re-subscribe (T-027, round 1)
## 2026-11-30T05:43:44Z build T-028 start (attempt 1)
## 2026-11-30T05:45:09Z verify T-028 ok=true
Ruling: accept; after a stall resume a client that keeps overflowing is bounded only by the 8 MiB socket cap until it ACKs again (T-028, round 1)
## 2026-11-30T05:45:09Z build complete 28/28 done
