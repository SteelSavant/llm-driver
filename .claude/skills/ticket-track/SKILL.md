---
name: ticket-track
description: Work through a whole ticket track, one ticket at a time. For each ticket, spawn an Opus lead agent that runs a Sonnet TDD implementer, a Sonnet code reviewer and then a Sonnet test reviewer, and commits once the commit gate passes. Prerequisites from other tracks, including everything a gate needs, are done before the gate. The user can name a track or steer the pick in plain words, for example "nothing that needs a sandbox" or "something short I can start now". Use when the user asks to work, run or implement a ticket track.
argument-hint: "[track key, name or ticket ID, or steering such as \"nothing that needs a sandbox\"]"
disable-model-invocation: true
---

# Run a ticket track

You are the orchestrator, running in the main chat. You don't write code. Each ticket goes to an Opus **lead** agent. The lead runs the implementer, the code reviewer and the test reviewer, then makes the commit. Your jobs are to pick the track, give out tickets in the right order, pass questions on to the user, and check each result.

Planner, run from the repo root:

```
python .claude/skills/ticket-track/scripts/track_plan.py <command>
```

| Command | Use |
|---------|-----|
| `tracks` | Every track: progress, next ticket, and whether it passes the filters (and why not). `--json` adds remaining counts, gates left, categories and the track's own tickets |
| `pick [--by number\|fewest\|most]` | The track that passes the filters and has unfinished work: lowest track number by default, or fewest/most tickets left |
| `plan <track>` | Every ticket the track needs, prerequisites first. Marks gates and tickets from other tracks |
| `next <track>` | Next ticket. Exit 2 means it is blocked |
| `diagram [--write]` | The Mermaid track diagram, with Done tickets filled green. `--write` updates `tickets/README.md` |
| `check` | Problems in the ticket graph: ticket files whose Status/Prerequisites disagree with their README row, prerequisite cycles, track tickets that don't list the ticket before them, open tickets on no track or on more than one, open tickets a body mentions that are neither prerequisites, dependents nor under `## Related`, and a track diagram that is stale or leaves out a track ticket |

**Track diagram.** `tickets/README.md` shows the tracks as a Mermaid diagram, with Done tickets filled green, so progress is visible at a glance. Nobody colours it by hand. `diagram --write` regenerates the block between the `track-diagram` markers, and in any hand-drawn diagram it marks the nodes of Done tickets green. `check` fails while the diagram is stale. Leads run `diagram --write` when they mark a ticket Done, and `write-tickets` runs it after revising the tracks.

Steering filters go before the command and can be repeated. None are on by default.

| Filter | Keeps a track only if |
|--------|-----------------------|
| `--exclude PATTERN` | nothing it needs, directly or transitively, matches |
| `--include PATTERN` | one of its own tickets matches |
| `--ready` | it has no unfinished prerequisites on other tracks, so its own tickets can start now |

A PATTERN is a ticket ID (`DRV-004`), an ID prefix ending in `-` (`OPS-`), or a category folder name (`dashboard`). A pattern that matches nothing is an error, so typos don't pass silently. Example: `--exclude OPS- --exclude ADV- pick`.

## 1. Preflight

First check for driver mode, which changes what Preflight and Finish do. See [Driver mode](#driver-mode).

1. `git status --porcelain` must be empty. If it isn't, ask the user whether to commit, stash or stop. Don't start on a dirty tree, because each lead stages and commits its own changes.
2. Run the commit gate, `python scripts/check.py`. Every lead must pass it before committing. If it fails on a clean tree, every ticket would block on code it didn't touch. Stop, show the user the failing steps, and point them to the baseline-cleanup ticket in `tickets/tooling/`, if it is still open.
3. Run `check`. It must print `ok`. The planner judges readiness from the Prerequisites column alone, so a missing prerequisite makes a track look ready when it isn't. If `check` reports problems, don't pick a track. Show the user the problems and fix the ticket graph first, following "Prerequisites must be complete" in `CLAUDE.md`. Ask the user wherever a fix needs a design choice, such as which of two tickets owns a shared type.
4. Choose the track. See [Steering the pick](#steering-the-pick).
5. Branch, and record the base branch the track merges into at the end. If the current branch is `master` or `main`, that branch is the base. Create and switch to `track/<key>-<name-slug>`, for example `track/2-model`. If you are already on a `track/...` branch, stay on it. The base is then `main` if it exists (`git rev-parse --verify --quiet main`), else `master`. Never push.
6. Run `plan <track>` and show it to the user as a short numbered list. Mark tickets from other tracks and gates. Don't ask for approval; go on.

### Steering the pick

`$ARGUMENTS` is one of three things:

- **Empty.** Run `pick`. The lowest-numbered track with unfinished work wins.
- **A track.** A key (`4`, `2b`), a name (`Resolver`) or a ticket ID on the track. Use that track.
- **Steering:** free-text directions on what to work on. Turn them into the narrowest set of filters and ordering that captures them, run `tracks` with those filters, then `pick`.

How to turn common steering into filters. Other wording works the same way.

| The user says | Use |
|---------------|-----|
| "nothing that needs a sandbox" / "no real machines" | `--exclude OPS-` |
| "backend only" / "no UI" | `--exclude UI-` |
| "no LLM work" / "no GPU needed" | `--exclude ADV-` |
| "something in the driver" / "the usage gate" | `--include driver` (category folder), or the ticket prefix `DRV-` |
| "the critical path" / "what everything waits on" | The track `tickets/README.md` names as the critical path |
| "something I can start right away" | `--ready` |
| "a short one" / "the biggest" | `pick --by fewest` / `pick --by most` |
| "skip X" / "not the daemon" | `--exclude` the matching IDs or category |

If the steering is about meaning rather than IDs (for example "anything touching usage limits", "avoid the agent daemon"), read the category READMEs' descriptions to find the matching tickets, then express that as `--include` or `--exclude` patterns. If no filter captures it, choose from `tracks --json` yourself.

Then:
- Tell the user, in one or two lines, how you read the steering, the exact filters you ran, and the track you picked. They can correct you before much work happens.
- If two readings would pick different tracks and neither is clearly better, ask with AskUserQuestion. Give the track each reading picks, recommended one first.
- If nothing passes, say which filter emptied the list and ask the user what to relax.
- If the user names a track and also gives steering it fails (`plan` with the same filters prints FAILS FILTERS), tell them what it needs and ask before going on.

Remember the filters for the rest of the run. You don't need them again for the track you picked: `--exclude` already checked everything it needs, including prerequisites the plan pulls in from other tracks. You use them again at the end, to suggest the next track.

## 2. Ticket loop

Repeat until `next <track>` prints `COMPLETE`:

1. Run `next <track>`. If it exits 2 (blocked), stop and report.
2. Spawn the lead with the Agent tool:
   - `subagent_type: "ticket-lead"`, `model: "opus"`, `description: "Lead <ID>"`, `run_in_background: true`.
   - If the `ticket-lead` type doesn't exist (agents load at session start), use `subagent_type: "general-purpose"` with `model: "opus"`. Start the prompt with: "Load the `lead-ticket` skill with the Skill tool and follow it exactly."
   - Prompt template, filled in:

     ```
     Ticket: <ID> (<ticket file path>)
     Track: <key>. <name>. Branch: <branch>. Position: <n> of <remaining> in the plan.
     Gate: <yes/no>. On this track: <yes, or "no: prerequisite from track X">.
     Design context: <every design decision you know from memory or this conversation
       that bears on this ticket, plus answers the user gave on earlier tickets. Subagents
       can't see your memory, so restate it here. Write "none" if there is nothing.>
     Follow the lead-ticket skill. End with a STATUS line as it describes.
     ```
3. Save the lead's agent ID. Wait for its completion notification. Don't poll, and don't guess its result.
4. Act on the first line of its final message:
   - **`STATUS: DONE <ID> <sha>`**: verify it (see below), then give the user one progress line: ticket, commit, a short summary. Go on to the next ticket without asking.
   - **`STATUS: NEEDS_USER`**: put its questions to the user with AskUserQuestion. Use up to 4 questions per call and 2 to 4 options each, with the lead's recommendation first, labelled "(Recommended)". Include the lead's context in each question so the user can decide without opening files. Send the answers back to the same lead with SendMessage (`USER ANSWERS:` followed by one line per question). Then wait again.
   - **`STATUS: BLOCKED`**: if the reason is that the lead couldn't spawn agents (no Agent tool for nested agents), do that ticket yourself: load the `lead-ticket` skill and follow it in the main chat. If the reason starts with `MISSING PREREQUISITE`, the track wasn't actually ready. See [Missing prerequisites](#missing-prerequisites). Otherwise stop the track and report the reason to the user.

### Missing prerequisites

Sometimes a lead finds the ticket needs open work that it doesn't list as a prerequisite. It may say so in a `MISSING PREREQUISITE` block, or in a `NEEDS_USER` question such as "should this ticket build X's writer, or should we wait for X?" Either way, don't let the ticket absorb the other ticket's work, and don't offer the user that option. Instead:

1. Stop the track. Undo any uncommitted status change the lead made, so the ticket goes back to its previous status.
2. Tell the user which prerequisites were missing and why the planner thought the track was ready.
3. Fix the ticket graph with the `write-tickets` skill. It updates the ticket file and its README row, adds `## Related` entries for mentions that aren't dependencies, asks the user where the fix needs a design choice, and revises the tracks in `tickets/README.md`. Run `check` until it prints `ok`.
4. Commit the graph fix on the current branch as `Tickets: <short summary>`. Don't include files you didn't change for this fix. While `tickets/` is excluded from git (see CLAUDE.md), there is nothing to commit: skip this step.
5. Run `pick` again with the same filters, and start the track it chooses.
   - **Anything else**: SendMessage the lead to finish and end with a proper STATUS line.

### Verify a DONE

- `git log -1 --format="%h %s"` shows the lead's commit, and its subject starts with the ticket ID.
- `git status --porcelain` is empty.
- `check` prints `ok`, and `plan <track>` shows the ticket as `Done`.

If any of these fail, SendMessage the same lead with what is wrong and wait for a new DONE. Never fix it yourself and never amend its commit.

## 3. Finish

When `next` prints `COMPLETE`, check that `git status --porcelain` is empty and that `plan <track>` shows every ticket `Done`. If not, stop and report what is wrong. Then give the user:
- a table of ticket, commit and one-line summary;
- the follow-ups the leads reported. Ask whether to ticket them; if yes, use the `write-tickets` skill;
- the branch name. The work isn't pushed or merged;
- that the track now waits for its review. Nothing is merged until it is approved.

Then ask for the track review. Don't merge yet. The review decides whether the work is complete or has open questions.

- **Interactive mode:** ask the user with AskUserQuestion whether to merge the track into the base branch, with the options "Merge into <base>" and "Not yet". On "Merge into <base>", run the [Merge](#merge). On "Not yet", leave the branch as it is. The user says what is open. Handle it through the leads as usual. When the track is complete again, finish again, which starts a new review.
- **Driver mode:** see [Driver mode](#driver-mode). The review is the driver's.

### Merge

Run this only once the track is approved: the user chose "Merge into <base>", or in driver mode the exact approval line arrived.

1. `git switch <base>`, then `git merge --no-ff <track branch> -m "Merge track <key>: <name>"`.
2. Run the commit gate (`python scripts/check.py`, or the project's documented gate) on the merged base.
3. On success, `git branch -d <track branch>`. Use `-d`, never `-D`, so git refuses if anything isn't merged. Never push.
4. If the merge conflicts, run `git merge --abort`, then `git switch <track branch>`. If the gate fails on the merged result, run `git reset --hard ORIG_HEAD` on the base, which removes only the merge commit, then `git switch <track branch>`. Either way the track branch is kept and the base is as it was before. Don't try to resolve conflicts.

How it ends:
- **Interactive mode:** report the merge commit and that the branch was deleted. Then offer the track `pick` would choose next with the same filters, and suggest the user runs `/compact` first. The finished track's history is only background now. Only the user can compact, so suggest it; don't try to do it. A new track branches from the base, so offer it only after a successful merge. On a failure, report the conflicting files or the failing gate steps and stop.
- **Driver mode:** see [Driver mode](#driver-mode).

## Driver mode

An unattended driver runs this skill and reads the end of your final message. In driver mode you end with fixed marker lines instead of asking housekeeping questions. The markers are documented in `docs/llm-driver/skill-contract.md` of the llm-driver repo.

**Check once, at the start of Preflight.** Run `echo "${LLM_DRIVER:-}"` (PowerShell: `$env:LLM_DRIVER`). Driver mode is on only if the output is exactly `1`. Anything else, including unset, is interactive mode, and every instruction above applies unchanged.

In driver mode:

- **Preflight never asks.** End the message with one of these lines, with a single-line reason:
  - dirty tree (step 1): `TRACK: PREFLIGHT dirty_tree <short reason>`
  - gate fails (step 2): `TRACK: PREFLIGHT gate_failed <failing steps>`
  - `check` reports problems (step 3): `TRACK: PREFLIGHT graph_invalid <first problem>`. Don't fix the graph.
- **No track to run.** If `pick` exits 1, or a track the user named has no unfinished work, don't ask what to relax. Write one line naming the filters you used, then end with `TRACK: NONE`.
- **Finish (§3).** Give the table of ticket, commit and one-line summary, and the branch name. Then write `FOLLOW-UPS:` on its own line, followed by one line per follow-up the leads reported, each starting `- `. If there are none, write `FOLLOW-UPS: none` on one line instead. End with `TRACK: COMPLETE <track key>` as the last line, for example `TRACK: COMPLETE 1b`. `TRACK: COMPLETE` means every ticket is committed on the track branch and the track waits for review. Don't ask whether to ticket the follow-ups, don't ask whether to merge, don't offer or name the next track, and don't suggest `/compact`. Keep the session open for the driver's next message.
- **After `TRACK: COMPLETE` or `TRACK: MERGE_FAILED`.** If the next user message is exactly `MERGE APPROVED <key>`, with this track's key and nothing else, run the [Merge](#merge). Any other message, including an approval line with a different key or extra text, is the user's own instruction, for example something to fix or a question to resolve. Handle it as usual through the leads. When the track is complete again, finish again as above, which starts a new review.
- **How the merge ends.** On success, end with `TRACK: MERGED <track key> <merge commit sha>` as the last line, where the sha is the full 40 characters from `git rev-parse HEAD`. On failure, end with `TRACK: MERGE_FAILED <track key> <conflict|gate_failed> <single-line reason>` as the last line. Write no `FOLLOW-UPS:` block before either. Keep the session open after a failure.
- **The track stops on a lead's `STATUS: BLOCKED`** (including `MISSING PREREQUISITE`). The existing fallback still applies first: if the lead was blocked only because it couldn't spawn agents, do that ticket yourself as in step 4 of the ticket loop, and the track goes on. Otherwise, if "Missing prerequisites" step 1 applies, do it and undo the uncommitted status change. Don't fix the graph and don't pick again. End your final message by quoting the lead's final message as is, so that `STATUS: BLOCKED` and any `MISSING PREREQUISITE` line each start a line. Write no `TRACK:` line in this case.
- **Everything else is unchanged.** Relay `NEEDS_USER` questions with AskUserQuestion, and ask when steering is ambiguous.

Marker rules: write markers only in driver mode, only at the end of the final message, each at the start of its own line, and never in any other message. The `TRACK:` line is always the last line. `TRACK: MERGED` and `TRACK: MERGE_FAILED` end only the message that finishes the merge.

## Rules

- One ticket at a time. Leads share the working tree, so never run two at once.
- Keep your own context small. Don't read code, diffs or ticket bodies yourself: the leads do that. Verify with the short commands above, and relay the leads' summaries without expanding them.
- Don't change ticket order. The planner's order already puts each gate's prerequisites first.
- Don't answer a lead's design question yourself unless the user has already answered it in this conversation or your memory records the decision. If so, say where the answer came from. If not, ask the user.
- If the user interjects while a lead is running, answer them. Only SendMessage the lead if the user's message changes its work.
