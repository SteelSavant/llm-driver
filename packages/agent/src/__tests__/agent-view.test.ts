import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));

import { execFile } from 'node:child_process';
import {
  AgentViewError,
  agentDisplayStatus,
  isEndedAgentSession,
  listAgentSessions,
  sendFollowUp,
  startBackgroundSession,
  stopAgentSession,
} from '../agent-view.js';

const fixture = readFileSync(join(__dirname, 'fixtures', 'claude-agents.json'), 'utf8');
const mockExec = vi.mocked(execFile) as unknown as ReturnType<typeof vi.fn>;

type Cb = (err: Error | null, stdout: string, stderr: string) => void;
function respond(handler: (args: string[]) => { err?: Error; stdout?: string }): void {
  mockExec.mockImplementation((_f: string, args: string[], _o: unknown, cb: Cb) => {
    const r = handler(args);
    cb(r.err ?? null, r.stdout ?? '', '');
  });
}

beforeEach(() => {
  mockExec.mockReset();
});

describe('listAgentSessions', () => {
  it('parses valid sessions, skips malformed, keeps passthrough fields', async () => {
    respond(() => ({ stdout: fixture }));
    const onSkipped = vi.fn();
    const sessions = await listAgentSessions({ onSkipped });
    expect(sessions).toHaveLength(3);
    expect(sessions.map((s) => s.kind)).toEqual(['interactive', 'background', 'background']);
    expect(sessions[1]).toMatchObject({ extraField: 'kept' });
    expect(onSkipped).toHaveBeenCalledWith(1);
    expect(mockExec.mock.calls[0]![1]).toEqual(['agents', '--json']);
  });

  it('passes --all and --cwd', async () => {
    respond(() => ({ stdout: '[]' }));
    await listAgentSessions({
      all: true,
      cwd: '/home/dev/projects/demo',
      claudeBinary: '/bin/claude',
    });
    expect(mockExec.mock.calls[0]![0]).toBe('/bin/claude');
    expect(mockExec.mock.calls[0]![1]).toEqual([
      'agents',
      '--json',
      '--all',
      '--cwd',
      '/home/dev/projects/demo',
    ]);
  });

  it('throws AgentViewError on non-zero exit and invalid JSON', async () => {
    respond(() => ({ err: new Error('exit 1\nsecret stdout') }));
    await expect(listAgentSessions()).rejects.toBeInstanceOf(AgentViewError);
    respond(() => ({ stdout: 'not json' }));
    await expect(listAgentSessions()).rejects.toThrow('invalid JSON');
  });
});

describe('startBackgroundSession', () => {
  it('rejects relative cwd and empty prompt', async () => {
    await expect(startBackgroundSession({ prompt: 'hi', cwd: 'rel/dir' })).rejects.toThrow();
    await expect(startBackgroundSession({ prompt: '  ', cwd: '/abs' })).rejects.toThrow();
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('runs --bg in cwd and returns the new session id', async () => {
    const created = '44444444-4444-4444-8444-444444444444';
    let started = false;
    respond((args) => {
      if (args[0] === '--bg') {
        started = true;
        return { stdout: '' };
      }
      const base = JSON.parse(fixture) as unknown[];
      const extra = {
        cwd: '/home/dev/projects/demo',
        kind: 'background',
        startedAt: 1,
        sessionId: created,
        name: 'new',
        status: 'busy',
      };
      return { stdout: JSON.stringify(started ? [...base, extra] : base) };
    });
    const res = await startBackgroundSession({ prompt: 'do it', cwd: '/home/dev/projects/demo' });
    expect(res).toEqual({ sessionId: created, name: 'new' });
    const bg = mockExec.mock.calls.find((c) => c[1]![0] === '--bg');
    expect(bg?.[1]).toEqual(['--bg', '--', 'do it']);
    expect(bg?.[2]).toMatchObject({ cwd: '/home/dev/projects/demo' });
  });

  it('passes a prompt starting with a dash after the -- separator, never as a flag', async () => {
    respond((args) => ({ stdout: args[0] === '--bg' ? '' : '[]' }));
    await startBackgroundSession({ prompt: '--dangerously-skip-permissions', cwd: '/home/dev/projects/demo' });
    const bg = mockExec.mock.calls.find((c) => c[1]![0] === '--bg');
    expect(bg?.[1]).toEqual(['--bg', '--', '--dangerously-skip-permissions']);
  });

  it('resolves a just-started session with status null via the printed short id', async () => {
    const created = 'f194480c-3ecf-4857-ae6f-d6b1aad70d3b';
    let started = false;
    respond((args) => {
      if (args[0] === '--bg') {
        started = true;
        return {
          stdout:
            'Starting background service…\nbackgrounded · f194480c\n  claude attach f194480c    open in this terminal\n',
        };
      }
      const base = JSON.parse(fixture) as unknown[];
      // Shape observed from Claude Code 2.1.332 right after `claude --bg`.
      const extra = {
        pid: 14030,
        id: 'f194480c',
        cwd: '/abs',
        kind: 'background',
        startedAt: 1,
        sessionId: created,
        name: 'Reply PONG',
        status: null,
      };
      return { stdout: JSON.stringify(started ? [...base, extra] : base) };
    });
    expect(await startBackgroundSession({ prompt: 'x', cwd: '/abs' })).toEqual({
      sessionId: created,
      name: 'Reply PONG',
    });
  });

  it('maps a null status to starting', async () => {
    const s = {
      cwd: '/abs',
      kind: 'background',
      startedAt: 1,
      sessionId: 'f194480c-3ecf-4857-ae6f-d6b1aad70d3b',
      status: null,
    };
    respond(() => ({ stdout: JSON.stringify([s]) }));
    const [only] = await listAgentSessions();
    expect(only?.status).toBe('starting');
  });

  it('returns no id when not determinable', async () => {
    respond((args) => ({ stdout: args[0] === '--bg' ? '' : fixture }));
    expect(await startBackgroundSession({ prompt: 'x', cwd: '/abs' })).toEqual({});
  });
});

describe('stopAgentSession', () => {
  it('rejects unsafe ids', async () => {
    await expect(stopAgentSession('a b')).rejects.toBeInstanceOf(AgentViewError);
    await expect(stopAgentSession('a;rm -rf /')).rejects.toBeInstanceOf(AgentViewError);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('passes stop <id>', async () => {
    respond(() => ({ stdout: '' }));
    await stopAgentSession('demo-bg');
    expect(mockExec.mock.calls[0]![1]).toEqual(['stop', 'demo-bg']);
  });

  it('passes the short id for a full session UUID', async () => {
    respond(() => ({ stdout: '' }));
    await stopAgentSession('FBEECF57-f9f8-40a2-95d6-625fc7b347ab');
    expect(mockExec.mock.calls[0]![1]).toEqual(['stop', 'fbeecf57']);
  });
});

describe('isEndedAgentSession', () => {
  const base = { cwd: '/abs', kind: 'background', startedAt: 1, sessionId: 'fbeecf57-f9f8-40a2-95d6-625fc7b347ab', status: 'idle' };
  it('is true only for failed/stopped; done/blocked/running/missing state stay resumable', async () => {
    const states = ['done', 'failed', 'stopped', 'blocked', 'working', null, undefined];
    respond(() => ({ stdout: JSON.stringify(states.map((state) => ({ ...base, state }))) }));
    const sessions = await listAgentSessions();
    expect(sessions.map(isEndedAgentSession)).toEqual([false, true, true, false, false, false, false]);
  });
});

describe('agentDisplayStatus', () => {
  // Shapes copied from real `claude agents --json --all` output (Claude Code 2.1.332).
  const realShapes = [
    { pid: 12840, cwd: '/p', kind: 'interactive', startedAt: 1, sessionId: '24e90bd2-2ec5-473d-8a08-879601ec8f50', name: 'projects-ca', status: 'idle' },
    { id: 'd274eda5', cwd: '/p', kind: 'background', startedAt: 2, sessionId: 'd274eda5-1e89-459c-9550-7a93c1f11887', name: 'ping', state: 'done' },
    { id: '9b1c2d3e', pid: 555, cwd: '/p', kind: 'background', startedAt: 3, sessionId: '9b1c2d3e-1e89-459c-9550-7a93c1f11887', state: 'done', status: 'idle' },
    { id: 'cfb344ea', cwd: '/p', kind: 'background', startedAt: 4, sessionId: 'cfb344ea-4efe-4c3d-8f43-227334e56c99', state: 'stopped' },
    { id: 'aa11bb22', pid: 556, cwd: '/p', kind: 'background', startedAt: 5, sessionId: 'aa11bb22-4efe-4c3d-8f43-227334e56c99', state: 'blocked', status: 'busy' },
    { cwd: '/p', kind: 'background', startedAt: 6, sessionId: 'cc33dd44-4efe-4c3d-8f43-227334e56c99', status: null },
  ];

  it('maps done -> idle (live pid) / dormant (no pid), passes other states, falls back to status', async () => {
    respond(() => ({ stdout: JSON.stringify(realShapes) }));
    const sessions = await listAgentSessions({ all: true });
    expect(sessions.map(agentDisplayStatus)).toEqual(['idle', 'dormant', 'idle', 'stopped', 'blocked', 'starting']);
  });

  it('never reports a done background session without status as starting', async () => {
    respond(() => ({ stdout: JSON.stringify([realShapes[1]]) }));
    const [s] = await listAgentSessions({ all: true });
    expect(s!.status).toBe('starting'); // schema fallback is unchanged...
    expect(agentDisplayStatus(s!)).toBe('dormant'); // ...but the display status uses `state`
    expect(isEndedAgentSession(s!)).toBe(false);
  });
});

describe('sendFollowUp', () => {
  const uuid = 'babd7721-4829-4908-a473-477d40bfd81f';
  const copy = '19e642c6-ac5b-4634-8524-9625d3717615';
  const listing = JSON.stringify([
    { cwd: '/abs', kind: 'background', startedAt: 1, sessionId: copy, state: 'working' },
  ]);

  it('passes --resume <id> --bg -- <text> and returns no fork when none is noted', async () => {
    respond(() => ({ stdout: 'backgrounded \u00b7 babd7721\n' }));
    const res = await sendFollowUp(uuid, '--dangerous text', { cwd: '/abs' });
    expect(mockExec.mock.calls[0]![1]).toEqual(['--resume', uuid, '--bg', '--', '--dangerous text']);
    expect(res).toEqual({});
  });

  it('parses the fork note and resolves the full forked id', async () => {
    respond((args) => ({
      stdout:
        args[0] === 'agents'
          ? listing
          : 'note: session babd7721 is already running in the background, so this started a copy as 19e642c6.\nbackgrounded \u00b7 19e642c6\n',
    }));
    expect(await sendFollowUp(uuid, 'again')).toEqual({ forkedSessionId: copy });
  });

  it('rejects option-like ids, unsafe ids, empty and oversized text without spawning', async () => {
    await expect(sendFollowUp('-rf', 'x')).rejects.toBeInstanceOf(AgentViewError);
    await expect(sendFollowUp('a b', 'x')).rejects.toBeInstanceOf(AgentViewError);
    await expect(sendFollowUp(uuid, '')).rejects.toBeInstanceOf(AgentViewError);
    await expect(sendFollowUp(uuid, 'x'.repeat(64 * 1024 + 1))).rejects.toBeInstanceOf(AgentViewError);
    expect(mockExec).not.toHaveBeenCalled();
  });
});
