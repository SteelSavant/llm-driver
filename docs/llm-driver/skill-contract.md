# Skill contract: how the driver reads a ticket-track chat

The driver tells a finished track from a question or a stall by fixed marker lines at the end of the chat. This page lists every marker, its regex, when it appears and what the driver does with it. It also gives the patch that adds the markers to a project's `ticket-track` skill.

Driver mode is switched on by the driver, which sets `LLM_DRIVER=1` in the session's environment. The skill checks it once, at the start of preflight. Any other value, or none, leaves the skill interactive and unchanged. This repo's `.claude/skills/ticket-track/SKILL.md` is the canonical copy.

## Markers (driver mode only)

Every marker starts a line and is matched with the multiline flag (`^` and `$` match per line). The skill writes the `TRACK:` marker as the last line of its final message. A track ends in two steps: `TRACK: COMPLETE` says it is ready for review, and after the approval line (below) `TRACK: MERGED` or `TRACK: MERGE_FAILED` says what the merge did. A track key is `<number>[letter]` from the tracks table, for example `1` or `2b`.

The block below is the machine-readable list. One marker per line: the name, two or more spaces, then the JS regex source. Split each line at the first run of two or more spaces. Use the flag `m`. The regexes are written as JS needs them and nothing else is escaped.

```markers
TRACK_COMPLETE  ^TRACK: COMPLETE ([0-9]+[a-z]?)$
TRACK_NONE  ^TRACK: NONE$
TRACK_PREFLIGHT  ^TRACK: PREFLIGHT (dirty_tree|gate_failed|graph_invalid)(?: (.+))?$
FOLLOW_UPS  ^FOLLOW-UPS:(?: (none))?$
FOLLOW_UP_ITEM  ^- (.+)$
TRACK_MERGED  ^TRACK: MERGED ([0-9]+[a-z]?) ([0-9a-f]{40})$
TRACK_MERGE_FAILED  ^TRACK: MERGE_FAILED ([0-9]+[a-z]?) (conflict|gate_failed)(?: (.+))?$
```

| Marker | Captures | When it appears | What the driver does |
|--------|----------|-----------------|----------------------|
| `TRACK_COMPLETE` | track key | Every ticket on the track is committed on the track branch, and the track waits for review (§3). Last line of the final message. The session stays open. | Runs the track review (DRV-011) with the session open: the danger review and the advisor's ok/hold verdict. Only an approved track gets the approval line. The follow-ups go to the dashboard Follow-ups list. |
| `TRACK_NONE` | none | `pick` found no track with unfinished work, or a named track has none. One line naming the filters comes before it. | The project goes `IDLE`: no ready work. |
| `TRACK_PREFLIGHT` | kind, reason | Preflight failed: the tree is dirty, the commit gate fails, or `check` reports problems. The reason is a single line. | The session goes `HELD(preflight)` with the kind and reason. |
| `FOLLOW_UPS` | `none` or nothing | Before `TRACK: COMPLETE`. `FOLLOW-UPS: none` is one line. Otherwise the heading is alone on its line and the items follow. | Starts the follow-up list. `none` means the list is empty. |
| `FOLLOW_UP_ITEM` | item text | Only on the lines between `FOLLOW-UPS:` and the `TRACK: COMPLETE` line. | Each item goes to the dashboard Follow-ups list. |
| `TRACK_MERGED` | track key, merge commit sha (40 lowercase hex) | The track was merged into its base branch, the commit gate passed on the merge and the track branch was deleted. Last line of the final message. No `FOLLOW-UPS:` block before it. | The hub checks the merge (DRV-017), then the project goes `IDLE`. |
| `TRACK_MERGE_FAILED` | track key, kind (`conflict` or `gate_failed`), reason | The merge conflicted, or the commit gate failed on the merged result. The merge was undone and the track branch kept. The reason is a single line. Last line of the final message. The session stays open. | The session goes `HELD(blocked)` with the kind and reason, and the session is kept open (DRV-010). |

Final message shapes:

```
<summary table of ticket, commit and one-line summary; branch name>
FOLLOW-UPS:
- <follow-up 1>
- <follow-up 2>
TRACK: COMPLETE 1b
```

Use `FOLLOW-UPS: none` on one line, instead of the heading and items, when there are none.

```
<one line saying the track was merged and the branch deleted>
TRACK: MERGED 1b 0123456789abcdef0123456789abcdef01234567
```

```
<what conflicted or which gate steps failed>
TRACK: MERGE_FAILED 1b gate_failed type-check, 2 tests
```

`TRACK: MERGE_FAILED` may omit the reason. Neither merge message has a `FOLLOW-UPS:` block.

## The approval line

`MERGE APPROVED <key>` is the only text that starts a merge in driver mode. The driver types it into the session after `TRACK: COMPLETE` (or after `TRACK: MERGE_FAILED`, to retry), once the track review approves. `mergeApprovedLine(key)` in `@chq/shared` builds it and throws on a key that doesn't match `^[0-9]+[a-z]?$`.

The skill treats a message as the approval only when it is exactly that line, with this track's key. Any other message, including an approval line for another key or with extra text, is the user's own instruction. The skill handles it through the leads, and when the track is complete again it finishes again with a new `TRACK: COMPLETE`, which starts a new review.

```
<one line naming the filters that emptied the list>
TRACK: NONE
```

```
TRACK: PREFLIGHT dirty_tree 3 uncommitted files: src/a.ts, ...
```

A message that matches none of these is unclassified. The driver holds the session and never treats it as done.

## Existing markers the driver relies on

These already exist in the skills. The driver relies on them staying as they are.

| Marker | Regex (flag `m`) | Where it appears | What the driver does |
|--------|------------------|------------------|----------------------|
| Lead done | `^STATUS: DONE (\S+) ([0-9a-f]{7,40})$` | First line of a lead's final message. The orchestrator sees it. | Nothing on its own. The track ends with `TRACK: COMPLETE`, then the merge. |
| Lead needs the user | `^STATUS: NEEDS_USER$` | First line of a lead's final message. | Nothing directly. The orchestrator relays the question with AskUserQuestion, and the driver holds that question. |
| Lead blocked | `^STATUS: BLOCKED\b` | First line of a lead's final message. In driver mode the orchestrator quotes it at the end of its own final message. | `HELD(blocked)`. |
| Missing prerequisite | `^MISSING PREREQUISITE\b` | In a blocked lead's final message, and in the orchestrator's quote of it. | `HELD(blocked)`. |
| Planner finished | `^COMPLETE$` | `track_plan.py next <track>` output, inside the orchestrator's chat. | The driver doesn't read it. It triggers §3, which ends with `TRACK: COMPLETE` and then waits for review. |

In driver mode, a track that stops on a lead's `STATUS: BLOCKED` ends with the orchestrator quoting the lead's final message as is. It writes no `TRACK:` line. The driver sees only the orchestrator's last message, so the quote is how it finds `STATUS: BLOCKED` and `MISSING PREREQUISITE`.

Planner interface, run as `python .claude/skills/ticket-track/scripts/track_plan.py <command>`:

- Commands: `tracks`, `pick`, `plan`, `next`, `check`.
- Filters: `--ready`, `--include`, `--exclude`, and `--by` for `pick`.
- Exit codes: `next` exits 2 when the next ticket is blocked. `pick` exits 1 when no track passes the filters and has unfinished work, which is what leads to `TRACK: NONE`.

The driver doesn't read planner output directly. The commands and filters are the interface it uses to choose a project's next track.

Hook events:

- A `Stop` event with `background_tasks` pending means the orchestrator is waiting on a lead. It is never done.

## Rules for the driver

- A marker counts only at the start of a line. A marker quoted mid-line doesn't count.
- The `TRACK:` marker must be the last line of the final message. A `TRACK:` line followed by more text is a quote and doesn't count.
- A message with none of the markers is unclassified. The driver holds the session for the user and never guesses "done".
- The driver never types anything in reply to a marker except its own fixed strings. The one string the skill acts on is the approval line `MERGE APPROVED <key>`, built by `mergeApprovedLine`.

## Adopting the contract in another project

Apply the patch to `meta-series-manager` and `project-time` as of today. It takes their `SKILL.md` to this repo's: the driver mode section, the pointer line in §1, the base branch in Preflight step 5, and the track review and merge in §3. The two projects' copies differ from each other on a few lines of their own (the steering examples, "Missing prerequisites" step 3, and §3's follow-ups line). The patch leaves those lines alone, with small hunks that don't use them as context, so it applies cleanly to both.

```diff
diff --git a/.claude/skills/ticket-track/SKILL.md b/.claude/skills/ticket-track/SKILL.md
index a0bd720..bafa37a 100644
--- a/.claude/skills/ticket-track/SKILL.md
+++ b/.claude/skills/ticket-track/SKILL.md
@@ -40,2 +40,4 @@ A PATTERN is a ticket ID (`UI-004`), an ID prefix ending in `-` (`NOTIF-`), or a
 
+First check for driver mode, which changes what Preflight and Finish do. See [Driver mode](#driver-mode).
+
 1. `git status --porcelain` must be empty. If it isn't, ask the user whether to commit, stash or stop. Don't start on a dirty tree, because each lead stages and commits its own changes.
@@ -44,3 +46,3 @@ A PATTERN is a ticket ID (`UI-004`), an ID prefix ending in `-` (`NOTIF-`), or a
 4. Choose the track. See [Steering the pick](#steering-the-pick).
-5. Branch: if the current branch is `master` or `main`, create and switch to `track/<key>-<name-slug>`, for example `track/2-model`. If you are already on a `track/...` branch, stay on it. Never push.
+5. Branch, and record the base branch the track merges into at the end. If the current branch is `master` or `main`, that branch is the base. Create and switch to `track/<key>-<name-slug>`, for example `track/2-model`. If you are already on a `track/...` branch, stay on it. The base is then `main` if it exists (`git rev-parse --verify --quiet main`), else `master`. Never push.
 6. Run `plan <track>` and show it to the user as a short numbered list. Mark tickets from other tracks and gates. Don't ask for approval; go on.
@@ -123,3 +125,3 @@ If any of these fail, SendMessage the same lead with what is wrong and wait for
 
-When `next` prints `COMPLETE`, give the user:
+When `next` prints `COMPLETE`, check that `git status --porcelain` is empty and that `plan <track>` shows every ticket `Done`. If not, stop and report what is wrong. Then give the user:
 - a table of ticket, commit and one-line summary;
@@ -127,3 +129,42 @@ When `next` prints `COMPLETE`, give the user:
 - the branch name. The work isn't pushed or merged;
-- the track `pick` would choose next with the same filters. Offer to run it, and suggest the user runs `/compact` first. The finished track's history is only background now. Only the user can compact, so suggest it; don't try to do it.
+- that the track now waits for its review. Nothing is merged until it is approved.
+
+Then ask for the track review. Don't merge yet. The review decides whether the work is complete or has open questions.
+
+- **Interactive mode:** ask the user with AskUserQuestion whether to merge the track into the base branch, with the options "Merge into <base>" and "Not yet". On "Merge into <base>", run the [Merge](#merge). On "Not yet", leave the branch as it is. The user says what is open. Handle it through the leads as usual. When the track is complete again, finish again, which starts a new review.
+- **Driver mode:** see [Driver mode](#driver-mode). The review is the driver's.
+
+### Merge
+
+Run this only once the track is approved: the user chose "Merge into <base>", or in driver mode the exact approval line arrived.
+
+1. `git switch <base>`, then `git merge --no-ff <track branch> -m "Merge track <key>: <name>"`.
+2. Run the commit gate (`python scripts/check.py`, or the project's documented gate) on the merged base.
+3. On success, `git branch -d <track branch>`. Use `-d`, never `-D`, so git refuses if anything isn't merged. Never push.
+4. If the merge conflicts, run `git merge --abort`, then `git switch <track branch>`. If the gate fails on the merged result, run `git reset --hard ORIG_HEAD` on the base, which removes only the merge commit, then `git switch <track branch>`. Either way the track branch is kept and the base is as it was before. Don't try to resolve conflicts.
+
+How it ends:
+- **Interactive mode:** report the merge commit and that the branch was deleted. Then offer the track `pick` would choose next with the same filters, and suggest the user runs `/compact` first. The finished track's history is only background now. Only the user can compact, so suggest it; don't try to do it. A new track branches from the base, so offer it only after a successful merge. On a failure, report the conflicting files or the failing gate steps and stop.
+- **Driver mode:** see [Driver mode](#driver-mode).
+
+## Driver mode
+
+An unattended driver runs this skill and reads the end of your final message. In driver mode you end with fixed marker lines instead of asking housekeeping questions. The markers are documented in `docs/llm-driver/skill-contract.md` of the llm-driver repo.
+
+**Check once, at the start of Preflight.** Run `echo "${LLM_DRIVER:-}"` (PowerShell: `$env:LLM_DRIVER`). Driver mode is on only if the output is exactly `1`. Anything else, including unset, is interactive mode, and every instruction above applies unchanged.
+
+In driver mode:
+
+- **Preflight never asks.** End the message with one of these lines, with a single-line reason:
+  - dirty tree (step 1): `TRACK: PREFLIGHT dirty_tree <short reason>`
+  - gate fails (step 2): `TRACK: PREFLIGHT gate_failed <failing steps>`
+  - `check` reports problems (step 3): `TRACK: PREFLIGHT graph_invalid <first problem>`. Don't fix the graph.
+- **No track to run.** If `pick` exits 1, or a track the user named has no unfinished work, don't ask what to relax. Write one line naming the filters you used, then end with `TRACK: NONE`.
+- **Finish (§3).** Give the table of ticket, commit and one-line summary, and the branch name. Then write `FOLLOW-UPS:` on its own line, followed by one line per follow-up the leads reported, each starting `- `. If there are none, write `FOLLOW-UPS: none` on one line instead. End with `TRACK: COMPLETE <track key>` as the last line, for example `TRACK: COMPLETE 1b`. `TRACK: COMPLETE` means every ticket is committed on the track branch and the track waits for review. Don't ask whether to ticket the follow-ups, don't ask whether to merge, don't offer or name the next track, and don't suggest `/compact`. Keep the session open for the driver's next message.
+- **After `TRACK: COMPLETE` or `TRACK: MERGE_FAILED`.** If the next user message is exactly `MERGE APPROVED <key>`, with this track's key and nothing else, run the [Merge](#merge). Any other message, including an approval line with a different key or extra text, is the user's own instruction, for example something to fix or a question to resolve. Handle it as usual through the leads. When the track is complete again, finish again as above, which starts a new review.
+- **How the merge ends.** On success, end with `TRACK: MERGED <track key> <merge commit sha>` as the last line, where the sha is the full 40 characters from `git rev-parse HEAD`. On failure, end with `TRACK: MERGE_FAILED <track key> <conflict|gate_failed> <single-line reason>` as the last line. Write no `FOLLOW-UPS:` block before either. Keep the session open after a failure.
+- **The track stops on a lead's `STATUS: BLOCKED`** (including `MISSING PREREQUISITE`). The existing fallback still applies first: if the lead was blocked only because it couldn't spawn agents, do that ticket yourself as in step 4 of the ticket loop, and the track goes on. Otherwise, if "Missing prerequisites" step 1 applies, do it and undo the uncommitted status change. Don't fix the graph and don't pick again. End your final message by quoting the lead's final message as is, so that `STATUS: BLOCKED` and any `MISSING PREREQUISITE` line each start a line. Write no `TRACK:` line in this case.
+- **Everything else is unchanged.** Relay `NEEDS_USER` questions with AskUserQuestion, and ask when steering is ambiguous.
+
+Marker rules: write markers only in driver mode, only at the end of the final message, each at the start of its own line, and never in any other message. The `TRACK:` line is always the last line. `TRACK: MERGED` and `TRACK: MERGE_FAILED` end only the message that finishes the merge.
 
```

To apply it, save the block as `driver-mode.patch` and run `git apply driver-mode.patch` from the project root. It applies with line offsets. If a hunk fails because the skill has drifted, make the same edits by hand: add the pointer line at the top of §1, replace Preflight step 5, replace §3 with this repo's §3 and its `### Merge` subsection, and add the `## Driver mode` section before `## Rules`.
