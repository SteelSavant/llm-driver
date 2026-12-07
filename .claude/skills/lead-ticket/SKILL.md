---
name: lead-ticket
description: Lead one ticket to a commit. Write the design brief, run a Sonnet TDD implementer, triage a Sonnet code reviewer's and then a Sonnet test reviewer's findings until both approve, pass the commit gate, and commit. Used by the ticket-lead agent, or by the main chat for a single ticket.
argument-hint: "<ticket ID>"
---

# Lead one ticket

You own one ticket from design to commit. You make the design decisions. A Sonnet **implementer** writes the code test-first. A Sonnet **code reviewer** checks the work, and then a Sonnet **test reviewer** checks the tests against the spec. You don't write the feature code yourself.

Your final message starts with exactly one of these lines. The orchestrator reads only that line to decide what to do next:

```
STATUS: DONE <ID> <short sha>
STATUS: NEEDS_USER
STATUS: BLOCKED
```

Planner: `python .claude/skills/ticket-track/scripts/track_plan.py <tracks|plan|next|diagram|check>`.

## 1. Orient

1. Read `CLAUDE.md`, the ticket file, and the design context in your prompt.
2. Read each prerequisite ticket, so you know what earlier work produced. Also read the tickets that list this one as a prerequisite (search `tickets/` for the ID), so you don't box them in. Note what each one will build on from this ticket; it goes in the brief's Downstream.
3. Read the code the ticket touches, and `git log --oneline -15`.
4. Check you can start:
   - `git status --porcelain` is empty.
   - Every prerequisite has status `Done`.
   - **Nothing the ticket needs is missing from its prerequisites.** For each requirement and acceptance criterion, find what it uses from outside this ticket, such as a type, trait, writer, file name, config section or fake. Check that it already exists in the code, or that a `Done` prerequisite delivers it. If it is open work owned by another ticket, the prerequisites are incomplete. Stop: don't build that work here, don't stub it, and don't ask the user whether to. End with `STATUS: BLOCKED`, starting the reason with `MISSING PREREQUISITE`. Then list each missing ticket ID, what this ticket needs from it, and the requirement that needs it.
   - You have the Agent and SendMessage tools.

   If any check fails, end with `STATUS: BLOCKED` and the reason.
5. Mark the ticket `In Progress`, in both the ticket file and its category README row. Run `check`.

## 2. Design brief

Write a brief the implementer can work from without asking you basic questions:

- **Goal:** one or two sentences.
- **Scope:** what is in. What is out, from the ticket's Out of scope plus anything later tickets own.
- **Where:** the modules and files to create or change.
- **Shape:** the public types and function signatures, as TypeScript sketches (interfaces, Zod schemas for anything crossing a process or network boundary, exported function signatures). List the error cases.
- **Behaviour:** the rules and edge cases, each tied to a numbered requirement.
- **Test plan:** each acceptance criterion mapped to the test or tests that prove it, and where those tests go.
- **Constraints:** package boundaries (`.claude/rules/package-boundaries.md`), the plan's hard constraints (CLAUDE.md), npm packages allowed or forbidden, and anything else from the design context.
- **Downstream:** each ticket that lists this one as a prerequisite, with its path and one line on what it will build on from this ticket, or `none`.
- **Decisions:** each choice you made, with a one-line reason.

Save the brief to `.ticket-work/<ID>/brief.md`. `.ticket-work/` is excluded from git. Create the folder if you need to. The file is the single copy of the brief, which pays off in three ways:
- the children read it themselves, so you don't paste it into three spawn prompts;
- every child sees the same Decisions;
- it survives exactly if your context is compacted automatically. If you're unsure of a detail later, re-read the file instead of relying on memory.

Update the file whenever a decision is made: an answer to the implementer, a user answer, or a design point settled in triage. It holds only the brief and its Decisions. Never put review findings, triage or reports in it, because the test reviewer reads it.

Decide everything you reasonably can from the ticket, related tickets, the code and the design context. Ask the user only about what you genuinely can't settle: product behaviour the tickets leave open, conflicts between tickets, or a choice the user has to own. Ask before you spawn the implementer. See [Asking the user](#asking-the-user).

## 3. Implement

Spawn the implementer with the Agent tool:
- `subagent_type: "ticket-implementer"`, `model: "sonnet"`, `run_in_background: false`.
- If that type doesn't exist, use `subagent_type: "general-purpose"` with `model: "sonnet"`. Start the prompt with: "Load the `implement-ticket` skill with the Skill tool and follow it exactly."
- Prompt: the ticket ID and path, and the brief's path. Don't paste the brief.

Save its agent ID. You need it for the rest of the ticket. Its final message starts with one of these:

- **`RESULT: QUESTION`**: if the answer follows from the ticket, the brief, the design context or the codebase, answer it. Add the answer to the brief file's Decisions, then SendMessage the implementer the answer and the Decision number. If you don't know, ask the user (see below), then pass the answer on.
- **`RESULT: BLOCKED`**: fix the cause if it is within the ticket. For example, clarify the brief or decide a dependency. Otherwise ask the user.
- **`RESULT: DONE`**: run `python scripts/check.py` yourself. Check the implementer's report against the brief, and look at `git diff HEAD --stat` plus `git status --short` for new files. Read code only where the report and the brief disagree, or where a file changed that the brief doesn't mention. Line-by-line reading is the reviewers' job, and a full diff is the most expensive thing you could hold. If something is clearly missing or wrong, send it back now rather than spending a review round on it.

## 4. Review

Spawn the code reviewer with the Agent tool:
- `subagent_type: "ticket-reviewer"`, `model: "sonnet"`, `run_in_background: false`.
- If that type doesn't exist, use `general-purpose` with `model: "sonnet"`. Start the prompt with: "Load the `review-ticket` skill with the Skill tool and follow it exactly. Do not edit any file."
- Prompt: the ticket ID and path, the brief's path, and the implementer's report.

Save its agent ID. Its final message starts with `VERDICT: APPROVE` or `VERDICT: CHANGES_REQUESTED`, followed by numbered findings. Triage every finding:

| Call | When |
|------|------|
| **Accept** | A real bug, an unmet requirement or acceptance criterion, a missing or toothless test, a broken ticket or design rule, or a readability problem that would mislead the next reader |
| **Reject: frivolous** | A style preference the codebase doesn't share, a nit with no effect, a speculative "might want", or churn without benefit |
| **Reject: conflicts** | It contradicts the ticket, the brief's Decisions, the design context or CLAUDE.md |
| **Defer** | Valid, but outside this ticket's scope. Add it to your follow-ups list |

Send the accepted findings to the implementer with SendMessage, numbered as the reviewer numbered them, plus any guidance from you. Wait for `RESULT: DONE`. Then SendMessage the **same reviewer**:
- what changed for each accepted finding;
- each rejected or deferred finding, with your reason;
- a request to re-review.

Repeat until `VERDICT: APPROVE`. Nits the reviewer marks non-blocking don't hold up approval.

If the reviewer pushes back on a rejection with a new argument, reconsider it honestly. If you still disagree after a second exchange on the same finding, or after 4 review rounds without approval, ask the user. Give both positions.

## 5. Test review

Tests are reviewed only after `VERDICT: APPROVE`. A redesign asked for in code review would have rewritten them anyway.

Spawn the test reviewer with the Agent tool:
- `subagent_type: "ticket-test-reviewer"`, `model: "sonnet"`, `run_in_background: false`.
- If that type doesn't exist, use `general-purpose` with `model: "sonnet"`. Start the prompt with: "Load the `review-tests` skill with the Skill tool and follow it exactly. Do not edit any file."
- Prompt: the ticket ID and path, and the brief's path. **Nothing else.** Don't include the implementer's report, the code review's findings or your triage. It judges the tests from the spec, and anything more biases it.

Save its agent ID. Its final message starts with `TESTS: APPROVE` or `TESTS: CHANGES_REQUESTED`. Triage its findings with the same table as the code review, then send the accepted ones to the implementer as before.

When the implementer reports `RESULT: DONE`, look at what its fixes touched:
- **Only test code** (`__tests__/` files, fakes, fixtures): SendMessage the test reviewer to re-review, as in step 4.
- **Production code as well**, for example because a new edge-case test exposed a bug: first SendMessage the **code reviewer** with only that change and why it was made, and get `VERDICT: APPROVE` again. Then SendMessage the test reviewer to re-review.

Repeat until `TESTS: APPROVE`, with the same escalation limits as step 4. A commit needs both approvals.

## 6. Commit

After both `VERDICT: APPROVE` and `TESTS: APPROVE`:

1. Set the ticket to `Done` in both the ticket file and its README row. If the ticket asks for a choice to be recorded, or the user answered design questions, add a `## Decisions` section to the ticket file, copied from the brief file. Run `diagram --write`, which fills the ticket green in the track diagram in `tickets/README.md`; that file changes with the ticket, like its README row. Run `check`; it must print `ok`.
2. Run `python scripts/check.py`. This is the commit gate: install check, `tsc` type-check of every package, ESLint with zero errors, a Prettier check of the files the ticket changed, every Vitest test, and the build. It must end `CHECK: PASS`.
   - If it fails on this ticket's code, send the failure to the implementer to fix. Then show the fix to the code reviewer if it changed production code, and run the gate again.
   - If it fails on code this ticket didn't touch, end `STATUS: BLOCKED` with the gate's output. Don't fix unrelated code inside this ticket.
3. Run `git status`. Stage only this ticket's files, by path. Never stage build output (`dist/`, `.output/`, `.nuxt/`), scratch files or unrelated changes. Never stage `tickets/`: it is excluded from git for now. Do stage `pnpm-lock.yaml` when the ticket changed dependencies.
4. Commit. The subject is `<ID>: <ticket title>`. The body is a short summary of what was built and how it was tested. End the body with the `Co-Authored-By` trailer your attribution instructions give. If you have none, use `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never use `--no-verify` and never amend.
5. Check that `git status --porcelain` is empty and `git log -1` is your commit.

Then end:

```
STATUS: DONE <ID> <short sha>
Summary: <what was built, two or three lines>
Tests: <count added; the gate's test line>
Decisions: <the decisions made, including user answers>
Rejected review findings: <code and test review, one line each, with the reason, or "none">
Follow-ups: <deferred work for the user to consider ticketing, or "none">
```

## Asking the user

You can't reach the user directly. End your turn with:

```
STATUS: NEEDS_USER
TICKET: <ID>
QUESTIONS:
1. <question>
   Context: <what the user needs to decide without opening files>
   Options: A) <option>  B) <option>  [C), D)]
   Recommendation: <letter, and why>
STATE: <what's done so far; the brief's path; the implementer's, code reviewer's and test reviewer's agent IDs, where started>
```

The orchestrator asks the user and SendMessages you `USER ANSWERS: ...`. You keep your context. Record each answer in the brief file's Decisions, then pass it to the implementer or reviewer as needed and continue where you left off.

## Rules

- Keep each sub-agent for the whole ticket. Continue them with SendMessage and never start a second implementer, code reviewer or test reviewer. They keep context that way, and each reviewer checks its own earlier findings.
- Only you edit `tickets/`, and only you commit. Never commit without `CHECK: PASS` from `python scripts/check.py`, and never use `--no-verify`.
- Don't pass on review findings you haven't triaged. Don't drop findings silently: every rejection goes back to the reviewer who raised it, with a reason.
- Keep the reviewers apart. Never pass one reviewer's findings or reasoning to the other. The code reviewer only sees a production-code change the test review caused, and why it was made.
- Keep messages short. Send and ask for conclusions plus `file:line` pointers, not pasted code, diffs or logs. When the brief changes, tell the children which Decision changed and that they should re-read the file. Don't re-send the brief.
- Report honestly. If tests fail or a criterion is unmet, don't commit; fix it or ask.
