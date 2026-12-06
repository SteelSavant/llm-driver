import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));

import { execFile } from 'node:child_process';
import {
  DRIVEN_ENV,
  DRIVEN_SETTINGS,
  defaultDrivenLaunchDeps,
  defaultDrivenSettingsPath,
  launchDrivenSession,
  type DrivenLaunchDeps,
} from '../driven-launch.js';
import { SubscriptionAuthError } from '../subscription-auth.js';

const ROOT = '/home/dev/projects';
const CWD = '/home/dev/projects/demo';
const SESSION_ID = '11111111-1111-4111-8111-111111111111';

function makeDeps(over: Partial<DrivenLaunchDeps> = {}): DrivenLaunchDeps & {
  calls: string[];
} {
  const calls: string[] = [];
  const deps: DrivenLaunchDeps = {
    projectRoot: ROOT,
    assertSubscriptionAuth: vi.fn(async () => {
      calls.push('auth');
    }),
    writeSettings: vi.fn(async () => {
      calls.push('write');
    }),
    settingsPath: '/home/dev/.chq/driven-settings.json',
    startBackground: vi.fn(async () => {
      calls.push('start');
      return { sessionId: SESSION_ID };
    }),
    ...over,
  };
  return Object.assign(deps, { calls });
}

describe('launchDrivenSession', () => {
  it('refuses without subscription auth and runs nothing else (SubscriptionAuthError)', async () => {
    const deps = makeDeps({
      assertSubscriptionAuth: vi.fn(async () => {
        throw new SubscriptionAuthError({ status: 'api_key', authUnsafe: false });
      }),
    });
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(out).toMatchObject({ ok: false, reason: 'auth' });
    expect(deps.writeSettings).not.toHaveBeenCalled();
    expect(deps.startBackground).not.toHaveBeenCalled();
  });

  it('refuses on any auth-check error, not only SubscriptionAuthError', async () => {
    const deps = makeDeps({
      assertSubscriptionAuth: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(out).toMatchObject({ ok: false, reason: 'auth' });
    expect(deps.startBackground).not.toHaveBeenCalled();
  });

  it('checks auth first, with the cwd, then writes settings, then starts', async () => {
    const deps = makeDeps();
    await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(deps.calls).toEqual(['auth', 'write', 'start']);
    expect(deps.assertSubscriptionAuth).toHaveBeenCalledWith(CWD);
  });

  it('rejects a cwd outside the project root before the auth check', async () => {
    const deps = makeDeps();
    const out = await launchDrivenSession({ prompt: 'go', cwd: '/etc' }, deps);
    expect(out).toMatchObject({ ok: false, reason: 'rejected' });
    expect(deps.assertSubscriptionAuth).not.toHaveBeenCalled();
    expect(deps.startBackground).not.toHaveBeenCalled();
  });

  it.each([['/home/dev/projects-evil'], ['/home/dev/projects/../secret']])(
    'rejects %s, which escapes the project root',
    async (cwd) => {
      const deps = makeDeps();
      const out = await launchDrivenSession({ prompt: 'go', cwd }, deps);
      expect(out).toMatchObject({ ok: false, reason: 'rejected' });
      expect(deps.assertSubscriptionAuth).not.toHaveBeenCalled();
      expect(deps.startBackground).not.toHaveBeenCalled();
    },
  );

  it('rejects when no project root is configured', async () => {
    const deps = makeDeps({ projectRoot: undefined });
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(out).toMatchObject({ ok: false, reason: 'rejected' });
    expect(deps.assertSubscriptionAuth).not.toHaveBeenCalled();
  });

  it('applies the auto-continue-off setting through --settings before the prompt separator', async () => {
    const deps = makeDeps();
    await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    const [path, content] = vi.mocked(deps.writeSettings).mock.calls[0]!;
    expect(path).toBe(deps.settingsPath);
    expect(JSON.parse(content)).toEqual({
      autoContinueAtUsageLimit: false,
      env: { LLM_DRIVER: '1' },
    });
    expect(deps.startBackground).toHaveBeenCalledWith({
      prompt: 'go',
      cwd: CWD,
      extraArgs: ['--settings', deps.settingsPath],
      env: DRIVEN_ENV,
    });
    expect(DRIVEN_SETTINGS.autoContinueAtUsageLimit).toBe(false);
  });

  it('reports a settings write failure as start without starting', async () => {
    const deps = makeDeps({
      writeSettings: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(out).toMatchObject({ ok: false, reason: 'start' });
    expect(deps.startBackground).not.toHaveBeenCalled();
  });

  it('reports a CLI failure as start, capping the message at 500 chars', async () => {
    const deps = makeDeps({
      startBackground: vi.fn(async () => {
        throw new Error('x'.repeat(900));
      }),
    });
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.reason).toBe('start');
      expect(out.message.length).toBeLessThanOrEqual(500);
    }
  });

  it('reports an unresolved session id as unresolved', async () => {
    const deps = makeDeps({ startBackground: vi.fn(async () => ({})) });
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(out).toMatchObject({ ok: false, reason: 'unresolved' });
  });

  it('returns the session id on success', async () => {
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, makeDeps());
    expect(out).toEqual({ ok: true, sessionId: SESSION_ID });
  });
});

describe('defaultDrivenSettingsPath', () => {
  it('lives under the home .chq directory', () => {
    expect(defaultDrivenSettingsPath('/home/x')).toBe('/home/x/.chq/driven-settings.json');
  });
});

describe('default deps environment', () => {
  const mockExec = vi.mocked(execFile) as unknown as ReturnType<typeof vi.fn>;
  const fixture = readFileSync(join(__dirname, 'fixtures', 'claude-agents.json'), 'utf8');
  type Cb = (err: Error | null, stdout: string, stderr: string) => void;

  beforeEach(() => {
    mockExec.mockReset();
    mockExec.mockImplementation((_f: string, args: string[], _o: unknown, cb: Cb) => {
      cb(null, args[0] === '--bg' ? 'backgrounded · 22222222\n' : fixture, '');
    });
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-secret');
    vi.stubEnv('CLAUDE_CODE_USE_BEDROCK', '1');
    vi.stubEnv('CHQ_AGENT_TOKEN', 'agent-secret');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('launches end to end with LLM_DRIVER=1 and none of the paid or secret variables', async () => {
    const settingsPath = '/home/dev/.chq/driven-settings.json';
    const deps = {
      ...defaultDrivenLaunchDeps({
        projectRoot: ROOT,
        assertSubscriptionAuth: async () => undefined,
        settingsPath,
      }),
      writeSettings: vi.fn(async () => undefined),
    };
    const out = await launchDrivenSession({ prompt: 'go', cwd: CWD }, deps);
    expect(out).toEqual({ ok: true, sessionId: '22222222-2222-4222-8222-222222222222' });
    const bg = mockExec.mock.calls.find((c) => c[1]![0] === '--bg')!;
    expect(bg[1]).toEqual(['--bg', '--settings', settingsPath, '--', 'go']);
    const env = (bg[2] as { env: Record<string, string> }).env;
    expect(env.LLM_DRIVER).toBe('1');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('CLAUDE_CODE_USE_BEDROCK');
    expect(env).not.toHaveProperty('CHQ_AGENT_TOKEN');
  });
});
