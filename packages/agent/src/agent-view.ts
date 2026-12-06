/**
 * Agent-view adapter: the ONLY module in claudeHQ that knows the Claude Code
 * "agent view" CLI (`claude agents`, `claude --bg`, `claude stop`).
 *
 * A live terminal and input go through a PTY running `claude attach <id>`
 * (T-010). A follow-up to a background session that is not attached is sent
 * with `claude --resume <id> --bg -- <text>` (see sendFollowUp).
 */
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { childEnv } from './child-env.js';

export const agentSessionSchema = z
  .object({
    pid: z.number().int().optional(),
    cwd: z.string(),
    kind: z.string(),
    startedAt: z.number(), // epoch milliseconds
    sessionId: z.string().uuid(),
    name: z.string().optional(),
    // Background sessions report `state` (done/blocked/failed/stopped/...) and
    // often no `status`; interactive sessions report `status` and no `state`.
    state: z.string().nullish(),
    // A session that was just started reports `status: null` (Claude Code 2.1.332).
    status: z
      .string()
      .nullish()
      .transform((v) => v ?? 'starting'),
  })
  .passthrough();

export type AgentViewSession = z.infer<typeof agentSessionSchema>;

export class AgentViewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentViewError';
  }
}

interface BaseOpts {
  claudeBinary?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BUFFER = 4 * 1024 * 1024;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

function run(
  binary: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        env: childEnv(process.env, opts.env),
      },
      (err, stdout) => {
        if (err) {
          const killed = (err as NodeJS.ErrnoException & { killed?: boolean }).killed;
          reject(
            new AgentViewError(
              killed
                ? `claude ${args[0]} timed out`
                : `claude ${args[0]} failed: ${err.message.split('\n')[0]}`,
            ),
          );
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

/**
 * Lists agent-view sessions via `claude agents --json`.
 * Invalid entries are skipped (reported via `onSkipped`) so one bad entry never hides the rest.
 * @throws AgentViewError on non-zero exit, timeout, or non-array/invalid JSON output
 */
export async function listAgentSessions(
  opts: BaseOpts & {
    all?: boolean;
    cwd?: string;
    timeoutMs?: number;
    onSkipped?: (count: number) => void;
  } = {},
): Promise<AgentViewSession[]> {
  const args = [
    'agents',
    '--json',
    ...(opts.all ? ['--all'] : []),
    ...(opts.cwd ? ['--cwd', opts.cwd] : []),
  ];
  const stdout = await run(opts.claudeBinary ?? 'claude', args, { timeoutMs: opts.timeoutMs });
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new AgentViewError('claude agents returned invalid JSON');
  }
  if (!Array.isArray(parsed)) throw new AgentViewError('claude agents returned non-array JSON');
  const sessions: AgentViewSession[] = [];
  let skipped = 0;
  for (const item of parsed) {
    const r = agentSessionSchema.safeParse(item);
    if (r.success) sessions.push(r.data);
    else skipped++;
  }
  if (skipped > 0) opts.onSkipped?.(skipped);
  return sessions;
}

const startSchema = z.object({
  prompt: z.string().trim().min(1),
  cwd: z
    .string()
    .refine((p) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p), 'cwd must be absolute'),
});

/**
 * Starts a background session (`claude --bg -- <prompt>` run in `cwd`).
 * `--` stops option parsing, so a prompt starting with `-` is never read as a claude flag.
 * The new session id is found by diffing the session list before/after; undefined if not determinable.
 * @throws AgentViewError on CLI failure; ZodError on invalid prompt/cwd
 */
export async function startBackgroundSession(
  opts: BaseOpts & {
    prompt: string;
    cwd: string;
    extraArgs?: string[];
    env?: Record<string, string>;
  },
): Promise<{ sessionId?: string; name?: string }> {
  const { prompt, cwd } = startSchema.parse(opts);
  const claudeBinary = opts.claudeBinary ?? 'claude';
  const before = await listAgentSessions({ claudeBinary, all: true, cwd }).catch(() => null);
  const stdout = await run(claudeBinary, ['--bg', ...(opts.extraArgs ?? []), '--', prompt], {
    cwd,
    env: opts.env,
  });
  // `claude --bg` prints `backgrounded · <short id>` (first 8 hex chars of the session id).
  const shortId = stdout.match(/backgrounded\s+\S+\s+([0-9a-f]{8})\b/i)?.[1]?.toLowerCase();
  const after = await listAgentSessions({ claudeBinary, all: true, cwd }).catch(() => []);
  if (shortId) {
    const byShort = after.filter((s) => s.sessionId.toLowerCase().startsWith(shortId));
    if (byShort.length === 1) return { sessionId: byShort[0]!.sessionId, name: byShort[0]!.name };
  }
  if (!before) return {};
  const known = new Set(before.map((s) => s.sessionId));
  const fresh = after.filter((s) => !known.has(s.sessionId));
  if (fresh.length !== 1) return {};
  return { sessionId: fresh[0]!.sessionId, name: fresh[0]!.name };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The id form `claude stop|attach|logs` accept. Claude Code 2.1.332 matches the
 * 8-char short id (or a name) and rejects the full session UUID.
 * @returns the short id for a UUID, otherwise the input unchanged
 */
export function cliSessionRef(id: string): string {
  return UUID_PATTERN.test(id) ? id.slice(0, 8).toLowerCase() : id;
}

/**
 * Agent-view `state` values that mean the session is gone for good. A `done`
 * session has only finished its turn: `claude attach <short-id>` resumes it.
 */
const TERMINAL_STATES = new Set(['failed', 'stopped']);

/** True when an agent-view session can no longer be resumed (`state` failed/stopped). */
export function isEndedAgentSession(s: AgentViewSession): boolean {
  return typeof s.state === 'string' && TERMINAL_STATES.has(s.state);
}

/**
 * Status label for a listed session:
 * - `done` with a live process (`pid`) → `idle`; without one → `dormant`
 *   (both attachable: attach restarts a dormant session).
 * - any other `state` (blocked, working, ...) → that state.
 * - no `state` (interactive sessions) → `status` (`starting` when unreported).
 */
export function agentDisplayStatus(s: AgentViewSession): string {
  if (typeof s.state === 'string' && s.state.length > 0) {
    if (s.state === 'done') return s.pid === undefined ? 'dormant' : 'idle';
    return s.state;
  }
  return s.status;
}

/**
 * Stops a session by id or name (`claude stop <id>`).
 * @throws AgentViewError on invalid id or CLI failure
 */
export async function stopAgentSession(
  id: string,
  opts: BaseOpts & { timeoutMs?: number } = {},
): Promise<void> {
  if (!ID_PATTERN.test(id)) throw new AgentViewError('invalid session id');
  await run(opts.claudeBinary ?? 'claude', ['stop', cliSessionRef(id)], {
    timeoutMs: opts.timeoutMs,
  });
}

const MAX_FOLLOW_UP_BYTES = 64 * 1024;

/**
 * Sends a follow-up prompt to a background session: `claude --resume <id> --bg -- <text>`
 * (execFile, no shell; `--` stops option parsing so text can never be read as a flag).
 *
 * Observed on devbox, Claude Code 2.1.332 (2026-11-28): the command exits 0 and
 * prints `backgrounded · <short id>`. It continues the session under its own id only
 * when the session is not running and the full lowercase UUID is passed. A short id
 * prints `note: started a copy of that conversation as <short id>.`; a session whose
 * process is still alive (state `done` with a pid) prints `note: session <short> is
 * already running in the background, so this started a copy as <short id>.` and forks
 * a new session. The fork id is only a short id; it is resolved to a full UUID via
 * `claude agents --json --all`.
 * @returns forkedSessionId when the CLI forked a copy (undefined when it continued the same session)
 * @throws AgentViewError on invalid id/text or CLI failure
 */
export async function sendFollowUp(
  sessionId: string,
  text: string,
  opts: BaseOpts & { cwd?: string; timeoutMs?: number } = {},
): Promise<{ forkedSessionId?: string }> {
  if (sessionId.startsWith('-') || !ID_PATTERN.test(sessionId))
    throw new AgentViewError('invalid session id');
  if (text.length === 0) throw new AgentViewError('empty follow-up text');
  if (Buffer.byteLength(text, 'utf8') > MAX_FOLLOW_UP_BYTES)
    throw new AgentViewError('follow-up text exceeds 64 KiB');
  const claudeBinary = opts.claudeBinary ?? 'claude';
  const stdout = await run(claudeBinary, ['--resume', sessionId, '--bg', '--', text], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs,
  });
  const note = stdout.match(/started a copy[^\n]*?\bas ([0-9a-f]{8})\b/i);
  if (!note) return {};
  const shortId = note[1]!.toLowerCase();
  const all = await listAgentSessions({ claudeBinary, all: true, cwd: opts.cwd }).catch(() => []);
  const match = all.filter((s) => s.sessionId.toLowerCase().startsWith(shortId));
  if (match.length !== 1)
    throw new AgentViewError(
      `follow-up forked a copy (${shortId}) but its id could not be resolved`,
    );
  return { forkedSessionId: match[0]!.sessionId };
}
