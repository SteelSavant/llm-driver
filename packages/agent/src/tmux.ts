/**
 * tmux adapter: discovers panes and builds attach commands. Anything running
 * inside a tmux pane can be shared by attaching another tmux client in a PTY
 * the agent owns. execFile only (never a shell); every lister tolerates "tmux
 * not installed" and "no server running" by returning an empty result.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** The user's own tmux server ('default') and the one claudeHQ owns (`-L chq`). */
export const TMUX_SOCKETS = ['default', 'chq'] as const;
export type TmuxSocket = (typeof TMUX_SOCKETS)[number];

export interface TmuxPane {
  socket: TmuxSocket;
  sessionName: string;
  windowIndex: number;
  paneIndex: number;
  /** tmux pane id, e.g. '%3' */
  paneId: string;
  panePid: number;
  command: string;
  cwd: string;
  active: boolean;
  /** session creation time, epoch milliseconds (0 when unknown) */
  createdAt: number;
}

const PANE_ID_PATTERN = /^%\d+$/;
const LIST_TIMEOUT_MS = 5000;

const PANE_FORMAT = [
  '#{session_name}',
  '#{window_index}',
  '#{pane_index}',
  '#{pane_id}',
  '#{pane_pid}',
  '#{pane_current_command}',
  '#{pane_current_path}',
  '#{pane_active}',
  '#{session_created}',
].join('\t');

function isTmuxSocket(s: string): s is TmuxSocket {
  return (TMUX_SOCKETS as readonly string[]).includes(s);
}

function socketArgs(socket: string): string[] {
  if (!isTmuxSocket(socket)) throw new Error('invalid tmux socket');
  return socket === 'default' ? [] : ['-L', socket];
}

/**
 * Parses `list-panes -F` output (tab-separated). Malformed lines are skipped.
 * @param stdout - raw tmux output
 * @param socket - socket the output came from
 */
export function parseTmuxPanes(stdout: string, socket: TmuxSocket): TmuxPane[] {
  const panes: TmuxPane[] = [];
  for (const line of stdout.split('\n')) {
    if (line.length === 0) continue;
    const f = line.split('\t');
    if (f.length < 9) continue;
    const [sessionName, win, pane, paneId, pid, command, cwd, active, created] = f as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const windowIndex = Number(win);
    const paneIndex = Number(pane);
    const panePid = Number(pid);
    if (!PANE_ID_PATTERN.test(paneId)) continue;
    if (![windowIndex, paneIndex, panePid].every((n) => Number.isInteger(n) && n >= 0)) continue;
    const createdSec = Number(created);
    panes.push({
      socket,
      sessionName,
      windowIndex,
      paneIndex,
      paneId,
      panePid,
      command,
      cwd,
      active: active === '1',
      createdAt: Number.isFinite(createdSec) && createdSec > 0 ? Math.floor(createdSec) * 1000 : 0,
    });
  }
  return panes;
}

function runTmux(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'tmux',
      args,
      { timeout: LIST_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        // tmux missing (ENOENT) or no server running: nothing to list.
        resolve(err ? '' : String(stdout));
      },
    );
  });
}

/**
 * Lists every pane on each tmux socket (`list-panes -a`).
 * @param opts.sockets - sockets to query (default TMUX_SOCKETS)
 * @returns panes; empty when tmux is not installed or no server runs
 */
export async function listTmuxPanes(
  opts: { sockets?: readonly TmuxSocket[] } = {},
): Promise<TmuxPane[]> {
  const all: TmuxPane[] = [];
  for (const socket of opts.sockets ?? TMUX_SOCKETS) {
    const out = await runTmux([...socketArgs(socket), 'list-panes', '-a', '-F', PANE_FORMAT]);
    all.push(...parseTmuxPanes(out, socket));
  }
  return all;
}

/**
 * Deterministic UUID-shaped id for a pane (sha256 of the parts; version nibble 5,
 * variant 8) so a pane keeps its id across syncs.
 */
export function tmuxPaneSessionId(
  machineId: string,
  socket: string,
  paneId: string,
  sessionName: string,
): string {
  const hex = createHash('sha256')
    .update(['tmux', machineId, socket, paneId, sessionName].join('\0'))
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Parent pid of `pid` from /proc/<pid>/stat, or null when unreadable. */
export function readProcPpid(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // comm is parenthesised and may contain spaces/parens: parse after the last ')'.
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number(rest[1]);
    return Number.isInteger(ppid) ? ppid : null;
  } catch {
    return null;
  }
}

/**
 * Finds the pane whose panePid is `pid` or one of its ancestors (max 12 hops).
 * @param readPpid - parent reader, injectable for tests
 */
export function findPaneForPid(
  pid: number,
  panes: readonly TmuxPane[],
  readPpid: (pid: number) => number | null = readProcPpid,
): TmuxPane | null {
  const byPid = new Map<number, TmuxPane>();
  for (const p of panes) byPid.set(p.panePid, p);
  let cur: number | null = pid;
  for (let hop = 0; hop <= 12 && cur !== null && cur > 1; hop++) {
    const hit = byPid.get(cur);
    if (hit) return hit;
    cur = readPpid(cur);
  }
  return null;
}

/**
 * argv that attaches a tmux client to the pane's session AND selects that exact pane.
 *
 * Verified with tmux 3.8 on a throwaway socket (session "a b" with 2 panes/2 windows):
 * `attach-session -t %N` resolves the pane id to its session, and on attach makes the
 * pane's window and the pane itself active (pane %0 became active after being inactive;
 * a pane in another window switched the active window). The session name never reaches
 * argv, so names with spaces or leading '-' are safe.
 * @throws Error on an invalid socket or pane id
 */
export function tmuxAttachCommand(
  pane: Pick<TmuxPane, 'socket' | 'paneId'>,
  opts: { readonly?: boolean; ignoreSize?: boolean } = {},
): {
  command: string;
  args: string[];
} {
  if (!PANE_ID_PATTERN.test(pane.paneId)) throw new Error('invalid tmux pane id');
  // -r implies ignore-size, so never emit both
  const flags = opts.readonly ? ['-r'] : opts.ignoreSize ? ['-f', 'ignore-size'] : [];
  return {
    command: 'tmux',
    args: [...socketArgs(pane.socket), 'attach-session', ...flags, '-t', pane.paneId],
  };
}

const CLIENT_TTY_PATTERN = /^\/dev\/(pts\/\d+|tty\d+)$/;

/**
 * argv that makes a size-neutral client count towards window size again (fit to screen).
 * @throws Error on an invalid socket or client tty
 */
export function tmuxFitCommand(
  socket: string,
  clientTty: string,
): { command: string; args: string[] } {
  if (!CLIENT_TTY_PATTERN.test(clientTty)) throw new Error('invalid tmux client tty');
  return {
    command: 'tmux',
    args: [...socketArgs(socket), 'refresh-client', '-t', clientTty, '-f', '!ignore-size'],
  };
}

/** Parses `list-clients -F '#{client_tty}\t#{client_pid}'` output; malformed lines are skipped. */
export function parseTmuxClients(stdout: string): { tty: string; pid: number }[] {
  const clients: { tty: string; pid: number }[] = [];
  for (const line of stdout.split('\n')) {
    const [tty, pidStr] = line.split('\t');
    const pid = Number(pidStr);
    if (!tty || !CLIENT_TTY_PATTERN.test(tty) || !Number.isInteger(pid) || pid <= 0) continue;
    clients.push({ tty, pid });
  }
  return clients;
}

/**
 * Lists clients attached to the session of `target` (a pane id resolves to its session).
 * Returns [] when tmux is missing or no server runs.
 */
export async function listTmuxClients(
  socket: string,
  target: string,
): Promise<{ tty: string; pid: number }[]> {
  if (!PANE_ID_PATTERN.test(target)) throw new Error('invalid tmux pane id');
  const out = await runTmux([
    ...socketArgs(socket),
    'list-clients',
    '-t',
    target,
    '-F',
    '#{client_tty}\t#{client_pid}',
  ]);
  return parseTmuxClients(out);
}
