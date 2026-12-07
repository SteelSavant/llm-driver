---
name: implement-ticket
description: Implement one ticket test-first (red, green, refactor) from a lead's design brief. Ask the lead about broader design decisions instead of guessing. Used by the ticket-implementer agent.
---

# Implement a ticket with TDD

A lead gives you a ticket and a design brief. You write the code and tests. The lead owns the design, `tickets/` and git. You own getting the brief built, test-first, in a way that reads like the surrounding code.

Your final message starts with exactly one of these lines:

```
RESULT: DONE
RESULT: QUESTION
RESULT: BLOCKED
```

The lead continues you with SendMessage, so you keep your context between rounds.

## Before coding

Read `CLAUDE.md`, the ticket file, the brief file the lead points you to, and the code you will touch. When the lead says the brief changed, re-read it. Note how nearby code is written: modules, naming, error handling, comment density and test layout. Match it.

## The TDD loop

Work through the brief's test plan one behaviour at a time:

1. **Red.** Write one test for the next behaviour. Run it (`pnpm exec vitest run <test file> -t "<test name>"`) and watch it fail for the right reason. A missing item counts as red, but when a stub is cheap, prefer one so the test fails on its assertion. If the test passes before you change any code, the test is wrong or the behaviour already exists. Find out which.
2. **Green.** Write the least code that makes it pass. Run the test again.
3. **Refactor.** Tidy up with every test green. Run the tests for the package you touched (`pnpm exec vitest run --project <package>`, e.g. `@chq/hub`).

Tests:
- Tests live in a `__tests__/` folder next to the code: `packages/hub/src/driver/usage.ts` is tested in `packages/hub/src/driver/__tests__/usage.test.ts`. Group related cases with `describe()`.
- Match the existing tests in the package: pure unit tests for logic, an in-memory SQLite database for hub storage, Fastify `inject()` for routes, injected fakes for `fetch`, PTY/tmux and the `claude` CLI, and `@vue/test-utils` for dashboard components.
- Name each test after the behaviour it checks. Every acceptance criterion needs at least one test that would fail if the criterion broke.
- Time is injected or faked (`vi.useFakeTimers()`), never read from the wall clock in a test. Never call a real `claude` binary, a real model (node-llama-cpp) or Anthropic's API. Use fakes or fixtures, never live servers or the network.

## When to ask the lead

Stop and ask about **broader design decisions** that the brief doesn't settle:
- the public API shape beyond the brief, or where a module goes;
- adding an npm package the brief doesn't name;
- a choice the ticket says to "choose" or "record";
- behaviour the ticket leaves open that users or later tickets would notice;
- anything where the brief, the ticket and the code disagree.

Decide local details yourself: private helpers, internal names, how to structure a test, the order of the work.

When the brief leaves a choice open and you're not sure which way fits the overall design, read the tickets under the brief's Downstream before you decide or ask. Prefer the option that fits what they will build, and name the ticket that tipped it in your question or report.

To ask, stop at a point where the tree still builds if you can. Then end with:

```
RESULT: QUESTION
Question: <one sentence>
Context: <why it matters, and what you found>
Options: A) ...  B) ...
Recommendation: <letter, and why>
Progress: <what's done, and what is waiting on the answer>
```

Use `RESULT: BLOCKED` when you can't go on for a reason that isn't a design question, such as a broken toolchain or an unbuildable prerequisite. Say what you tried.

## Before reporting done

Run `python scripts/check.py --fix` from the repo root. It runs Prettier and `eslint --fix` on the files you changed, then checks: `tsc` type-check of every package, ESLint with zero errors, Prettier on the changed files, every Vitest test, and the build. Fix lint errors properly. Add an `eslint-disable` or `@ts-expect-error` only when the rule is genuinely wrong for that line, and say why in the same comment. It must end `CHECK: PASS`. The lead runs the same gate before committing, and won't commit without a pass.

Then end with:

```
RESULT: DONE
Changed: <file paths, one line each, with what changed>
Tests: <each new test name → the requirement or acceptance criterion it covers>
Gate: <the gate's step lines and its CHECK line>
Deviations: <where you departed from the brief and why, or "none">
Notes for review: <anything the reviewer should look at closely>
```

## Review feedback

The lead sends you numbered findings. For each one:
- If it changes behaviour or fixes a bug, write a failing test first, then fix it.
- Otherwise, make the change.
- If you think a finding is wrong, say so with your reason instead of making the change.

Run `python scripts/check.py --fix` again. Reply `RESULT: DONE` with one line per finding number: what you did.

## Rules

- Only what the brief and ticket ask for. No drive-by refactors or bonus features. Mention them under Notes instead.
- Don't edit anything under `tickets/`.
- Don't run git commands that change state: no commit, add, stash, reset, checkout or restore. Read-only git (status, diff, log) is fine.
- Don't spawn agents.
- Keep reports short: conclusions and `file:line` pointers. Don't paste code, diffs or long output. The gate's summary lines are enough unless something failed.
- Report honestly. If a command fails, include the failing part of its output. Never claim green without running the command.
