---
status: active
priority: P1
created: 2026-11-28
ship: manual
---

# Console redesign: reskin, shared parts and the phone triage screens

## Goal

Bring the dashboard to the console design (https://claude.ai/artifact/J8LRhwVRMTnBKPHXEa2v5W) as far as the
backend already supports it. That means the visual language everywhere (dark palette, square corners, no
elevation, self-hosted Intel One Mono), a small set of shared components, and the four phone screens an
operator uses to unblock sessions: Inbox, Sessions, Approvals and the live session. The hub gains only what
those screens read: a "Held because" sentence, a rule on/off route, policy decisions recorded as history, and
richer inbox entries. Three existing bugs that every redesigned list would inherit are fixed first.

This plan covers steps 1 to 4 of `docs/_research/2026-11-28_console-redesign-implementation.md`.

## Outcomes

1. Every dashboard page renders in the console look: dark palette, square corners, no elevation, Intel One
   Mono served from the app bundle in both the UI and the terminal, and no light theme. → T-002, T-003,
   T-004, T-005, T-008
2. Sessions, machines and approvals lists change when the hub broadcasts a change, without a reload, and
   machine sparklines show the last 30 minutes. → T-006, T-007
3. On a 390px phone the Inbox shows one focused item that can be approved, denied, answered, nudged or
   killed in place (kill asks first), with the rest listed under "Up next". → T-016, T-018, T-019
4. The phone Sessions list has All, Waiting, Running and Finished tabs as rows; the live session shows a
   pending approval inline, and Stop asks for confirmation only when the session cannot be resumed.
   → T-017, T-020, T-021, T-022, T-023
5. The phone Approvals screen has Pending cards, Rules with an on/off switch and History with who decided;
   the batch button approves low-risk requests only. → T-014, T-015, T-024, T-025
6. Every approval that is held for a person carries a "Held because" sentence written by the hub and shown
   wherever the approval appears. → T-012, T-013, T-014, T-016

Supporting tasks: T-001 (dashboard test project), T-009, T-010, T-011 (shared components).

## Out of scope

- Cost and token ingestion, the daily budget, and anything that shows spend.
- Session branch, diff stats, PR link, test results, outcome summary, reviewed state.
- Phone Review, wide Review and replay, replay event markers.
- Wide Deck: status strip, text nav rail, activity lanes, triage panel, command bar, keyboard shortcuts.
- Phone Machines redesign (slot squares, lanes); it gets the reskin and the sparkline fix only.
- User-selectable accent, PWA and push notifications.
- Quick-reply chips for questions (no data source).
- Removing icons, chips, tonal variants, dialogs and data tables from pages this plan does not rewrite.
  Those pages change only through the central theme and defaults.

## Assumptions

- Light theme and its toggle are removed (user decision, 2026-11-28).
- Stop confirms only for hub-launched sessions; agent-view sessions stop on one tap. Kill always confirms
  (user decision, 2026-11-28).
- Terminal blue is `#6FA8FF` and magenta is `#D59BFF`. The design defines neither and CLI output uses both;
  these were chosen to sit with the palette and can be changed in `app/theme/tokens.ts`.
- Rows show machine and directory where the mockups show a branch, because the backend has no session branch.
- The accent is fixed at lime `#C8FF2E`.
- Shared components are plain HTML with scoped CSS that reads Vuetify's theme CSS variables. They contain no
  Vuetify components, so they can be unit tested without a Vuetify harness.
- Recording policy decisions as rows is acceptable in volume; the existing retention job covers the table.
  If it does not, that is a follow-up, not part of this plan.

## Verification

- `bash /home/lasswellt/.claude/plugins/cache/blitz/blitz/3.16.0/scripts/tasks.sh verify console-redesign <id>` per task;
  `/blitz:check --scope plan console-redesign` before ship.
- Manual, not captured by any `verify[]`: run the hub and `pnpm --filter @chq/dashboard dev`, open the app at
  390px wide and at desktop width, and compare Inbox, Sessions, Approvals and a live session against the
  mockups. Check that the terminal draws box characters in Intel One Mono on first open (no fallback metrics),
  and that no request goes to `fonts.googleapis.com`.
- Manual: with a real held approval, confirm the "Held because" line reads sensibly for a rule match and for
  the no-rule case.
