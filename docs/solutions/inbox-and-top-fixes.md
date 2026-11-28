---
title: A regex allowlist for shell commands must model what the shell does to the string, not what the string looks like
date: 2026-11-28
tags: [approvals, regex, shell-quoting, security, claude-bg, test-fixtures]
stack: [node, fastify, better-sqlite3, nuxt]
files:
  - packages/hub/src/approvals/engine.ts
  - packages/hub/src/approvals/__tests__/default-rules.test.ts
  - packages/hub/src/routes/attention.ts
  - packages/agent/src/bg-reply.ts
  - packages/hub/src/routes/approvals.ts
symptoms:
  - 'safe bash rule auto-approves find -delete'
  - 'quoted or escaped option bypasses approval pattern'
  - 'U+2028 line separator bypasses regex lookahead'
  - 'Reply is only supported for background sessions (422)'
  - 'claude --resume --bg starts a copy of the session'
  - 'reject critic stopped at turn limit'
plan: inbox-and-top-fixes
---

## Symptom

The default `default-safe-bash-approve` rule was rejected by the check critic three times in a row.
Each fix closed the reported command and left a neighbouring one open: first runners such as `node`,
then `find` actions written with quotes or a backslash, then `--output` / `--pre` placed after a
Unicode line separator. Separately, inbox reply returned 422 on the live hub although every test passed.

## Root cause

The rule is a regex over the raw command string, but bash transforms that string before the program
sees it. Three gaps follow from that:

- Quote removal: `'-delete'`, `\-delete` and `-'-output'` reach the program as plain options, so a
  check for the bare token misses them.
- Expansion: brace expansion can assemble an option from pieces that never appear adjacent.
- `.` in a JS regex without the `s` flag stops at `\n`, `\r`, U+2028 and U+2029. A `(?!.*X)` lookahead
  therefore sees nothing after such a character, while a negated character class still accepts it.
  The 422 came from test fixtures that wrote `sessions.kind='agent_view'`; real rows carry that value in
  `sessions.source`, with `kind` set to background or interactive.

## Fix

- `SAFE_BASH_PATTERN` in `engine.ts`: `find` removed entirely (its actions cannot be separated from
  arguments); a leading lookahead requires the whole command to be printable ASCII or tab; option
  checks allow quote and backslash characters between every letter; rg and git arguments may not
  contain a brace; git long-option prefixes are refused because git accepts abbreviations.
- Every pattern ever shipped is kept as a `LEGACY_SAFE_BASH_PATTERN*` literal and listed in
  `upgradeDefaultRules`, so an untouched stored row is replaced at startup and an edited row is kept.
- `isReplyableSession` in `routes/attention.ts` keys on `source` and `attachable`.
- Reply to a background session goes through the attach PTY (`bg-reply.ts`); `claude --resume <id> --bg`
  on 2.1.332 starts a copy of the session and is only the fallback.

## Verify command

`pnpm --filter @chq/hub exec vitest run src/approvals/__tests__/default-rules.test.ts --reporter=dot`

## Pitfalls

- Do not blocklist dangerous arguments of a command; drop the command from the allowlist if any of
  its arguments can write, delete or execute.
- Do not rely on `.` in a security lookahead; restrict the input alphabet first.
- Changing the matcher changes what stored patterns mean. When a default rule changes, add the old
  literal to the upgrade list, and confirm it is byte-identical to what was deployed (`git show <sha>:`).
- A fix to matching semantics can make an old stored pattern more permissive; check legacy rows too.
- Build fixtures from the columns real rows use. Read one production row before writing a fixture
  for a table another component fills.
- Verify CLI assumptions on the target machine before building on them; `--resume --bg` forking was
  a spec assumption that only a devbox run disproved.
- "Remember as rule" must scope to an exact command or path; a tool-wide rule is never created.
- One reject critic cannot author held-out checks for about 30 tasks within its turn limit. Split the
  task list across two critics and tell them to batch checks into single shell calls.
- The blitz commit-guard hook matches the hook-bypass flag text anywhere in a shell command,
  including a heredoc body; describe it in other words when writing reports from the shell.

## Related files

- packages/hub/src/approvals/engine.ts: default rules, legacy literals, startup upgrade
- packages/hub/src/approvals/**tests**/default-rules.test.ts: bypass cases and upgrade tests
- packages/hub/src/routes/attention.ts: reply gate on source and attachable
- packages/agent/src/bg-reply.ts: attach-PTY reply with bracketed paste stripping
- docs/plans/inbox-and-top-fixes/check-report.md: final verdict and open advisories
