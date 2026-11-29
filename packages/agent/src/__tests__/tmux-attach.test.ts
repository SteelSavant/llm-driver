import { describe, it, expect } from 'vitest';
import { planTmuxAttach, fitOwnClient } from '../tmux-attach.js';

const pane = { socket: 'chq', paneId: '%3' } as const;

describe('planTmuxAttach', () => {
  it('control with no other clients attaches plainly', () => {
    const p = planTmuxAttach(pane, 'control', 0);
    expect(p.override.args).toEqual(['-L', 'chq', 'attach-session', '-t', '%3']);
    expect(p.sharedSize).toBe(false);
    expect(p.readonly).toBe(false);
  });
  it('control with another client is size-neutral', () => {
    const p = planTmuxAttach(pane, 'control', 1);
    expect(p.override.args).toEqual(['-L', 'chq', 'attach-session', '-f', 'ignore-size', '-t', '%3']);
    expect(p.sharedSize).toBe(true);
  });
  it('readonly uses -r', () => {
    const p = planTmuxAttach(pane, 'readonly', 2);
    expect(p.override.args).toEqual(['-L', 'chq', 'attach-session', '-r', '-t', '%3']);
    expect(p.readonly).toBe(true);
    expect(p.sharedSize).toBe(true);
  });
});

describe('fitOwnClient', () => {
  const clients = [
    { tty: '/dev/pts/4', pid: 100 },
    { tty: '/dev/pts/9', pid: 200 },
  ];
  it('runs refresh-client on the client owning the pid', async () => {
    const ran: string[][] = [];
    const ok = await fitOwnClient(
      { listClients: async () => clients, run: async (c, a) => void ran.push([c, ...a]) },
      'chq',
      '%3',
      200,
    );
    expect(ok).toBe(true);
    expect(ran).toEqual([['tmux', '-L', 'chq', 'refresh-client', '-t', '/dev/pts/9', '-f', '!ignore-size']]);
  });
  it('returns false when the pid is absent', async () => {
    const ran: string[][] = [];
    const ok = await fitOwnClient(
      { listClients: async () => clients, run: async (c, a) => void ran.push([c, ...a]) },
      'chq',
      '%3',
      999,
    );
    expect(ok).toBe(false);
    expect(ran).toEqual([]);
  });
});
