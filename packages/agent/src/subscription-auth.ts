import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { AuthStatus } from '@chq/shared';
import { childEnv } from './child-env.js';

export interface AuthCliResult {
  stdout: string;
  exitCode: number | null;
}

/** Runs `claude auth status --json`. Resolves with stdout and exit code even on non-zero exit; rejects on spawn error or timeout. */
export type AuthCliRunner = (opts: { cwd?: string }) => Promise<AuthCliResult>;

const AUTH_CLI_TIMEOUT_MS = 15_000;
const AUTH_CLI_MAX_BUFFER = 1024 * 1024;

/**
 * Builds the runner for `claude auth status --json`. It uses `childEnv()` so the CLI sees what a launched session sees.
 * The CLI exits 1 when logged out but still prints JSON, so a non-zero exit is not an error.
 * @param claudeBinary - path or name of the `claude` executable
 * @returns the runner
 */
export function defaultAuthCliRunner(claudeBinary: string): AuthCliRunner {
  return ({ cwd }) =>
    new Promise((resolve, reject) => {
      execFile(
        claudeBinary,
        ['auth', 'status', '--json'],
        { cwd, env: childEnv(), timeout: AUTH_CLI_TIMEOUT_MS, maxBuffer: AUTH_CLI_MAX_BUFFER },
        (err, stdout) => {
          if (!err) {
            resolve({ stdout, exitCode: 0 });
            return;
          }
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          // A numeric code means the process ran and exited non-zero; a string code or a kill is a spawn error or timeout.
          if (typeof e.code === 'number' && !e.killed) {
            resolve({ stdout, exitCode: e.code });
            return;
          }
          reject(err);
        },
      );
    });
}

const cliAuthStatusSchema = z
  .object({
    loggedIn: z.boolean(),
    authMethod: z.string(),
    apiProvider: z.string().optional(),
    apiKeySource: z.string().optional(),
  })
  .passthrough();

/**
 * Classifies the output of `claude auth status --json`. Anything unexpected is `unknown`, so it is never launched on.
 * @param result - stdout and exit code of the CLI; the exit code is ignored
 * @returns the auth status
 */
export function classifyAuthStatus(result: AuthCliResult): AuthStatus {
  let json: unknown;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    return 'unknown';
  }
  const parsed = cliAuthStatusSchema.safeParse(json);
  if (!parsed.success) return 'unknown';
  const { loggedIn, authMethod, apiProvider, apiKeySource } = parsed.data;

  if ((apiProvider !== undefined && apiProvider !== 'firstParty') || authMethod === 'third_party') {
    return 'cloud_provider';
  }
  if (!loggedIn || authMethod === 'none') return 'logged_out';
  // An API key in reach overrides a claude.ai login, so it counts even beside one.
  if (apiKeySource !== undefined || authMethod === 'api_key' || authMethod === 'api_key_helper') {
    return 'api_key';
  }
  if (authMethod === 'claude.ai') return 'subscription';
  return 'unknown';
}

/**
 * Runs the CLI auth check and classifies it.
 * @param run - injected CLI runner
 * @param cwd - directory to run in
 * @returns the status; `unknown` when the runner fails
 */
export async function checkCliAuthStatus(run: AuthCliRunner, cwd?: string): Promise<AuthStatus> {
  try {
    return classifyAuthStatus(await run({ cwd }));
  } catch {
    return 'unknown';
  }
}

export interface AuthSnapshot {
  status: AuthStatus;
  authUnsafe: boolean;
  /** epoch seconds */
  checkedAt: number;
}

export class SubscriptionAuthError extends Error {
  readonly name = 'SubscriptionAuthError';
  readonly status: AuthStatus;
  readonly authUnsafe: boolean;

  constructor(snapshot: Pick<AuthSnapshot, 'status' | 'authUnsafe'>) {
    super(
      `Subscription auth required: status is ${snapshot.status}, auth_unsafe is ${String(snapshot.authUnsafe)}`,
    );
    this.status = snapshot.status;
    this.authUnsafe = snapshot.authUnsafe;
  }
}

/**
 * Throws unless the snapshot shows a subscription login on a machine that isn't auth_unsafe.
 * @param snapshot - the auth check result
 */
export function assertSubscription(snapshot: AuthSnapshot): void {
  if (snapshot.status !== 'subscription' || snapshot.authUnsafe) {
    throw new SubscriptionAuthError(snapshot);
  }
}

interface MonitorLog {
  error: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  info: (obj: object, msg: string) => void;
}

export interface SubscriptionAuthMonitorDeps {
  runCli: AuthCliRunner;
  /** The settings check for the given project dirs; returns unsafe. Throwing counts as unsafe. */
  checkSettings: (projectDirs: readonly string[]) => boolean;
  defaultCwd?: string;
  /** epoch ms */
  now: () => number;
  report: (snapshot: AuthSnapshot) => void;
  log: MonitorLog;
  /** Default 30 minutes. */
  intervalMs?: number;
}

const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;

/** Checks the subscription login on a schedule and on demand, and reports each result. */
export class SubscriptionAuthMonitor {
  private readonly deps: SubscriptionAuthMonitorDeps;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last: AuthSnapshot | null = null;

  constructor(deps: SubscriptionAuthMonitorDeps) {
    this.deps = deps;
  }

  /** Checks now, then every interval. */
  async start(): Promise<AuthSnapshot> {
    this.stop();
    this.timer = setInterval(() => {
      void this.check();
    }, this.deps.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.timer.unref();
    return this.check();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs one check. Never rejects. */
  async check(projectDir?: string): Promise<AuthSnapshot> {
    const { runCli, checkSettings, defaultCwd, now, report, log } = this.deps;
    const status = await checkCliAuthStatus(runCli, projectDir ?? defaultCwd);
    const dirs = [...new Set([defaultCwd, projectDir].filter((d): d is string => d !== undefined))];
    let authUnsafe: boolean;
    try {
      authUnsafe = checkSettings(dirs);
    } catch (err) {
      log.error({ err }, 'claude settings check failed: machine is auth_unsafe');
      authUnsafe = true;
    }
    const snapshot: AuthSnapshot = { status, authUnsafe, checkedAt: Math.floor(now() / 1000) };
    this.last = snapshot;
    if (status !== 'subscription' || authUnsafe) {
      log.error(
        { status, authUnsafe },
        'subscription auth check failed: driven sessions are refused',
      );
    }
    report(snapshot);
    return snapshot;
  }

  latest(): AuthSnapshot | null {
    return this.last;
  }

  /** Always runs a fresh check; never trusts the cached snapshot. */
  async assertSubscriptionAuth(projectDir?: string): Promise<void> {
    assertSubscription(await this.check(projectDir));
  }
}
