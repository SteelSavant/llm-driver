---
result: CONDITIONAL
ts: 2026-11-29T05:29:38Z
ref: 15ff9b9e51373c1792c68b8da8105399c49008a1
scope: plan
plan: console-redesign
---

# Check report: console-redesign

`[check] CONDITIONAL scope=plan ref=15ff9b9 gates=4/4 findings=C0/M0/m9 critic=LGTM e2e=skipped`

## Summary

All gates pass, all 27 tasks verify, and the reject critics return LGTM on the final diff. The verdict is
CONDITIONAL, not PASS, because no page has been rendered in a browser and the strict state validator exits
non-zero on a runtime metadata file.

## Gates

| Gate | Result |
| --- | --- |
| type-check | pass (5/5 packages) |
| lint | pass (0 errors, 8 warnings, all pre-existing `no-console`) |
| build | pass (4/4 packages) |
| test | pass (1185 tests, 93 files; includes one untracked critic scratch file, see Before merge) |

## Tasks (plan scope)

27/27 pass `tasks.sh verify` (T-001 to T-025 from the plan, T-026 and T-027 added by this check).

## Deterministic lane

Run over the 69 files in scope: deleted or renamed tests, hook-bypass commits, mocks in source, `as any` and
ts-ignore, empty catch, hardcoded secrets, not-implemented and placeholder returns, `.skip`/`.only`, hard
resets, test tamper, raw hex, radius, shadow, uppercase and tiny text. No reject-authority hit.

- Reviewed, not findings: `store.skip()` is a store action; `localhost:7700` in `nuxt.config.ts` is the
  pre-existing dev proxy; the one removed `expect` in `approval-longpoll.test.ts` was replaced by a stricter
  assertion under a recorded ruling.
- Advisory: one `!important` in `layouts/default.vue:240` (content padding above the fixed nav).

## Findings fixed during this check

| Source | Finding | Fix |
| --- | --- | --- |
| reject critic (confirmed, Chromium) | Borders written as `solid var(--v-border-color, currentColor)` drew nothing in 23 places; Vuetify stores that variable as an r, g, b triplet | `rgb(var(--v-border-color))` everywhere plus a scanning test (15ff9b9) |
| security survey (confirmed) | Policy history rows written by T-014 were never pruned; spec assumed the retention job covered them | T-026: prune after `CHQ_APPROVAL_HISTORY_DAYS` (default 30) |
| orchestrator, from the above | History rows could push pending requests out of the 100-row approvals list | T-027: pending fetched separately and merged |
| frontend survey | Nav badge counted finished items the Inbox does not | T-027 |
| reject critic (advisory) | `clear()` before the terminal opened left queued writes for the old session | fixed in 15ff9b9 |
| reject critic (advisory) | `stopMode` route did not encode the id | fixed in 15ff9b9 |

## Held-out checks (critic-authored)

- Hub, shared, infra (10 tasks): 10/10 ok. Policy decisions and hook response bodies identical to 8cfa869
  across 93 inputs; history insert cannot alter the hook response; history rows are invisible to pending
  counts, bulk respond, the sweeper and attention joins; prune never deletes pending, user or timeout rows.
- Dashboard (17 tasks): 16 ok, T-010 failed on the border defect and passes after the fix (re-checked by a
  fresh critic in headless Chromium). These 17 were grep-level checks; the critic ran out of turns before
  authoring mount-level ones.

## Cannot verify

- No page was rendered in a browser. Layout at 390px, the sticky action bar above the bottom nav, focus
  behaviour of the confirm strips, and the terminal's first paint in Intel One Mono are unverified.
- "Held because" wording has not been read against a real held approval.
- Whether `/api/sessions/:id/input` reaches a non-attached agent-view session (Nudge).

## Later (advisory, not blocking)

- Inbox reply is now a single-line input; it was a multi-line textarea.
- Inbox Kill confirm says "cannot be resumed" for agent-view items too, where the request is a resumable stop.
- Approvals page lost its Refresh button; retry exists only in the error state.
- `fetchApprovals('pending')` on the live session page replaces the store with pending rows, dropping loaded
  history until the Approvals page fetches again.
- Sessions, machines and approvals are not refetched after a WebSocket reconnect.
- A failed bulk approve sets the store error, which may replace the pending list with the error state.
- `loadTerminalFonts` has no timeout; a font load that never settles would keep the terminal closed.
- A failed resume clears the typed prompt (pre-existing).
- Policy history rows store the full `tool_input`, including file contents for Write and Edit, for the
  retention window. The prune also applies to SDK-path policy rows, which were previously kept forever.
- `GET /api/machines/:id/health?hours=` with an empty value now returns 400; it used to default to 24.
- `CHQ_APPROVAL_HISTORY_DAYS` accepts fractional values.
- The new CSS-variable test does not scan `:style` bindings or var() fallbacks.

## Ratchet

No regression: test_count 1185 (min 893), type_errors 0, lint errors 0, as_any 1 (max 1), todo 2 (max 2),
mocks_in_src 0.

## Critic

Two reject critics (opus, high), split by slice. Hub slice: LGTM. Dashboard slice: REJECT on one confirmed
finding, fixed in 15ff9b9; a third critic (opus, medium) reviewed that commit: LGTM. Derived verdict on the
final diff: LGTM.

## Security posture

Registry validation passes. `startup-validate.sh --strict` exits non-zero on a schema finding
(`test-journal.meta.json` missing `session_id`/`status`); it predates this plan and is not an injection
finding, but it caps the verdict at CONDITIONAL.

## Automation coverage

Deterministic 4/4 gates plus task verify; e2e skipped. Recommendation: needs-human-review. Architectural fit,
UX and business intent are not auto-verified.

## Before merge

1. Open the app at 390px and at desktop width and compare Inbox, Sessions, a live session and Approvals with
   the mockups.
2. Delete the untracked critic scratch files `packages/hub/src/__tests__/zz-critic-heldout.test.ts` and
   `packages/hub/src/approvals/zz-critic-old/` (a guard hook blocks agents from removing them).
