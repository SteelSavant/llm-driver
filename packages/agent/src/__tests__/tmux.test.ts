import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import type { OutputChunk } from '@chq/shared';
import {
  TMUX_SOCKETS,
  parseTmuxPanes,
  tmuxPaneSessionId,
  findPaneForPid,
  tmuxAttachCommand,
  tmuxFitCommand,
  parseTmuxClients,
  type TmuxPane,
} from '../tmux.js';
import { AttachPool } from '../attach-pool.js';

function pane(over: Partial<TmuxPane> = {}): TmuxPane {
  return {
    socket: 'default',
    sessionName: 'work',
    windowIndex: 0,
    paneIndex: 0,
    paneId: '%1',
    panePid: 100,
    command: 'bash',
    cwd: '/tmp',
    active: true,
    createdAt: 0,
    ...over,
  };
}

describe('parseTmuxPanes', () => {
  it('parses tab-separated rows, names with spaces, and skips malformed lines', () => {
    const out = [
      ['my work', '1', '2', '%7', '4242', 'node', '/home/u/proj', '1', '1700000000'].join('\t'),
      'garbage',
      ['x', '0', '0', 'bad', '1', 'sh', '/', '0', '1'].join('\t'),
      ['y', '0', '0', '%3', '55', 'vim', '/srv', '0', ''].join('\t'),
      '',
    ].join('\n');
    const panes = parseTmuxPanes(out, 'chq');
    expect(panes).toHaveLength(2);
    expect(panes[0]).toEqual({
      socket: 'chq',
      sessionName: 'my work',
      windowIndex: 1,
      paneIndex: 2,
      paneId: '%7',
      panePid: 4242,
      command: 'node',
      cwd: '/home/u/proj',
      active: true,
      createdAt: 1_700_000_000_000,
    });
    expect(panes[1]!.active).toBe(false);
    expect(panes[1]!.createdAt).toBe(0);
  });
});

describe('tmuxPaneSessionId', () => {
  it('is deterministic, UUID-shaped (v5, variant 8) and sensitive to every part', () => {
    const a = tmuxPaneSessionId('m1', 'default', '%1', 'work');
    expect(a).toBe(tmuxPaneSessionId('m1', 'default', '%1', 'work'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    const others = [
      tmuxPaneSessionId('m2', 'default', '%1', 'work'),
      tmuxPaneSessionId('m1', 'chq', '%1', 'work'),
      tmuxPaneSessionId('m1', 'default', '%2', 'work'),
      tmuxPaneSessionId('m1', 'default', '%1', 'other'),
    ];
    expect(new Set([a, ...others]).size).toBe(5);
  });
});

describe('findPaneForPid', () => {
  const parents: Record<number, number> = { 400: 300, 300: 200, 200: 100, 100: 1 };
  const read = (p: number): number | null => parents[p] ?? null;

  it('matches an ancestor-or-self pane pid', () => {
    const p = pane({ panePid: 200 });
    expect(findPaneForPid(400, [pane({ panePid: 999 }), p], read)).toBe(p);
    expect(findPaneForPid(200, [p], read)).toBe(p);
  });

  it('returns null when no ancestor is a pane', () => {
    expect(findPaneForPid(400, [pane({ panePid: 999 })], read)).toBeNull();
  });

  it('stops after 12 hops', () => {
    const chain = (p: number): number | null => p + 1; // endless chain
    expect(findPaneForPid(1000, [pane({ panePid: 1020 })], chain)).toBeNull();
    expect(findPaneForPid(1000, [pane({ panePid: 1010 })], chain)?.panePid).toBe(1010);
  });
});

describe('tmuxAttachCommand', () => {
  it('builds argv per socket', () => {
    expect(tmuxAttachCommand(pane({ socket: 'default', paneId: '%4' }))).toEqual({
      command: 'tmux',
      args: ['attach-session', '-t', '%4'],
    });
    expect(tmuxAttachCommand(pane({ socket: 'chq', paneId: '%12' }))).toEqual({
      command: 'tmux',
      args: ['-L', 'chq', 'attach-session', '-t', '%12'],
    });
  });

  it('rejects bad pane ids and sockets', () => {
    expect(() => tmuxAttachCommand(pane({ paneId: '%1;rm' }))).toThrow();
    expect(() => tmuxAttachCommand(pane({ paneId: 'work' }))).toThrow();
    expect(() => tmuxAttachCommand({ socket: 'evil' as 'chq', paneId: '%1' })).toThrow();
    expect(TMUX_SOCKETS).toEqual(['default', 'chq']);
  });
});

describe('tmuxAttachCommand options', () => {
  it('readonly adds -r only', () => {
    expect(tmuxAttachCommand(pane({ socket: 'chq', paneId: '%2' }), { readonly: true, ignoreSize: true }).args).toEqual(
      ['-L', 'chq', 'attach-session', '-r', '-t', '%2'],
    );
  });
  it('ignoreSize adds -f ignore-size', () => {
    expect(tmuxAttachCommand(pane({ socket: 'chq', paneId: '%2' }), { ignoreSize: true }).args).toEqual(
      ['-L', 'chq', 'attach-session', '-f', 'ignore-size', '-t', '%2'],
    );
  });
});

describe('tmuxFitCommand', () => {
  it('builds refresh-client argv', () => {
    expect(tmuxFitCommand('chq', '/dev/pts/7')).toEqual({
      command: 'tmux',
      args: ['-L', 'chq', 'refresh-client', '-t', '/dev/pts/7', '-f', '!ignore-size'],
    });
  });
  it('rejects bad ttys', () => {
    expect(() => tmuxFitCommand('chq', '/dev/pts/7;x')).toThrow();
    expect(() => tmuxFitCommand('chq', '-x')).toThrow();
  });
});

describe('parseTmuxClients', () => {
  it('parses tab lines and skips junk', () => {
    expect(parseTmuxClients('/dev/pts/3\t123\nbad\n/dev/pts/4\tx\n/dev/tty1\t9\n')).toEqual([
      { tty: '/dev/pts/3', pid: 123 },
      { tty: '/dev/tty1', pid: 9 },
    ]);
  });
});

const hasTmux = spawnSync('tmux', ['-V']).status === 0;

describe.skipIf(!hasTmux)('tmux integration (throwaway socket)', () => {
  const sock = `chq-test-${process.pid}-${Date.now()}`;
  const tmux = (...a: string[]): string =>
    execFileSync('tmux', ['-L', sock, ...a], { encoding: 'utf8' });
  const pool = new AttachPool('m1');

  beforeAll(() => {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'it work', '-x', '80', '-y', '24', 'cat');
  });

  afterAll(() => {
    pool.disposeAll();
    spawnSync('tmux', ['-L', sock, 'kill-server']);
  });

  it('lists the pane, attaches, sees output, detaches without killing the tmux session', async () => {
    const rows = tmux(
      'list-panes',
      '-a',
      '-F',
      [
        '#{session_name}',
        '#{window_index}',
        '#{pane_index}',
        '#{pane_id}',
        '#{pane_pid}',
        '#{pane_current_command}',
        '#{pane_current_path}',
        '#{pane_active}',
        '#{session_created}',
      ].join('\t'),
    );
    const [p] = parseTmuxPanes(rows, 'chq');
    expect(p?.sessionName).toBe('it work');

    // Same argv shape as tmuxAttachCommand, pointed at the throwaway socket.
    const cmd = { command: 'tmux', args: ['-L', sock, ...tmuxAttachCommand(p!).args.slice(2)] };
    const output: string[] = [];
    pool.on('output', (_id: string, chunks: OutputChunk[]) =>
      output.push(...chunks.map((c) => c.data)),
    );
    pool.attach('11111111-1111-5111-8111-111111111111', {
      claudeBinary: 'claude',
      override: cmd,
      cols: 80,
      rows: 24,
    });
    expect(pool.write('11111111-1111-5111-8111-111111111111', 'hello-tmux\r')).toBe(true);

    const deadline = Date.now() + 8000;
    while (!output.join('').includes('hello-tmux') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(output.join('')).toContain('hello-tmux');

    expect(pool.detach('11111111-1111-5111-8111-111111111111')).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    expect(tmux('list-sessions', '-F', '#{session_name}').trim()).toBe('it work');
    expect(tmux('list-panes', '-a', '-F', '#{pane_id}').trim()).toBe(p!.paneId);
  });
});
