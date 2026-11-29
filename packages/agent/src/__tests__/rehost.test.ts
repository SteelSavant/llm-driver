import { describe, it, expect } from 'vitest';
import { rehostSession, type RehostDeps, type RehostTarget } from '../rehost.js';
import type { TmuxPane } from '../tmux.js';

const SID = '123e4567-e89b-42d3-a456-426614174000';
const ROOT = '/work';
const CWD = '/work/proj';
const PID = 4242;
const SESSION = 'chq-123e4567';
const CONF = '/opt/chq/deploy/tmux/chq.conf';

const target: RehostTarget = { sessionId: SID, pid: PID, cwd: CWD, kind: 'interactive' };

function pane(sessionName: string, panePid: number): TmuxPane {
  return {
    socket: 'chq',
    sessionName,
    windowIndex: 0,
    paneIndex: 0,
    paneId: '%1',
    panePid,
    command: 'claude',
    cwd: CWD,
    active: true,
    createdAt: 0,
  };
}

interface Harness {
  deps: RehostDeps;
  kills: Array<[number, string]>;
  tmux: Array<{ args: string[]; env: NodeJS.ProcessEnv }>;
}

/** Fake world: the old pid dies on SIGTERM unless `ignoreTerm`; the new pane lives unless `newDies`. */
function harness(
  o: {
    ignoreTerm?: boolean;
    newDies?: boolean;
    existingNames?: string[];
    panes?: TmuxPane[];
    cmdline?: string | null;
    procCwd?: string | null;
    root?: string | undefined;
    serverUp?: boolean;
    confMissing?: boolean;
  } = {},
): Harness {
  const kills: Array<[number, string]> = [];
  const tmux: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
  let oldAlive = true;
  let created: string | null = null;
  let newAlive = true;
  const deps: RehostDeps = {
    projectRoot: 'root' in o ? o.root : ROOT,
    claudeBinary: '/usr/bin/claude',
    env: {
      HOME: '/home/u',
      PATH: '/bin',
      LANG: 'C',
      TERM: 'dumb',
      CHQ_AGENT_TOKEN: 'secret',
      CHQ_HOOK_TOKEN: 'hook',
      CHQ_MACHINE_ID: 'm1',
    },
    kill: (pid, sig) => {
      kills.push([pid, sig]);
      if (pid === PID && !o.ignoreTerm) oldAlive = false;
    },
    isAlive: (pid) => (pid === PID ? oldAlive : newAlive),
    readProc: (_pid, what) =>
      what === 'cmdline'
        ? o.cmdline === undefined
          ? '/usr/bin/claude\0--foo\0'
          : o.cmdline
        : o.procCwd === undefined
          ? CWD
          : o.procCwd,
    runTmux: async (args, env) => {
      tmux.push({ args, env });
      if (args[2] === 'has-session') {
        const n = (args[4] ?? '').slice(1);
        if (o.existingNames?.includes(n)) return '';
        throw new Error('no session');
      }
      if (args[2] === 'list-sessions') {
        if (o.serverUp) return '';
        throw new Error('no server');
      }
      if (args.includes('new-session')) {
        created = args[args.indexOf('-s') + 1] ?? null;
        if (o.newDies) newAlive = false;
      }
      if (args[2] === 'kill-session') created = null;
      return '';
    },
    tmuxConfPath: CONF,
    fileExists: () => !o.confMissing,
    sleep: async () => undefined,
    listPanes: async () => o.panes ?? (created && !o.newDies ? [pane(created, 9001)] : []),
    readPpid: () => null,
    randomSuffix: () => 'ab12',
  };
  return { deps, kills, tmux };
}

describe('rehostSession preconditions (nothing is signalled)', () => {
  const cases: Array<
    [string, Partial<RehostTarget> | undefined, Parameters<typeof harness>[0], RegExp]
  > = [
    ['not listed', undefined, {}, /not listed/],
    ['not interactive', { kind: 'bg' }, {}, /plain terminal/],
    ['no pid', { pid: undefined }, {}, /no running process/],
    ['already in tmux', {}, { panes: [pane('mine', PID)] }, /already runs inside tmux/],
    [
      'cwd outside root',
      { cwd: '/elsewhere/x' },
      { procCwd: '/elsewhere/x' },
      /outside the allowed project root/,
    ],
    ['no project root', {}, { root: undefined }, /outside the allowed project root/],
    ['cmdline not claude', {}, { cmdline: '/bin/bash\0-l\0' }, /not Claude/],
    ['cmdline unreadable', {}, { cmdline: null }, /not Claude/],
    ['proc cwd differs', {}, { procCwd: '/work/other' }, /does not match/],
  ];
  for (const [name, patch, opts, re] of cases) {
    it(name, async () => {
      const h = harness(opts);
      const t = name === 'not listed' ? undefined : { ...target, ...patch };
      await expect(rehostSession(t, h.deps)).rejects.toThrow(re);
      expect(h.kills).toEqual([]);
      expect(h.tmux).toEqual([]);
    });
  }

  it('dead pid is not signalled', async () => {
    const h = harness();
    h.deps.isAlive = () => false;
    await expect(rehostSession(target, h.deps)).rejects.toThrow(/no longer running/);
    expect(h.kills).toEqual([]);
  });
});

describe('rehostSession flow', () => {
  it('a process that ignores SIGTERM fails without SIGKILL or tmux', async () => {
    const h = harness({ ignoreTerm: true });
    await expect(rehostSession(target, h.deps)).rejects.toThrow(
      'The session did not exit; nothing was changed in claudeHQ',
    );
    expect(h.kills).toEqual([[PID, 'SIGTERM']]);
    expect(h.tmux).toEqual([]);
  });

  it('happy path: SIGTERM to that pid, expected argv, no agent token in env', async () => {
    const h = harness();
    await expect(rehostSession(target, h.deps)).resolves.toBeUndefined();
    expect(h.kills).toEqual([[PID, 'SIGTERM']]);
    const create = h.tmux.find((c) => c.args.includes('new-session'));
    expect(create?.args).toEqual([
      '-L',
      'chq',
      '-f',
      CONF,
      'new-session',
      '-d',
      '-s',
      SESSION,
      '-c',
      CWD,
      '--',
      '/usr/bin/claude',
      '--resume',
      SID,
    ]);
    for (const c of h.tmux) {
      expect(c.env.CHQ_AGENT_TOKEN).toBeUndefined();
      expect(c.env.CHQ_HOOK_TOKEN).toBe('hook');
      expect(c.env.CHQ_MACHINE_ID).toBe('m1');
      expect(c.env.HOME).toBe('/home/u');
      expect(c.env.PATH).toBe('/bin');
      expect(c.env.LANG).toBe('C');
      expect(c.env.TERM).toBe('xterm-256color');
    }
    expect(h.tmux.some((c) => c.args.includes('set-option'))).toBe(false);
    expect(h.tmux.some((c) => c.args.includes('source-file'))).toBe(false);
    expect(h.tmux.some((c) => c.args.includes('kill-session'))).toBe(false);
  });

  it('appends a suffix when the session name exists', async () => {
    const h = harness({ existingNames: [SESSION] });
    await rehostSession(target, h.deps);
    const create = h.tmux.find((c) => c.args.includes('new-session'));
    expect(create?.args[create.args.indexOf('-s') + 1]).toBe(`${SESSION}-ab12`);
  });

  it('sources the config once when the chq server is already running', async () => {
    const h = harness({ serverUp: true });
    await rehostSession(target, h.deps);
    const sources = h.tmux.filter((c) => c.args.includes('source-file'));
    expect(sources.map((c) => c.args)).toEqual([['-L', 'chq', 'source-file', CONF]]);
  });

  it('a missing config still restarts, without -f or source-file', async () => {
    const h = harness({ confMissing: true, serverUp: true });
    await expect(rehostSession(target, h.deps)).resolves.toBeUndefined();
    const create = h.tmux.find((c) => c.args.includes('new-session'));
    expect(create?.args).not.toContain('-f');
    expect(h.tmux.some((c) => c.args.includes('source-file'))).toBe(false);
  });

  it('immediate exit after restart is reported and the tmux session is cleaned up', async () => {
    const h = harness({ newDies: true });
    await expect(rehostSession(target, h.deps)).rejects.toThrow(
      `Claude exited right after restarting; open the session's directory in a terminal and run claude --resume ${SID}`,
    );
    expect(h.kills).toEqual([[PID, 'SIGTERM']]);
    const kill = h.tmux.find((c) => c.args.includes('kill-session'));
    expect(kill?.args).toEqual(['-L', 'chq', 'kill-session', '-t', `=${SESSION}`]);
  });
});
