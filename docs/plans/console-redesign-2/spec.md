---
status: active
priority: P1
created: 2026-11-30
ship: manual
---

# Console redesign 2: session facts, Review and replay, the wide Deck, phone Machines

## Goal

Finish the console design (https://claude.ai/artifact/J8LRhwVRMTnBKPHXEa2v5W) for everything except spend. The
first plan (`console-redesign`) shipped the look, the shared parts and the phone triage screens. This plan adds
the facts a finished session needs (branch, diff stats, outcome, PR link, reviewed state), the two Review screens
and replay markers, the wide Deck (status strip, text rail, lanes, triage panel, command bar and keys), and the
phone Machines screen.

This plan covers steps 6, 7 and 8 of `docs/_research/2026-11-28_console-redesign-implementation.md`, plus the
phone Machines screen that plan 1 left out.

## Outcomes

1. A finished session shows its branch, diff stats (files, +insertions, -deletions), outcome summary and, for
   job sessions, the PR link, in the session row, the live readout and the Review screens.
   → T-001, T-002, T-003, T-004, T-009, T-012
2. The phone Review screen lists finished sessions not yet reviewed since the last visit; tapping "Mark
   reviewed" removes one, and the state survives a reload. → T-002, T-005, T-007, T-010
3. Replay shows a marker for each session event on the scrub bar and steps to the previous and next event; the
   wide Review/replay screen shows the facts and outcome beside the player. → T-005, T-008, T-011
4. At desktop width the overview is the Deck: status strip, text rail, 60-minute lanes and a triage panel that
   approves or denies the focused item. A command bar opens with Ctrl+K. A/D/J/K work only when keys are
   switched on, and never while the terminal or an input has focus. → T-006, T-013, T-014, T-015, T-016, T-017
5. The phone Machines screen shows, per machine, slot squares (terminals excluded), cpu and memory, lanes, its
   sessions, and an offline hint with the last-seen time. → T-006, T-013, T-018, T-019

## Out of scope

- Cost and token ingestion, the daily budget, and anything that shows spend (research step 5).
- Test results on Review: no data source exists, so the row is cut.
- User-selectable accent, PWA and push notifications, quick-reply chips.
- PR detection for sessions that are not job sessions.
- Removing chips, icons, dialogs and data tables from pages this plan does not rewrite.

## Assumptions

- Scope chosen by the user on 2026-11-30: Session facts + Review, Wide Deck, Phone Machines; cost ingestion
  excluded.
- Keyboard shortcuts are off by default and switched on from the status strip ("Keys: on/off"), stored in
  localStorage (WCAG 2.1.4).
- The "since" for the Review digest is stored per browser in localStorage, not per user on the hub.
- Branch and HEAD are read with `git` in the session's cwd at start; sessions outside a git repo show a dash.
  Diff stats are measured against the start HEAD at session end, so commits made during the session count.
- The outcome summary is the Stop hook's last assistant message, kept on the session row (latest wins).
- The PR link comes from `jobs.pr_url` and is shown only for job sessions.
- Lanes are derived from session start/end times and attention item open/resolve times; no new timeline table.
- On phones the navigation drawer becomes a plain-HTML "More" sheet so the shell uses no Vuetify drawer.

## Verification

- `bash /home/lasswellt/.claude/plugins/cache/blitz/blitz/3.16.0/scripts/tasks.sh verify console-redesign-2 <id>`
  per task; `/blitz:check --scope plan console-redesign-2` before ship.
- Hub and agent commands put Node 24 first on PATH (better-sqlite3 ABI; memory `node24-for-tests`).
- Manual: run a hub-launched session in a git repo that edits a file; after it ends, the row and Review show the
  branch, +/- counts and the outcome. Run one outside a repo; facts show dashes.
- Manual: at 390px and desktop width, compare Review, replay, Deck and Machines against the mockups; switch keys
  on, focus the terminal, press A and D, and confirm they reach the PTY and do not approve or deny.
