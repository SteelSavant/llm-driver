# Skill contract: how the driver reads a ticket-track chat

The driver tells a finished track from a question or a stall by fixed marker lines at the end of the chat. This page lists every marker, its regex, when it appears and what the driver does with it. It also gives the patch that adds the markers to a project's `ticket-track` skill.

Driver mode is switched on by the driver, which sets `LLM_DRIVER=1` in the session's environment. The skill checks it once, at the start of preflight. Any other value, or none, leaves the skill interactive and unchanged. This repo's `.claude/skills/ticket-track/SKILL.md` is the canonical copy.

## New markers (driver mode only)

Every marker starts a line and is matched with the multiline flag (`^` and `$` match per line). The skill writes the `TRACK:` marker as the last line of its final message. A track key is `<number>[letter]` from the tracks table, for example `1` or `2b`.

The block below is the machine-readable list. One marker per line: the name, two or more spaces, then the JS regex source. Split each line at the first run of two or more spaces. Use the flag `m`. The regexes are written as JS needs them and nothing else is escaped.

```markers
TRACK_COMPLETE  ^TRACK: COMPLETE ([0-9]+[a-z]?)$
TRACK_NONE  ^TRACK: NONE$
TRACK_PREFLIGHT  ^TRACK: PREFLIGHT (dirty_tree|gate_failed|graph_invalid)(?: (.+))?$
FOLLOW_UPS  ^FOLLOW-UPS:(?: (none))?$
FOLLOW_UP_ITEM  ^- (.+)$
```

| Marker | Captures | When it appears | What the driver does |
|--------|----------|-----------------|----------------------|
| `TRACK_COMPLETE` | track key | The track is finished (§3). Last line of the final message. | Runs the danger review, then the project goes `IDLE`. The follow-ups go to the dashboard Follow-ups list. |
| `TRACK_NONE` | none | `pick` found no track with unfinished work, or a named track has none. One line naming the filters comes before it. | The project goes `IDLE`: no ready work. |
| `TRACK_PREFLIGHT` | kind, reason | Preflight failed: the tree is dirty, the commit gate fails, or `check` reports problems. The reason is a single line. | The session goes `HELD(preflight)` with the kind and reason. |
| `FOLLOW_UPS` | `none` or nothing | Before `TRACK: COMPLETE`. `FOLLOW-UPS: none` is one line. Otherwise the heading is alone on its line and the items follow. | Starts the follow-up list. `none` means the list is empty. |
| `FOLLOW_UP_ITEM` | item text | Only on the lines between `FOLLOW-UPS:` and the `TRACK: COMPLETE` line. | Each item goes to the dashboard Follow-ups list. |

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
| Lead done | `^STATUS: DONE (\S+) ([0-9a-f]{7,40})$` | First line of a lead's final message. The orchestrator sees it. | Nothing on its own. The track ends with `TRACK: COMPLETE`. |
| Lead needs the user | `^STATUS: NEEDS_USER$` | First line of a lead's final message. | Nothing directly. The orchestrator relays the question with AskUserQuestion, and the driver holds that question. |
| Lead blocked | `^STATUS: BLOCKED\b` | First line of a lead's final message. In driver mode the orchestrator quotes it at the end of its own final message. | `HELD(blocked)`. |
| Missing prerequisite | `^MISSING PREREQUISITE\b` | In a blocked lead's final message, and in the orchestrator's quote of it. | `HELD(blocked)`. |
| Planner finished | `^COMPLETE$` | `track_plan.py next <track>` output, inside the orchestrator's chat. | The driver doesn't read it. It triggers §3, which ends with `TRACK: COMPLETE`. |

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
- The driver never types anything in reply to a marker except its own fixed strings.

## Adopting the contract in another project

Apply the patch to `meta-series-manager` and `project-time` as of today. It only adds lines: a pointer line in §1 and a new `## Driver mode` section before `## Rules`. Its context lines are the same in both projects and here.

```diff
diff --git a/.claude/skills/ticket-track/SKILL.md b/.claude/skills/ticket-track/SKILL.md
index d36c31e..da7ec80 100644
--- a/.claude/skills/ticket-track/SKILL.md
+++ b/.claude/skills/ticket-track/SKILL.md
@@ -35,6 +35,8 @@ A PATTERN is a ticket ID (`DRV-004`), an ID prefix ending in `-` (`OPS-`), or a
 
 ## 1. Preflight
 
+First check for driver mode, which changes what Preflight and Finish do. See [Driver mode](#driver-mode).
+
 1. `git status --porcelain` must be empty. If it isn't, ask the user whether to commit, stash or stop. Don't start on a dirty tree, because each lead stages and commits its own changes.
 2. Run the commit gate, `python scripts/check.py`. Every lead must pass it before committing. If it fails on a clean tree, every ticket would block on code it didn't touch. Stop, show the user the failing steps, and point them to the baseline-cleanup ticket in `tickets/tooling/`, if it is still open.
 3. Run `check`. It must print `ok`. The planner judges readiness from the Prerequisites column alone, so a missing prerequisite makes a track look ready when it isn't. If `check` reports problems, don't pick a track. Show the user the problems and fix the ticket graph first, following "Prerequisites must be complete" in `CLAUDE.md`. Ask the user wherever a fix needs a design choice, such as which of two tickets owns a shared type.
@@ -125,6 +127,25 @@ When `next` prints `COMPLETE`, give the user:
 - the branch name. The work isn't pushed or merged;
 - the track `pick` would choose next with the same filters. Offer to run it, and suggest the user runs `/compact` first. The finished track's history is only background now. Only the user can compact, so suggest it; don't try to do it.
 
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
+- **Finish (§3).** Give the table of ticket, commit and one-line summary, and the branch name. Then write `FOLLOW-UPS:` on its own line, followed by one line per follow-up the leads reported, each starting `- `. If there are none, write `FOLLOW-UPS: none` on one line instead. End with `TRACK: COMPLETE <track key>` as the last line, for example `TRACK: COMPLETE 1b`. Don't ask whether to ticket the follow-ups, don't offer or name the next track, and don't suggest `/compact`.
+- **The track stops on a lead's `STATUS: BLOCKED`** (including `MISSING PREREQUISITE`). The existing fallback still applies first: if the lead was blocked only because it couldn't spawn agents, do that ticket yourself as in step 4 of the ticket loop, and the track goes on. Otherwise, if "Missing prerequisites" step 1 applies, do it and undo the uncommitted status change. Don't fix the graph and don't pick again. End your final message by quoting the lead's final message as is, so that `STATUS: BLOCKED` and any `MISSING PREREQUISITE` line each start a line. Write no `TRACK:` line in this case.
+- **Everything else is unchanged.** Relay `NEEDS_USER` questions with AskUserQuestion, and ask when steering is ambiguous.
+
+Marker rules: write markers only in driver mode, only at the end of the final message, each at the start of its own line, and never in any other message. The `TRACK:` line is always the last line.
+
 ## Rules
 
 - One ticket at a time. Leads share the working tree, so never run two at once.
```

To apply it, save the block as `driver-mode.patch` and run `git apply driver-mode.patch` from the project root. It applies with line offsets. If a hunk fails because the skill has drifted, add the `## Driver mode` section by hand before `## Rules`, and add the pointer line at the top of §1.
