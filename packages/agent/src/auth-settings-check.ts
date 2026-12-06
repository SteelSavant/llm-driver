import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { isPaidAuthEnvVar } from '@chq/shared';

export interface AuthSettingsFinding {
  /** Absolute path of the settings file. */
  file: string;
  /** `apiKeyHelper`, `env.<NAME>`, or '' for whole-file problems. */
  key: string;
  reason: 'api_key_helper' | 'paid_auth_env' | 'invalid' | 'unreadable';
}

export interface AuthSettingsReport {
  unsafe: boolean;
  findings: AuthSettingsFinding[];
}

export interface AuthSettingsDeps {
  /** Returns file contents, or null when the file does not exist (ENOENT/ENOTDIR). Throws on other errors. */
  readFile: (path: string) => string | null;
}

const settingsSchema = z
  .object({
    apiKeyHelper: z.unknown().optional(),
    env: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

/** Real filesystem reads; only the daemon uses this, tests inject their own. */
export const defaultAuthSettingsDeps: AuthSettingsDeps = {
  readFile: (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw err;
    }
  },
};

/**
 * The `claude` config directory: CLAUDE_CONFIG_DIR when set, else `~/.claude`.
 * @param env - process environment
 * @param homeDir - the user's home directory
 * @returns the config directory path
 */
export function claudeConfigDir(env: NodeJS.ProcessEnv, homeDir: string): string {
  const dir = env.CLAUDE_CONFIG_DIR;
  return dir ? dir : join(homeDir, '.claude');
}

/**
 * The settings files `claude` reads: user settings, plus project and local settings per project dir.
 * @param configDir - the `claude` config directory
 * @param projectDirs - directories `claude` may be launched in
 * @returns de-duplicated absolute paths
 */
export function claudeSettingsPaths(configDir: string, projectDirs: readonly string[]): string[] {
  const paths = [join(configDir, 'settings.json')];
  for (const dir of projectDirs) {
    paths.push(join(dir, '.claude', 'settings.json'), join(dir, '.claude', 'settings.local.json'));
  }
  return [...new Set(paths)];
}

function checkOne(file: string, deps: AuthSettingsDeps): AuthSettingsFinding[] {
  let text: string | null;
  try {
    text = deps.readFile(file);
  } catch {
    return [{ file, key: '', reason: 'unreadable' }];
  }
  if (text === null) return [];

  let parsed: z.infer<typeof settingsSchema>;
  try {
    parsed = settingsSchema.parse(JSON.parse(text));
  } catch {
    return [{ file, key: '', reason: 'invalid' }];
  }

  const findings: AuthSettingsFinding[] = [];
  if (parsed.apiKeyHelper !== undefined && parsed.apiKeyHelper !== null) {
    findings.push({ file, key: 'apiKeyHelper', reason: 'api_key_helper' });
  }
  for (const name of Object.keys(parsed.env ?? {})) {
    if (isPaidAuthEnvVar(name))
      findings.push({ file, key: `env.${name}`, reason: 'paid_auth_env' });
  }
  return findings;
}

/**
 * Looks for `claude` settings that would switch it to paid auth. Unreadable or invalid files count as unsafe.
 * @param paths - settings files to inspect
 * @param deps - injected file reader
 * @returns whether any file is unsafe, with each finding
 */
export function checkClaudeSettings(
  paths: readonly string[],
  deps: AuthSettingsDeps,
): AuthSettingsReport {
  const findings = paths.flatMap((file) => checkOne(file, deps));
  return { unsafe: findings.length > 0, findings };
}
