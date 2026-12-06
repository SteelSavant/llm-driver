import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import {
  checkClaudeSettings,
  claudeConfigDir,
  claudeSettingsPaths,
  type AuthSettingsDeps,
} from '../auth-settings-check.js';

const files = (map: Record<string, string | Error>): AuthSettingsDeps => ({
  readFile: (path) => {
    const v = map[path];
    if (v === undefined) return null;
    if (v instanceof Error) throw v;
    return v;
  },
});

describe('checkClaudeSettings', () => {
  it('is safe when no settings file exists', () => {
    expect(checkClaudeSettings(['/a', '/b'], files({}))).toEqual({ unsafe: false, findings: [] });
  });

  it('is safe for clean settings with other keys and safe env', () => {
    const r = checkClaudeSettings(
      ['/a'],
      files({
        '/a': JSON.stringify({ model: 'opus', env: { FOO: '1', CLAUDE_CODE_OAUTH_TOKEN: 't' } }),
      }),
    );
    expect(r).toEqual({ unsafe: false, findings: [] });
  });

  it('is safe for an empty object', () => {
    expect(checkClaudeSettings(['/a'], files({ '/a': '{}' })).unsafe).toBe(false);
  });

  it('flags apiKeyHelper', () => {
    const r = checkClaudeSettings(
      ['/a'],
      files({ '/a': JSON.stringify({ apiKeyHelper: '/bin/key.sh' }) }),
    );
    expect(r.unsafe).toBe(true);
    expect(r.findings).toEqual([{ file: '/a', key: 'apiKeyHelper', reason: 'api_key_helper' }]);
  });

  it('ignores a null apiKeyHelper', () => {
    expect(checkClaudeSettings(['/a'], files({ '/a': '{"apiKeyHelper":null}' })).unsafe).toBe(
      false,
    );
  });

  it('flags paid env vars regardless of value', () => {
    const r = checkClaudeSettings(
      ['/a'],
      files({
        '/a': JSON.stringify({
          env: {
            ANTHROPIC_API_KEY: '',
            CLAUDE_CODE_USE_BEDROCK: '0',
            ANTHROPIC_MODEL: 'x',
            OK: '1',
          },
        }),
      }),
    );
    expect(r.unsafe).toBe(true);
    expect(r.findings.map((f) => f.key).sort()).toEqual([
      'env.ANTHROPIC_API_KEY',
      'env.ANTHROPIC_MODEL',
      'env.CLAUDE_CODE_USE_BEDROCK',
    ]);
    expect(r.findings.every((f) => f.reason === 'paid_auth_env')).toBe(true);
  });

  it('flags invalid JSON', () => {
    const r = checkClaudeSettings(['/a'], files({ '/a': '{nope' }));
    expect(r).toEqual({ unsafe: true, findings: [{ file: '/a', key: '', reason: 'invalid' }] });
  });

  it('flags a non-object top level', () => {
    expect(checkClaudeSettings(['/a'], files({ '/a': '[]' })).findings[0]?.reason).toBe('invalid');
  });

  it('flags env that is not an object', () => {
    expect(checkClaudeSettings(['/a'], files({ '/a': '{"env":"x"}' })).findings[0]?.reason).toBe(
      'invalid',
    );
  });

  it('flags a throwing read as unreadable', () => {
    const r = checkClaudeSettings(['/a'], files({ '/a': new Error('EACCES') }));
    expect(r).toEqual({ unsafe: true, findings: [{ file: '/a', key: '', reason: 'unreadable' }] });
  });

  it('aggregates findings across files', () => {
    const r = checkClaudeSettings(
      ['/a', '/b', '/c'],
      files({
        '/a': '{"apiKeyHelper":"x"}',
        '/b': '{}',
        '/c': '{"env":{"ANTHROPIC_BASE_URL":"u"}}',
      }),
    );
    expect(r.findings.map((f) => f.file)).toEqual(['/a', '/c']);
  });
});

describe('claudeConfigDir', () => {
  it('honours CLAUDE_CONFIG_DIR', () => {
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: '/cfg' }, '/home/u')).toBe('/cfg');
  });

  it('falls back to ~/.claude when unset or empty', () => {
    expect(claudeConfigDir({}, '/home/u')).toBe(join('/home/u', '.claude'));
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: '' }, '/home/u')).toBe(join('/home/u', '.claude'));
  });
});

describe('claudeSettingsPaths', () => {
  it('lists user settings then project settings and local settings', () => {
    expect(claudeSettingsPaths('/cfg', ['/proj'])).toEqual([
      join('/cfg', 'settings.json'),
      join('/proj', '.claude', 'settings.json'),
      join('/proj', '.claude', 'settings.local.json'),
    ]);
  });

  it('de-duplicates', () => {
    const paths = claudeSettingsPaths('/proj/.claude', ['/proj', '/proj']);
    expect(paths).toEqual([
      join('/proj/.claude', 'settings.json'),
      join('/proj', '.claude', 'settings.local.json'),
    ]);
  });
});
