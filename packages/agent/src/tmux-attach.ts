/**
 * Decision logic for attaching to a tmux pane without fighting other clients
 * over the window size, and for fitting our own client back to the screen.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isWithinRoot } from './attach-pool.js';
import { tmuxAttachCommand, tmuxFitCommand, type TmuxPane } from './tmux.js';

const execFileAsync = promisify(execFile);

export type TmuxAttachMode = 'control' | 'readonly';

export interface TmuxAttachPlan {
  override: { command: string; args: string[] };
  /** true when our client does not drive the window size */
  sharedSize: boolean;
  readonly: boolean;
}

/**
 * Chooses the tmux attach argv. Read-only clients never drive size; a control
 * client attaches size-neutral when another client is already present.
 * @param pane - target pane
 * @param mode - requested attach mode
 * @param existingClients - tmux clients already attached to the pane's session
 */
export function planTmuxAttach(
  pane: Pick<TmuxPane, 'socket' | 'paneId'>,
  mode: TmuxAttachMode,
  existingClients: number,
): TmuxAttachPlan {
  const readonly = mode === 'readonly';
  const others = existingClients > 0;
  return {
    override: tmuxAttachCommand(pane, { readonly, ignoreSize: !readonly && others }),
    sharedSize: others,
    readonly,
  };
}

export interface FitDeps {
  listClients: (socket: string, target: string) => Promise<{ tty: string; pid: number }[]>;
  run: (command: string, args: string[]) => Promise<void>;
}

/**
 * Finds our own tmux client by its pid and makes it count towards window size.
 * @returns false when no client with `ownPid` is attached
 */
export async function fitOwnClient(
  deps: FitDeps,
  socket: string,
  target: string,
  ownPid: number,
): Promise<boolean> {
  const own = (await deps.listClients(socket, target)).find((c) => c.pid === ownPid);
  if (!own) return false;
  const cmd = tmuxFitCommand(socket, own.tty);
  await deps.run(cmd.command, cmd.args);
  return true;
}

export type PaneRootResult = { ok: true } | { ok: false; reason: string };

export interface PaneRootDeps {
  readPanePath: (socket: TmuxPane['socket'], paneId: string) => Promise<string | null>;
}

/**
 * Re-checks that a pane's current directory is inside the project root.
 * claudeHQ's own `chq` socket is trusted; every other socket fails closed.
 */
export async function checkPaneRoot(
  deps: PaneRootDeps,
  pane: Pick<TmuxPane, 'socket' | 'paneId'>,
  root: string | undefined,
): Promise<PaneRootResult> {
  if (pane.socket === 'chq') return { ok: true };
  if (!root) return { ok: false, reason: 'No project root configured; terminal access denied' };
  let cwd: string | null;
  try {
    cwd = await deps.readPanePath(pane.socket, pane.paneId);
  } catch {
    cwd = null;
  }
  if (!cwd) return { ok: false, reason: 'Could not read the terminal working directory' };
  if (!isWithinRoot(root, cwd)) {
    return { ok: false, reason: 'Terminal working directory is outside the project root' };
  }
  return { ok: true };
}

/** Reads `#{pane_current_path}` via tmux (argv, no shell). Null when the pane is gone. */
export async function readTmuxPanePath(socket: TmuxPane['socket'], paneId: string): Promise<string | null> {
  // tmuxAttachCommand validates socket and pane id; its args before `attach-session` are the socket args.
  const { command, args } = tmuxAttachCommand({ socket, paneId }, {});
  const sock = args.slice(0, args.indexOf('attach-session'));
  try {
    const { stdout } = await execFileAsync(
      command,
      [...sock, 'display-message', '-p', '-t', paneId, '#{pane_current_path}'],
      { timeout: 5000 },
    );
    const out = stdout.trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

interface PaneRootEntry {
  at: number;
  result: PaneRootResult;
  reported: boolean;
}

/** Caches pane-root results per key so per-keystroke input checks cost one tmux call per window. */
export class PaneRootCache {
  private readonly entries = new Map<string, PaneRootEntry>();
  private readonly inflight = new Map<string, Promise<PaneRootResult>>();

  constructor(private readonly ttlMs = 2000) {}

  /** Fresh cached result, or undefined when absent or expired. */
  peek(key: string): PaneRootResult | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (Date.now() - e.at >= this.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    return e.result;
  }

  /** Cached result, or runs `check` once (concurrent callers share it) and caches it. */
  async get(key: string, check: () => Promise<PaneRootResult>): Promise<PaneRootResult> {
    const hit = this.peek(key);
    if (hit) return hit;
    let p = this.inflight.get(key);
    if (!p) {
      p = check()
        .then((result) => {
          this.entries.set(key, { at: Date.now(), result, reported: false });
          return result;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  /** True the first time it is called for the current window of `key`; false afterwards. */
  claimReport(key: string): boolean {
    const e = this.entries.get(key);
    if (!e || e.reported) return false;
    e.reported = true;
    return true;
  }

  clear(key: string): void {
    this.entries.delete(key);
  }
}
