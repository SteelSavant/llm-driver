import { describe, it, expect, vi, beforeEach } from 'vitest';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node-pty', () => ({ spawn: spawnMock }));

import { childEnv, AGENT_ONLY_ENV } from '../child-env.js';
import { PtySession } from '../session.js';
import { PAID_AUTH_ENV_VARS } from '@chq/shared';

describe('childEnv', () => {
  it('removes CHQ_AGENT_TOKEN', () => {
    const env = childEnv({ CHQ_AGENT_TOKEN: 'secret', PATH: '/bin' });
    expect(env).toEqual({ PATH: '/bin' });
    expect(AGENT_ONLY_ENV).toContain('CHQ_AGENT_TOKEN');
  });

  it('keeps hook token and machine id', () => {
    const env = childEnv({ CHQ_HOOK_TOKEN: 'h', CHQ_MACHINE_ID: 'm' });
    expect(env).toEqual({ CHQ_HOOK_TOKEN: 'h', CHQ_MACHINE_ID: 'm' });
  });

  it('merges extra last', () => {
    expect(childEnv({ A: '1', B: '2' }, { B: '3', C: '4' })).toEqual({ A: '1', B: '3', C: '4' });
  });

  it('does not let extra reintroduce the token', () => {
    expect(childEnv({}, { CHQ_AGENT_TOKEN: 'x', A: '1' })).toEqual({ A: '1' });
  });

  it('drops undefined values', () => {
    expect(childEnv({ A: undefined, B: '2' })).toEqual({ B: '2' });
  });
});

describe('childEnv paid-auth variables', () => {
  const blocked = [...PAID_AUTH_ENV_VARS, 'ANTHROPIC_MODEL', 'ANTHROPIC_CUSTOM_HEADERS'];

  it.each(blocked)('drops %s from base', (name) => {
    expect(childEnv({ [name]: 'x', PATH: '/bin' })).toEqual({ PATH: '/bin' });
  });

  it.each(blocked)('drops %s from extra', (name) => {
    expect(childEnv({ PATH: '/bin' }, { [name]: 'x' })).toEqual({ PATH: '/bin' });
  });

  it('keeps the subscription OAuth token', () => {
    expect(childEnv({ CLAUDE_CODE_OAUTH_TOKEN: 't' })).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 't' });
  });
});

describe('PtySession spawn env', () => {
  beforeEach(() => {
    spawnMock.mockReset();
    spawnMock.mockReturnValue({
      pid: 1,
      onData: vi.fn(),
      onExit: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    });
  });

  it('passes an env without CHQ_AGENT_TOKEN to pty.spawn', () => {
    process.env.CHQ_AGENT_TOKEN = 'secret';
    try {
      const session = new PtySession({
        command: 'sh',
        args: [],
        cwd: '/tmp',
        env: { CHQ_HOOK_TOKEN: 'h' },
      } as never);
      session.spawn();
      const opts = spawnMock.mock.calls[0]![2] as { env: Record<string, string> };
      expect(opts.env.CHQ_AGENT_TOKEN).toBeUndefined();
      expect(opts.env.CHQ_HOOK_TOKEN).toBe('h');
    } finally {
      delete process.env.CHQ_AGENT_TOKEN;
    }
  });
});
