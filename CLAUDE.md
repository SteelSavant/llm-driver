# CLAUDE.md

Instructions for Claude working in this repo.

llm-driver is a fork of [claudeHQ](https://github.com/lasswellt/claudeHQ) (remote `upstream`). It adds a **driver** that runs the `ticket-track` skill across several projects unattended: it holds chats that need the user, waits out usage limits, and stops before the weekly limit. A local LLM advises it, but can only ever produce validated ticket-track commands and fixed verdicts.

## Read first

- [docs/llm-driver/plan.md](docs/llm-driver/plan.md): **what we're building** and why. It covers the topology, the driver state machine, outcome classification, question triage, the usage gate, the danger review, the advisor and the dashboard.
- [docs/llm-driver/services.md](docs/llm-driver/services.md): the three services (hub, agent, advisor), which packages each is built from, where each runs, and how each is built and deployed.
- [docs/claude-hq-architecture.md](docs/claude-hq-architecture.md): how the inherited claudeHQ code is built (Hub, Agent, Dashboard, WebSocket protocol, database).
- `.claude/rules/*.md`: code rules scoped to paths, for example package boundaries, strict TypeScript, Fastify, SQLite and Nuxt patterns. They load automatically for the files they cover. Follow them.

If a ticket and these docs disagree, stop and ask; don't pick one silently. If a decision changes the plan, update `docs/llm-driver/plan.md` in the same change.

**Inherited process:** `docs/roadmap/`, `docs/plans/`, `docs/_research/` and the sprint skills (`sprint`, `sprint-plan`, `sprint-dev`, `sprint-review`, `implement`, `review`, `ask`, `phase-plan`) are claudeHQ's own planning history. They're useful background on how the code got here, but they aren't our plan. Plan work only as tickets (see [Tickets](#tickets)).

## Hard constraints

These come from the user. Never trade them away inside a ticket; ask instead.

1. **Subscription only.** Nothing may request extra tokens, overage, credits or API-key usage. No code path may set an API key for `claude`, enable overage, or send `/extra-usage`, `/upgrade` or `/login`. Any sign of overage stops the driver.
2. **The LLM is an advisor.** It runs in-process in the advisor daemon (node-llama-cpp) on each GPU machine. No general-purpose LLM interface, such as an Ollama server, is exposed anywhere, not even on localhost. The daemon connects out to the hub and opens no port. Its output is grammar-constrained to schemas whose enums are built from real data, validated by the daemon and re-validated by the hub. The hub builds every command itself. Nothing the LLM writes is ever executed or typed into a session.
3. **Fail safe.** When the driver can't classify something, it holds the session for the user. It never guesses "done". Question triage starts in shadow mode.
4. **Several sandboxes, one pool.** Sessions run on LAN sandboxes through claudeHQ agents; llm-driver's own tracks run on the Arch box, where this repo is developed. The hub runs on the user's home server, which is neither the Arch box nor a sandbox. Every sandbox shares one subscription, so concurrency is capped globally.
5. **Keep inherited features, switched off.** The GitHub app, jobs, workforce and scheduler stay in the code, disabled by claudeHQ's feature flags. Don't delete them. The only removals are the USD-cost and API-key paths (constraint 1).

## Commands

Run from the repo root. Node and pnpm come from mise (`mise.toml`).

| Command | What it does |
|---------|--------------|
| `pnpm install` | Install dependencies |
| `pnpm exec vitest run <file> -t "<name>"` | Run one test |
| `pnpm exec vitest run --project @chq/hub` | Run one package's tests (`@chq/agent`, `@chq/shared`, `@chq/dashboard`) |
| `pnpm type-check` / `pnpm lint` / `pnpm build` | Type-check, lint and build every package (turbo) |
| `python scripts/check.py` | **Commit gate:** install check, Prettier on changed files, type-check, ESLint with zero errors, every test, build. Must end `CHECK: PASS` |
| `python scripts/check.py --fix` | Run Prettier and `eslint --fix` on changed files first, then the gate |
| `python .claude/skills/ticket-track/scripts/track_plan.py check` | Validate the ticket graph. Must print `ok` |

## Code rules

- **Packages:** `agent`, `hub`, `dashboard` and `advisor` each depend only on `shared`. Types that cross a package, and every WebSocket/HTTP payload, live in `packages/shared` as Zod schemas. See `.claude/rules/package-boundaries.md`.
- **Services:** the hub, the agent and the advisor are built and deployed separately (see [services.md](docs/llm-driver/services.md)). Build one with `pnpm build:hub`, `pnpm build:agent` or `pnpm build:advisor`. ESLint enforces the package boundaries (`eslint.boundaries.js`), and the advisor imports only `@chq/shared/advisor`.
- **New driver code** lives in `packages/hub/src/driver/` (state, loop, classification, triage, usage gate, advisor, MCP). Agent-side additions go in `packages/agent/src/`. The advisor daemon, its model runner and its prompt builders go in `packages/advisor/src/`; advisor kinds (input and output schemas) and their validators go in `packages/shared`. Dashboard additions go in `packages/dashboard/app/`.
- **Validate inbound data:** `.parse()` every hook payload, request body and WebSocket message with its Zod schema before using it. That includes everything that comes back from the LLM.
- **Time:** logic that depends on time (resume times, watchdogs, thresholds) takes `now` or a clock as a parameter, so tests can fix it. Tests use injected time or `vi.useFakeTimers()`.
- **External processes** (`claude`, `tmux`, `git`, the model runner, `fetch`) sit behind injectable functions. Tests never call the real ones.
- **SQLite:** prepared statements only, and migrations go in `packages/hub/src/migrations/NNN_name.sql`. Never edit an inherited migration.
- **Logging:** pino, never `console.log`.
- **Tests** live in a `__tests__/` folder next to the code. No network, no wall clock, no real `claude` or model.
- **Upstream merges:** keep inherited files close to upstream. Don't reformat or rename code you aren't changing, and prefer new files over large edits to inherited ones.

## Glossary

Use these terms in code, tickets and commits.

| Term | Meaning |
|------|---------|
| Hub / Agent / Dashboard / Machine | As in claudeHQ. The Hub is the central server. An Agent is the daemon on a Machine (a sandbox). The Dashboard is the web UI. |
| Driver | The hub module that decides what runs next and reacts to session outcomes |
| Project | An entry in `config/projects.yaml`: a repo with the ticket-track skill, on one Machine, with a priority |
| Driver state | Global: `RUNNING`, `WAITING_RESET`, `STOPPED` (reasons: `weekly_limit`, `overage`, `manual`) |
| Project state | `IDLE`, `ACTIVE`, `HELD`, `EXHAUSTED` |
| Held item | A parked session plus its hold reason: `question`, `danger`, `review`, `blocked`, `preflight`, `permission`, `stalled` |
| Outcome classification | Mapping hook events (Stop, StopFailure, PreToolUse, Notification) to a driver transition |
| Question triage | Classifying an `AskUserQuestion` into the triage enum (`next_track_offer`, `followup_ticketing`, `dirty_tree`, `missing_prereq_fix`, `design_question`, `other`) |
| Shadow mode | Triage records its verdict but still holds everything, so the user can check it |
| Usage gate | Watches the `five_hour` and `seven_day` windows. It stops at the weekly threshold (default 80%) and resumes at reset + 5 minutes |
| Advisor | The local LLM behind constrained schemas: the advisor daemon (`packages/advisor`) on a GPU machine runs the model in-process and connects out to the hub, which may have several connected and uses the highest priority |
| Advisor query | A review or triage request waiting for an advisor. It is retried when one connects, and the user can answer it in the advisor's place |
| Danger review | The hard policy on tool calls, plus the advisor's ok/hold verdict on a finished track |

## Tickets

Work is planned as tickets under `tickets/` and run with the `ticket-track` skill. Write or change tickets with the `write-tickets` skill; it ends every batch by revising the tracks. Those skills, and the `lead-ticket`, `implement-ticket`, `review-ticket` and `review-tests` skills, depend on the format below. `track_plan.py` parses it, so follow it exactly.

**Tickets are local for now.** `tickets/` and `.ticket-work/` are listed in `.git/info/exclude`, so git never sees them. Never stage them and never force-add them. Skip any step that commits ticket files. Ticket changes are saved on disk only. A ticket commit still commits the code; only its status change stays local.

### Layout

```
tickets/
  README.md                 overview + the tracks table
  <category>/
    README.md               the category's ticket table
    <ID>.md                 one file per ticket
```

Categories and ID prefixes:

| Folder | Prefix | Covers |
|--------|--------|--------|
| `tooling` | `TOOL-` | Commit gate, ticket flow, repo setup, inherited Claude config |
| `subscription` | `SUB-` | Subscription-only guarantees: removing paid and USD paths, locking down the child environment, detecting overage |
| `driver` | `DRV-` | `packages/hub/src/driver/`: registry, state machine, outcome classification, question triage, usage gate, danger review, loop |
| `advisor` | `ADV-` | The advisor daemon, the hub's broker and waiting queries, constrained schemas and validation, the MCP tool |
| `agent` | `AGT-` | `packages/agent/`: hook install, the statusline usage reporter, session launch, preflight, sending replies |
| `dashboard` | `UI-` | `packages/dashboard/`: driver bar, Held view, transcript viewer, projects page, follow-ups, triage review |
| `ops` | `OPS-` | Real machines: the advisor on the Arch box, the hub behind nginx, sandbox install, the testbed project, end-to-end runs |

IDs are the prefix plus three digits (`DRV-001`). They're never reused, even after a ticket is marked `Won't Do`.

### Category README

```markdown
# Driver

The hub's driver module in `packages/hub/src/driver/`.

| Ticket | Description | Status | Prerequisites |
|--------|-------------|--------|---------------|
| [DRV-001](DRV-001.md) | Project registry | Open | TOOL-001 |
| [DRV-002](DRV-002.md) | Driver and project state | Open | DRV-001 |
```

- The first cell must be the link `[ID](ID.md)`.
- The Prerequisites cell lists ticket IDs separated by commas, or `none`.

### Ticket file

```markdown
# DRV-002: Driver and project state

**Status:** Open
**Prerequisites:** DRV-001

## Summary
One paragraph: what this delivers and why.

## Requirements
1. Numbered, testable statements. Use glossary terms.
2. ...

## Acceptance criteria
- Each criterion is observable and maps to at least one test.

## Out of scope
- What a reader might expect here but that belongs elsewhere, naming the owning ticket if one exists.

## Related
- DRV-005: why it's context, not a dependency.
```

- `**Status:**` and `**Prerequisites:**` must each be on their own line, and must match the README row exactly.
- **Statuses:** `Open`, `In Progress`, `Blocked`, `Done`, `Won't Do`. Done and Won't Do are closed.
- The lead adds a `## Decisions` section when it completes the ticket, if decisions were made.
- **OPS tickets** need real machines and the user's hands. Their acceptance criteria are manual checks, written as steps the user runs, and the lead asks the user (`NEEDS_USER`) to confirm them instead of writing tests.

### Tracks

`tickets/README.md` groups tickets into tracks: ordered chains that the `ticket-track` skill works through one at a time.

```markdown
| Track | Tickets |
|-------|---------|
| 1. Foundation | [TOOL-001](tooling/TOOL-001.md) → [DRV-001](driver/DRV-001.md) |
| 2a. Usage gate | [DRV-005](driver/DRV-005.md) → [DRV-006](driver/DRV-006.md) |
```

- The first cell is `<number>[letter]. <Name>`.
- Each ticket on a track must list the ticket before it as a prerequisite.
- Every open ticket is on exactly one track.
- Say in the README which track is the critical path.
- The README shows the tracks as a Mermaid diagram, with Done tickets filled green. `track_plan.py diagram --write` generates it; never edit it by hand. `check` fails while it is stale, so run `diagram --write` after any change to a ticket's status or to the tracks.

### Prerequisites must be complete

The planner decides readiness from the Prerequisites column alone, so a missing prerequisite makes a ticket look ready when it isn't.

- For every requirement, find what the ticket uses from outside itself: a schema, a table, a hook route, a module, a package. It must either exist in the code already or be delivered by a ticket listed as a prerequisite, directly or transitively.
- A ticket's body may mention another open ticket only in one of these ways:
  - it's a prerequisite;
  - it depends on this ticket;
  - it's under `## Out of scope`;
  - it's listed under `## Related`, with why it isn't needed.
- No cycles.
- After any change to tickets, run `python .claude/skills/ticket-track/scripts/track_plan.py check`. It must print `ok`.
- When two tickets could both own a shared type or behaviour, ask the user which one owns it. Don't let one ticket absorb another's work.

## Git

- Remotes: `origin` is the user's fork (github.com/SteelSavant/llm-driver), and `upstream` is claudeHQ. Never push to `upstream`.
- Ticket commits: the subject is `<ID>: <ticket title>`. The body summarizes what was built and how it was tested.
- Ticket-graph fixes: the subject is `Tickets: <summary>`. While tickets are local, there's usually nothing to commit.
- Never use `--no-verify`, never amend, never push unless asked.
- `track/<key>-<name>` branches come from the `ticket-track` skill.
