import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeHooksConfig, removeHooksConfig } from '../hooks-config.js';

const HUB = 'ws://hub.local:8080';
const EVENTS = [
  'SessionStart',
  'Stop',
  'Notification',
  'PreToolUse',
  'PostToolUse',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PermissionRequest',
  'StopFailure',
  'SessionEnd',
  'UserPromptSubmit',
];

interface Entry {
  type: string;
  url?: string;
  command?: string;
  timeout?: number;
  headers?: Record<string, string>;
  allowedEnvVars?: string[];
}
interface Group {
  matcher: string;
  hooks: Entry[];
}
interface Settings {
  hooks?: Record<string, Group[]>;
  [k: string]: unknown;
}

let dir: string;
let file: string;
const opts = () => ({ machineId: 'm1', settingsPath: file });
const read = (): Settings => JSON.parse(readFileSync(file, 'utf-8')) as Settings;

const userHook: Group = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user' }] };
const otherHttp: Group = {
  matcher: '',
  hooks: [{ type: 'http', url: 'http://other.example/hook', timeout: 5 }],
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'chq-hooks-'));
  file = path.join(dir, 'settings.json');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('writeHooksConfig', () => {
  it('creates a fresh file with all 12 events and env-reference headers', () => {
    process.env.CHQ_HOOK_TOKEN = 'super-secret-literal';
    try {
      writeHooksConfig(HUB, opts());
    } finally {
      delete process.env.CHQ_HOOK_TOKEN;
    }
    const raw = readFileSync(file, 'utf-8');
    expect(raw).not.toContain('super-secret-literal');
    const s = read();
    expect(Object.keys(s.hooks ?? {}).sort()).toEqual([...EVENTS].sort());
    const perm = s.hooks?.PermissionRequest?.[0]?.hooks[0];
    expect(perm?.url).toBe('http://hub.local:8080/hooks/permission-request');
    expect(perm?.timeout).toBe(300);
    expect(perm?.headers).toEqual({
      'x-hook-token': '${CHQ_HOOK_TOKEN}',
      'x-chq-machine': '${CHQ_MACHINE_ID}',
    });
    expect(perm?.allowedEnvVars).toEqual(['CHQ_HOOK_TOKEN', 'CHQ_MACHINE_ID']);
    expect(s.hooks?.Stop?.[0]?.hooks[0]?.timeout).toBe(10);
  });

  it('preserves user hooks and unrelated events and keys', () => {
    writeFileSync(
      file,
      JSON.stringify({
        theme: 'dark',
        hooks: { PreToolUse: [userHook], Stop: [otherHttp], UserPromptSubmit: [userHook] },
      }),
    );
    writeHooksConfig(HUB, opts());
    const s = read();
    expect(s.theme).toBe('dark');
    expect(s.hooks?.PreToolUse?.[0]).toEqual(userHook);
    expect(s.hooks?.PreToolUse).toHaveLength(2);
    expect(s.hooks?.Stop?.[0]).toEqual(otherHttp);
    expect(s.hooks?.Stop).toHaveLength(2);
    expect(s.hooks?.UserPromptSubmit?.[0]).toEqual(userHook);
    expect(s.hooks?.UserPromptSubmit).toHaveLength(2);
  });

  it('is idempotent', () => {
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [userHook] } }));
    writeHooksConfig(HUB, opts());
    const first = readFileSync(file, 'utf-8');
    writeHooksConfig(HUB, opts());
    expect(readFileSync(file, 'utf-8')).toBe(first);
  });

  it('replaces old claudeHQ entries when hubUrl changes', () => {
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [userHook] } }));
    writeHooksConfig(HUB, opts());
    writeHooksConfig('wss://new.hub:9000', opts());
    const s = read();
    for (const ev of EVENTS) {
      const urls = (s.hooks?.[ev] ?? []).flatMap((g) => g.hooks.map((h) => h.url ?? ''));
      expect(urls.filter((u) => u.includes('/hooks/'))).toHaveLength(1);
      expect(urls.some((u) => u.includes('hub.local'))).toBe(false);
    }
    expect(s.hooks?.Stop?.[0]).toEqual(userHook);
  });

  it('throws on corrupt JSON and leaves the file unchanged', () => {
    writeFileSync(file, '{ not json');
    expect(() => writeHooksConfig(HUB, opts())).toThrow(/not valid JSON/);
    expect(readFileSync(file, 'utf-8')).toBe('{ not json');
    expect(existsSync(file + '.tmp')).toBe(false);
  });
});

describe('removeHooksConfig', () => {
  it('leaves only user hooks', () => {
    writeFileSync(
      file,
      JSON.stringify({ model: 'x', hooks: { PreToolUse: [userHook], Stop: [otherHttp] } }),
    );
    writeHooksConfig(HUB, opts());
    removeHooksConfig(HUB, opts());
    const s = read();
    expect(s.model).toBe('x');
    expect(s.hooks).toEqual({ PreToolUse: [userHook], Stop: [otherHttp] });
  });

  it('drops the hooks key when nothing remains', () => {
    writeHooksConfig(HUB, opts());
    removeHooksConfig(HUB, opts());
    expect(read()).toEqual({});
  });

  it('throws on corrupt JSON without modifying it', () => {
    writeFileSync(file, 'oops');
    expect(() => removeHooksConfig(HUB, opts())).toThrow(/not valid JSON/);
    expect(readFileSync(file, 'utf-8')).toBe('oops');
  });
});
