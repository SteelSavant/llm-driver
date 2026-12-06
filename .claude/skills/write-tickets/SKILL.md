---
name: write-tickets
description: Write a batch of tickets, one or many, or change existing ones (scope, prerequisites, ownership). Places each ticket, keeps prerequisites complete, asks the user about ownership, then revises every track in tickets/README.md for the batch and validates the graph. Use whenever tickets are created or their scope or prerequisites change, including ticketing a lead's follow-ups and graph fixes during a ticket track.
argument-hint: "<what the tickets should cover>"
---

# Write tickets

You write or change tickets under `tickets/`. The format, the categories and the prerequisite rules are in the "Tickets" section of `CLAUDE.md`. Follow it exactly, because `track_plan.py` parses it. This skill adds the workflow around it. Above all, a batch isn't finished until the tracks have been revised for it.

Planner, run from the repo root:

```
python .claude/skills/ticket-track/scripts/track_plan.py <tracks|plan|diagram|check>
```

## 1. Understand the request

1. Read the plan (`docs/llm-driver/plan.md`) and the parts of `docs/claude-hq-architecture.md` and the code the tickets touch. Use the terms in CLAUDE.md's glossary.
2. Read the existing tickets the new work overlaps: grep `tickets/` for the types, providers, packages and behaviours involved.
3. If an existing ticket already owns part of the work, or two tickets could own a shared type or behaviour, ask the user who owns it. Give your recommendation first. Never let a ticket quietly absorb another's work.

## 2. Write the batch

For each new ticket:

1. Pick the category by where most of the code lives. Take the next unused ID for that prefix; IDs are never reused.
2. Write `<category>/<ID>.md` in the format from `CLAUDE.md`. Keep requirements numbered and testable, give acceptance criteria that map to tests, and name the owning ticket for everything under `## Out of scope`.
3. Add its row to the category README. Status and Prerequisites must match the file exactly.
4. Prerequisites: for every requirement, find what the ticket uses from outside itself, and list the ticket that delivers it. An open ticket it mentions must be a prerequisite, a dependent, under `## Out of scope`, or under `## Related` with why it isn't needed.

Then go through the tickets the batch affects:

- **Dependents:** a ticket that will use what the batch delivers gets the new ticket as a prerequisite, in both its file and its README row.
- **Moved work:** when the user decides a new ticket takes over part of an existing one, remove it from the old ticket and point to the new one.
- **Docs:** if the batch changes the product or the architecture, update `docs/llm-driver/plan.md` or `CLAUDE.md` in the same change.

## 3. Revise the tracks

Do this every time a batch is written, even a batch of one ticket and even when it only changes prerequisites. The `ticket-track` skill only runs tickets that are on a track, in track order.

1. **Place every new open ticket on exactly one track** in `tickets/README.md`:
   - **Append** it to the track whose work it continues, if it lists that track's last ticket as a prerequisite. Appending to a finished track is fine; it reopens the track.
   - **Insert** it mid-track only if the ticket after it really depends on it. Then add it as that ticket's prerequisite.
   - **Start a new track** when it continues no track. Give it the phase after the latest phase among its prerequisites' tracks, plus the next free letter in that phase.
2. **Recheck every track a changed ticket is on.** Each ticket must list the ticket before it as a prerequisite. If a new prerequisite means a track's order no longer makes sense, reorder it or split it, and say so in your report.
3. **Update the rest of `tickets/README.md`:** the ticket count per category, the phase descriptions for affected tracks, and the critical-path paragraph if the critical path now needs the new tickets. Then run `diagram --write` to redraw the track diagram.
4. Run `check`. It must print `ok`. Besides the rules in `CLAUDE.md`, it fails when an open ticket is on no track or on more than one.
5. Run `tracks` and compare it with the state before the batch. Each new ticket should appear as the next ticket, or later, on the track you meant.

## 4. Commit and report

1. Commit only the files changed for this batch, as `Tickets: <summary>`. Never commit with `--no-verify`, never amend and never push. While `tickets/` is excluded from git (see CLAUDE.md), commit only the non-ticket files the batch changed, such as docs, and skip the commit if there are none.
2. Report to the user:
   - each new ticket: ID, title and prerequisites;
   - which track each one is on, and any track you reordered, split or created;
   - the existing tickets you changed, and why;
   - the decisions you made without asking, so the user can correct them.
