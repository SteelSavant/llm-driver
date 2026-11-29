/**
 * "Restart in claudeHQ": ends a Claude session running in a plain terminal and
 * reopens the same conversation (`claude --resume <id>`) inside a tmux session on
 * the dedicated `-L chq` server, where it can be shared. Every side effect is
 * injectable so the flow is testable without signalling or spawning anything real.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import { isWithinRoot } from './attach-pool.js';
import { findPaneForPid, listTmuxPanes, readProcPpid, type TmuxPane } from './tmux.js';

const log = pino({ name: 'rehost' });

export interface RehostTarget {
  sessionId: string;
  pid?: number;
  cwd: string;
  kind: string;
}

export interface RehostDeps {
  /** Allowed project root; the session cwd must be inside it. */
  projectRoot: string | undefined;
  claudeBinary: string;
  env: NodeJS.ProcessEnv;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  isAlive: (pid: number) => boolean;
  /** `cmdline` (NUL-separated argv) or `cwd` (symlink target) of /proc/<pid>; null when unreadable. */
  readProc: (pid: number, what: 'cmdline' | 'cwd') => string | null;
  /** Runs tmux with argv + env; rejects on a non-zero exit. */
  runTmux: (args: string[], env: NodeJS.ProcessEnv) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  listPanes?: () => Promise<TmuxPane[]>;
  readPpid?: (pid: number) => number | null;
  randomSuffix?: () => string;
  /** tmux config for the chq server; defaults to deploy/tmux/chq.conf of the install, or CHQ_TMUX_CONF. */
  tmuxConfPath?: string;
  fileExists?: (p: string) => boolean;
}

const EXIT_POLL_MS = 250;
const EXIT_TIMEOUT_MS = 15_000;
const APPEAR_TIMEOUT_MS = 5_000;
const STABLE_MS = 2_000;

// Resolves from both src/ and dist/ (install-agent.sh copies the repo, so deploy/ sits beside packages/).
const DEFAULT_TMUX_CONF = fileURLToPath(new URL('../../../deploy/tmux/chq.conf', import.meta.url));

/** Default dependency set bound to the real process table, /proc and tmux. */
export function defaultRehostDeps(opts: {
  projectRoot: string | undefined;
  claudeBinary: string;
}): RehostDeps {
  return {
    projectRoot: opts.projectRoot,
    claudeBinary: opts.claudeBinary,
    env: process.env,
    tmuxConfPath: process.env.CHQ_TMUX_CONF || DEFAULT_TMUX_CONF,
    kill: (pid, signal) => process.kill(pid, signal),
    isAlive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    readProc: (pid, what) => {
      try {
        return what === 'cmdline'
          ? readFileSync(`/proc/${pid}/cmdline`, 'utf8')
          : readlinkSync(`/proc/${pid}/cwd`);
      } catch {
        return null;
      }
    },
    runTmux: (args, env) =>
      new Promise((resolve, reject) => {
        execFile('tmux', args, { env, timeout: 10_000 }, (err, stdout) =>
          err ? reject(err) : resolve(String(stdout)),
        );
      }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

function namesClaude(cmdline: string, claudeBinary: string): boolean {
  const argv = cmdline.split('\0').filter((a) => a.length > 0);
  const wanted = new Set(['claude', path.basename(claudeBinary)]);
  // argv[0] is the binary; a node-launched install has the script in argv[1].
  return argv.slice(0, 2).some((a) => wanted.has(path.basename(a)));
}

/** Environment handed to tmux: no agent token, a fixed TERM. */
function tmuxEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { CHQ_AGENT_TOKEN: _token, ...rest } = env;
  return { ...rest, TERM: 'xterm-256color' };
}

/**
 * Ends the terminal process of an interactive Claude session and reopens the
 * conversation in a claudeHQ-owned tmux session.
 * @param target - the session as listed by `claude agents` (undefined when not listed)
 * @param deps - injectable side effects
 * @throws Error with a user-safe message when a precondition fails or any step fails
 */
export async function rehostSession(
  target: RehostTarget | undefined,
  deps: RehostDeps,
): Promise<void> {
  if (!target) throw new Error('Session is not listed on this machine');
  if (target.kind !== 'interactive') {
    throw new Error('Only sessions running in a plain terminal can be restarted in claudeHQ');
  }
  const pid = target.pid;
  if (pid === undefined || !Number.isInteger(pid) || pid <= 1) {
    throw new Error('The session has no running process to restart');
  }
  const listPanes = deps.listPanes ?? (() => listTmuxPanes());
  const panes = await listPanes();
  if (findPaneForPid(pid, panes, deps.readPpid ?? readProcPpid)) {
    throw new Error('The session already runs inside tmux');
  }
  if (!deps.projectRoot || !isWithinRoot(deps.projectRoot, target.cwd)) {
    throw new Error('The session directory is outside the allowed project root');
  }
  if (!deps.isAlive(pid)) throw new Error('The session process is no longer running');
  const cmdline = deps.readProc(pid, 'cmdline');
  if (cmdline === null || !namesClaude(cmdline, deps.claudeBinary)) {
    throw new Error('The process for this session is not Claude');
  }
  if (deps.readProc(pid, 'cwd') !== target.cwd) {
    throw new Error('The process directory does not match the session directory');
  }

  // End the terminal process: SIGTERM to this pid only; never escalate.
  deps.kill(pid, 'SIGTERM');
  let waited = 0;
  while (deps.isAlive(pid) && waited < EXIT_TIMEOUT_MS) {
    await deps.sleep(EXIT_POLL_MS);
    waited += EXIT_POLL_MS;
  }
  if (deps.isAlive(pid)) {
    throw new Error('The session did not exit; nothing was changed in claudeHQ');
  }

  // Reopen inside the chq tmux server.
  const env = tmuxEnv(deps.env);
  const base = `chq-${target.sessionId.slice(0, 8)}`;
  let name = base;
  const exists = await deps
    .runTmux(['-L', 'chq', 'has-session', '-t', `=${name}`], env)
    .then(() => true)
    .catch(() => false);
  if (exists) name = `${base}-${(deps.randomSuffix ?? (() => randomBytes(2).toString('hex')))()}`;
  // `-f` only applies when the server starts; an already-running server gets the file sourced once.
  const conf = deps.tmuxConfPath ?? DEFAULT_TMUX_CONF;
  const hasConf = (deps.fileExists ?? existsSync)(conf);
  if (!hasConf) log.warn({ conf }, 'tmux config missing; starting chq tmux server without it');
  const serverUp = hasConf
    ? await deps
        .runTmux(['-L', 'chq', 'list-sessions'], env)
        .then(() => true)
        .catch(() => false)
    : false;
  await deps.runTmux(
    [
      '-L',
      'chq',
      ...(hasConf ? ['-f', conf] : []),
      'new-session',
      '-d',
      '-s',
      name,
      '-c',
      target.cwd,
      '--',
      deps.claudeBinary,
      '--resume',
      target.sessionId,
    ],
    env,
  );
  if (serverUp) {
    await deps.runTmux(['-L', 'chq', 'source-file', conf], env).catch((err: unknown) => {
      log.warn({ conf, err: String(err) }, 'could not source tmux config into running server');
    });
  }

  // Confirm the pane appears and stays alive.
  const cleanup = (): Promise<unknown> =>
    deps.runTmux(['-L', 'chq', 'kill-session', '-t', `=${name}`], env).catch(() => undefined);
  const findPane = async (): Promise<TmuxPane | undefined> =>
    (await listPanes()).find((p) => p.socket === 'chq' && p.sessionName === name);
  const failed = new Error(
    `Claude exited right after restarting; open the session's directory in a terminal and run claude --resume ${target.sessionId}`,
  );
  let pane = await findPane();
  for (let t = 0; !pane && t < APPEAR_TIMEOUT_MS; t += EXIT_POLL_MS) {
    await deps.sleep(EXIT_POLL_MS);
    pane = await findPane();
  }
  if (!pane) {
    await cleanup();
    throw failed;
  }
  for (let t = 0; t < STABLE_MS; t += EXIT_POLL_MS) {
    if (!deps.isAlive(pane.panePid) || !(await findPane())) {
      await cleanup();
      throw failed;
    }
    await deps.sleep(EXIT_POLL_MS);
  }
  if (!deps.isAlive(pane.panePid)) {
    await cleanup();
    throw failed;
  }
}
