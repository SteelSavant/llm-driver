import os from 'node:os';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import type { DrivenLaunchErrorReason } from '@chq/shared';
import { isWithinRoot } from './attach-pool.js';
import { startBackgroundSession } from './agent-view.js';

/** Settings file content passed with --settings to every driven session. */
export const DRIVEN_SETTINGS = {
  autoContinueAtUsageLimit: false,
  env: { LLM_DRIVER: '1' },
} as const;
/** Extra env for the `claude --bg` process (merged through childEnv, so paid-auth vars stay stripped). */
export const DRIVEN_ENV = { LLM_DRIVER: '1' } as const;

const MAX_MESSAGE_CHARS = 500;

/** @returns `<home>/.chq/driven-settings.json` */
export function defaultDrivenSettingsPath(home: string = os.homedir()): string {
  return path.join(home, '.chq', 'driven-settings.json');
}

export interface DrivenLaunchDeps {
  /** Project root the cwd must be inside (agent config defaultCwd). Undefined rejects every launch. */
  projectRoot: string | undefined;
  assertSubscriptionAuth: (projectDir: string) => Promise<void>;
  /** Writes the settings JSON to the path (creating the directory), mode 0600. */
  writeSettings: (path: string, content: string) => Promise<void>;
  settingsPath: string;
  /** startBackgroundSession bound to the claude binary. */
  startBackground: (opts: {
    prompt: string;
    cwd: string;
    extraArgs: string[];
    env: Record<string, string>;
  }) => Promise<{ sessionId?: string; name?: string }>;
}

export type DrivenLaunchOutcome =
  | { ok: true; sessionId: string }
  | { ok: false; reason: DrivenLaunchErrorReason; message: string };

function fail(reason: DrivenLaunchErrorReason, message: string): DrivenLaunchOutcome {
  return { ok: false, reason, message: message.slice(0, MAX_MESSAGE_CHARS) };
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Starts a driven background session: cwd check, fresh subscription-auth check, settings file
 * (usage-limit auto-continue off, LLM_DRIVER=1), then `claude --bg --settings <file> -- <prompt>`.
 * Never throws; every failure is an outcome. Nothing runs after a failed check.
 */
export async function launchDrivenSession(
  req: { prompt: string; cwd: string },
  deps: DrivenLaunchDeps,
): Promise<DrivenLaunchOutcome> {
  if (!deps.projectRoot || !isWithinRoot(deps.projectRoot, req.cwd)) {
    return fail('rejected', 'cwd is outside the allowed project root');
  }
  try {
    await deps.assertSubscriptionAuth(req.cwd);
  } catch (err) {
    return fail('auth', errorMessage(err, 'subscription auth check failed'));
  }
  try {
    await deps.writeSettings(deps.settingsPath, JSON.stringify(DRIVEN_SETTINGS));
  } catch (err) {
    return fail('start', errorMessage(err, 'could not write driven settings'));
  }
  let res: { sessionId?: string; name?: string };
  try {
    res = await deps.startBackground({
      prompt: req.prompt,
      cwd: req.cwd,
      extraArgs: ['--settings', deps.settingsPath],
      env: { ...DRIVEN_ENV },
    });
  } catch (err) {
    return fail('start', errorMessage(err, 'claude --bg failed'));
  }
  if (!res.sessionId) return fail('unresolved', 'could not resolve the new session id');
  return { ok: true, sessionId: res.sessionId };
}

/** Production dependencies: real file write and `startBackgroundSession` bound to the claude binary. */
export function defaultDrivenLaunchDeps(opts: {
  projectRoot?: string;
  claudeBinary?: string;
  assertSubscriptionAuth: (projectDir: string) => Promise<void>;
  settingsPath?: string;
}): DrivenLaunchDeps {
  return {
    projectRoot: opts.projectRoot,
    assertSubscriptionAuth: opts.assertSubscriptionAuth,
    settingsPath: opts.settingsPath ?? defaultDrivenSettingsPath(),
    writeSettings: async (file, content) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content, { mode: 0o600 });
    },
    startBackground: (o) => startBackgroundSession({ ...o, claudeBinary: opts.claudeBinary }),
  };
}
