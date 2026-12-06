import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStatus } from '@chq/shared';
import {
  SubscriptionAuthError,
  SubscriptionAuthMonitor,
  assertSubscription,
  checkCliAuthStatus,
  classifyAuthStatus,
  type AuthCliRunner,
  type AuthSnapshot,
} from '../subscription-auth.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/auth-status/${name}.json`, import.meta.url), 'utf8');

const cases: Array<[string, number, AuthStatus]> = [
  ['subscription', 0, 'subscription'],
  ['logged-out', 1, 'logged_out'],
  ['api-key-env', 0, 'api_key'],
  ['api-key-helper', 0, 'api_key'],
  ['api-key-over-login', 0, 'api_key'],
  ['bedrock', 0, 'cloud_provider'],
  ['vertex', 0, 'cloud_provider'],
  ['foundry', 0, 'cloud_provider'],
  ['oauth-token', 0, 'unknown'],
];

describe('classifyAuthStatus', () => {
  it.each(cases)('classifies fixture %s (exit %i) as %s', (name, exitCode, expected) => {
    expect(classifyAuthStatus({ stdout: fixture(name), exitCode })).toBe(expected);
  });

  it.each([
    ['empty stdout', ''],
    ['non-JSON stdout', 'Not logged in'],
    ['empty object', '{}'],
    ['missing authMethod', '{"loggedIn":true}'],
    ['wrong types', '{"loggedIn":"yes","authMethod":"claude.ai"}'],
    [
      'unrecognised authMethod',
      '{"loggedIn":true,"authMethod":"magic","apiProvider":"firstParty"}',
    ],
    ['JSON array', '[]'],
  ])('classifies %s as unknown', (_label, stdout) => {
    expect(classifyAuthStatus({ stdout, exitCode: 0 })).toBe('unknown');
  });

  it('treats a claude.ai login with no apiProvider as subscription', () => {
    expect(
      classifyAuthStatus({ stdout: '{"loggedIn":true,"authMethod":"claude.ai"}', exitCode: 0 }),
    ).toBe('subscription');
  });

  it.each([
    ['third_party with no apiProvider', '{"loggedIn":true,"authMethod":"third_party"}'],
    [
      'claude.ai with a non-firstParty apiProvider',
      '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"bedrock"}',
    ],
  ])('classifies %s as cloud_provider', (_label, stdout) => {
    expect(classifyAuthStatus({ stdout, exitCode: 0 })).toBe('cloud_provider');
  });

  it('classifies cloud provider before logged out', () => {
    const stdout = '{"loggedIn":false,"authMethod":"none","apiProvider":"bedrock"}';
    expect(classifyAuthStatus({ stdout, exitCode: 1 })).toBe('cloud_provider');
  });

  it('ignores the exit code and classifies stdout', () => {
    expect(classifyAuthStatus({ stdout: fixture('subscription'), exitCode: 1 })).toBe(
      'subscription',
    );
  });
});

describe('checkCliAuthStatus', () => {
  it('returns the classified status and passes the cwd to the runner', async () => {
    const run = vi.fn<AuthCliRunner>(async () => ({ stdout: fixture('api-key-env'), exitCode: 0 }));
    await expect(checkCliAuthStatus(run, '/work/p')).resolves.toBe('api_key');
    expect(run).toHaveBeenCalledWith({ cwd: '/work/p' });
  });

  it.each(['timeout', 'spawn ENOENT'])(
    'returns unknown when the runner rejects (%s)',
    async (m) => {
      const run: AuthCliRunner = async () => {
        throw new Error(m);
      };
      await expect(checkCliAuthStatus(run)).resolves.toBe('unknown');
    },
  );
});

describe('assertSubscription', () => {
  const snap = (status: AuthStatus, authUnsafe = false): AuthSnapshot => ({
    status,
    authUnsafe,
    checkedAt: 1,
  });

  it('does not throw for a clean subscription', () => {
    expect(() => assertSubscription(snap('subscription'))).not.toThrow();
  });

  it.each<[AuthStatus, boolean]>([
    ['api_key', false],
    ['cloud_provider', false],
    ['logged_out', false],
    ['unknown', false],
    ['subscription', true],
  ])('throws SubscriptionAuthError for %s (unsafe=%s)', (status, unsafe) => {
    let caught: unknown;
    try {
      assertSubscription(snap(status, unsafe));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SubscriptionAuthError);
    const e = caught as SubscriptionAuthError;
    expect(e.status).toBe(status);
    expect(e.authUnsafe).toBe(unsafe);
    expect(e.message).toContain(status);
    expect(e.message).toContain(String(unsafe));
  });
});

describe('SubscriptionAuthMonitor', () => {
  const INTERVAL = 30 * 60 * 1000;
  let fixtureName: string;
  let runCli: ReturnType<typeof vi.fn<AuthCliRunner>>;
  let checkSettings: ReturnType<typeof vi.fn<(dirs: readonly string[]) => boolean>>;
  let report: ReturnType<typeof vi.fn<(s: AuthSnapshot) => void>>;
  let log: Record<
    'error' | 'warn' | 'info',
    ReturnType<typeof vi.fn<(obj: object, msg: string) => void>>
  >;
  let nowMs: number;
  let monitor: SubscriptionAuthMonitor;

  beforeEach(() => {
    vi.useFakeTimers();
    fixtureName = 'subscription';
    nowMs = 1_700_000_123_456;
    runCli = vi.fn<AuthCliRunner>(async () => ({ stdout: fixture(fixtureName), exitCode: 0 }));
    checkSettings = vi.fn<(dirs: readonly string[]) => boolean>(() => false);
    report = vi.fn<(s: AuthSnapshot) => void>();
    const fn = (): ReturnType<typeof vi.fn<(obj: object, msg: string) => void>> =>
      vi.fn<(obj: object, msg: string) => void>();
    log = { error: fn(), warn: fn(), info: fn() };
    monitor = new SubscriptionAuthMonitor({
      runCli,
      checkSettings,
      defaultCwd: '/home/u',
      now: () => nowMs,
      report,
      log,
    });
  });

  afterEach(() => {
    monitor.stop();
    vi.useRealTimers();
  });

  describe('check', () => {
    it('builds a snapshot in epoch seconds, stores and reports it', async () => {
      const snap = await monitor.check();
      expect(snap).toEqual({ status: 'subscription', authUnsafe: false, checkedAt: 1_700_000_123 });
      expect(monitor.latest()).toEqual(snap);
      expect(report).toHaveBeenCalledWith(snap);
      expect(log.error).not.toHaveBeenCalled();
    });

    it('has no latest snapshot before the first check', () => {
      expect(monitor.latest()).toBeNull();
    });

    it('checks settings for the default cwd and project dir, deduped', async () => {
      await monitor.check('/work/p');
      expect(checkSettings).toHaveBeenLastCalledWith(['/home/u', '/work/p']);
      await monitor.check('/home/u');
      expect(checkSettings).toHaveBeenLastCalledWith(['/home/u']);
      await monitor.check();
      expect(checkSettings).toHaveBeenLastCalledWith(['/home/u']);
    });

    it('runs the CLI in the project dir, else the default cwd', async () => {
      await monitor.check('/work/p');
      expect(runCli).toHaveBeenLastCalledWith({ cwd: '/work/p' });
      await monitor.check();
      expect(runCli).toHaveBeenLastCalledWith({ cwd: '/home/u' });
    });

    it('logs an error when the status is not subscription', async () => {
      fixtureName = 'api-key-env';
      await monitor.check();
      expect(log.error).toHaveBeenCalledTimes(1);
    });

    it('marks the machine unsafe and logs when settings are unsafe', async () => {
      checkSettings.mockReturnValue(true);
      const snap = await monitor.check();
      expect(snap.authUnsafe).toBe(true);
      expect(log.error).toHaveBeenCalledTimes(1);
    });

    it('marks the machine unsafe when the settings check throws', async () => {
      checkSettings.mockImplementation(() => {
        throw new Error('boom');
      });
      const snap = await monitor.check();
      expect(snap).toMatchObject({ status: 'subscription', authUnsafe: true });
    });

    it('reports unknown and does not reject when the CLI fails', async () => {
      runCli.mockRejectedValue(new Error('timeout'));
      await expect(monitor.check()).resolves.toMatchObject({ status: 'unknown' });
    });

    it('lets a later clean check clear an earlier unsafe result', async () => {
      checkSettings.mockReturnValueOnce(true);
      await monitor.check();
      expect(monitor.latest()?.authUnsafe).toBe(true);
      await monitor.check();
      expect(monitor.latest()?.authUnsafe).toBe(false);
    });
  });

  describe('assertSubscriptionAuth', () => {
    it('resolves on a clean subscription', async () => {
      await expect(monitor.assertSubscriptionAuth('/work/p')).resolves.toBeUndefined();
    });

    it('rejects when the CLI says api_key', async () => {
      fixtureName = 'api-key-env';
      await expect(monitor.assertSubscriptionAuth()).rejects.toBeInstanceOf(SubscriptionAuthError);
    });

    it('rejects when the settings check returns true', async () => {
      checkSettings.mockReturnValue(true);
      await expect(monitor.assertSubscriptionAuth()).rejects.toMatchObject({ authUnsafe: true });
    });

    it('rejects when the settings check throws', async () => {
      checkSettings.mockImplementation(() => {
        throw new Error('boom');
      });
      await expect(monitor.assertSubscriptionAuth()).rejects.toBeInstanceOf(SubscriptionAuthError);
    });

    it('runs a fresh check every call and passes the project dir through', async () => {
      await monitor.assertSubscriptionAuth('/work/p');
      await monitor.assertSubscriptionAuth('/work/p');
      expect(runCli).toHaveBeenCalledTimes(2);
      expect(runCli).toHaveBeenLastCalledWith({ cwd: '/work/p' });
      expect(checkSettings).toHaveBeenLastCalledWith(['/home/u', '/work/p']);
    });

    it('does not trust a cached good snapshot', async () => {
      await monitor.check();
      fixtureName = 'logged-out';
      await expect(monitor.assertSubscriptionAuth()).rejects.toMatchObject({
        status: 'logged_out',
      });
    });
  });

  describe('schedule', () => {
    it('checks once on start, again after 30 minutes and not before', async () => {
      await monitor.start();
      expect(report).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(INTERVAL - 1);
      expect(report).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(report).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(INTERVAL);
      expect(report).toHaveBeenCalledTimes(3);
    });

    it('stop ends the schedule', async () => {
      await monitor.start();
      monitor.stop();
      await vi.advanceTimersByTimeAsync(INTERVAL * 3);
      expect(report).toHaveBeenCalledTimes(1);
    });

    it('honours a custom interval', async () => {
      monitor.stop();
      const m = new SubscriptionAuthMonitor({
        runCli,
        checkSettings,
        now: () => nowMs,
        report,
        log,
        intervalMs: 1000,
      });
      await m.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(report).toHaveBeenCalledTimes(2);
      m.stop();
    });
  });
});
