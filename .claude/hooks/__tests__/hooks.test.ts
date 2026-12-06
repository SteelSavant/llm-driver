import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const hooksDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(hooksDir, '../..');

function runHook(
  script: string,
  stdin: string,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync('bash', [path.join(hooksDir, script)], {
    input: stdin,
    env: { ...process.env, CLAUDE_PROJECT_DIR: repoRoot, ...extraEnv },
    encoding: 'utf8',
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

const payload = (filePath: string): string =>
  JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: filePath },
  });

const prettierCheck = (file: string): number | null =>
  spawnSync(path.join(repoRoot, 'node_modules/.bin/prettier'), ['--check', file], {
    encoding: 'utf8',
  }).status;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('pre-edit-guard.sh', () => {
  it.each([
    ['/x/pnpm-lock.yaml', 'pnpm-lock.yaml'],
    ['/x/pnpm-workspace.yaml', 'pnpm-workspace.yaml'],
    ['/x/turbo.json', 'turbo.json'],
    ['/repo/.claude/settings.json', '.claude/settings.json'],
  ])('blocks %s with exit 2 and a stderr message', (filePath, name) => {
    const res = runHook('pre-edit-guard.sh', payload(filePath));
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('BLOCKED');
    expect(res.stderr).toContain(name);
    expect(res.stdout).toBe('');
  });

  it.each(['/x/src/index.ts', '/x/other/settings.json'])('allows %s', (filePath) => {
    const res = runHook('pre-edit-guard.sh', payload(filePath));
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('');
    expect(res.stderr).toBe('');
  });

  it.each([
    ['empty stdin', ''],
    ['invalid JSON', 'not json {'],
    ['payload without tool_input', '{"tool_name":"Edit"}'],
    ['non-string file_path', '{"tool_input":{"file_path":42}}'],
  ])('exits 0 on %s', (_name, stdin) => {
    const res = runHook('pre-edit-guard.sh', stdin);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('');
    expect(res.stderr).toBe('');
  });

  it('ignores the old CLAUDE_TOOL_INPUT env var', () => {
    const res = runHook('pre-edit-guard.sh', payload('/x/src/index.ts'), {
      CLAUDE_TOOL_INPUT: JSON.stringify({ file_path: '/x/turbo.json' }),
    });
    expect(res.status).toBe(0);
  });
});

describe('post-edit-format.sh', () => {
  it.each([
    ['bad.ts', 'const  x = {a:1,b:2}\n'],
    ['bad.json', '{"a":1,   "b":[1,2]}\n'],
    ['bad.css', 'a{color:red;margin:0}\n'],
    ['bad.html', '<div><p>hi</p>   <span>x</span></div>\n'],
  ])('leaves a badly formatted %s file Prettier-clean', (name, bad) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hook-format-'));
    tempDirs.push(dir);
    const file = path.join(dir, name);
    writeFileSync(file, bad);
    expect(prettierCheck(file)).not.toBe(0);

    const res = runHook('post-edit-format.sh', payload(file));

    expect(res.status).toBe(0);
    expect(readFileSync(file, 'utf8')).not.toBe(bad);
    expect(prettierCheck(file)).toBe(0);
  });

  it('exits 0 and leaves the file unchanged when Prettier fails on a syntax error', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hook-format-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'broken.ts');
    writeFileSync(file, 'const = ;\n');

    const res = runHook('post-edit-format.sh', payload(file));

    expect(res.status).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('const = ;\n');
  });

  it('exits 0 silently when prettier is not installed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hook-format-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'bad.ts');
    writeFileSync(file, 'const  x = {a:1}\n');

    const res = runHook('post-edit-format.sh', payload(file), { CLAUDE_PROJECT_DIR: dir });

    expect(res.status).toBe(0);
    expect(res.stderr).toBe('');
    expect(readFileSync(file, 'utf8')).toBe('const  x = {a:1}\n');
  });

  it('leaves other file types untouched', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hook-format-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'notes.md');
    const content = '#   Title\n\n\n\n*   item\n';
    writeFileSync(file, content);

    const res = runHook('post-edit-format.sh', payload(file));

    expect(res.status).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('exits 0 on empty stdin', () => {
    expect(runHook('post-edit-format.sh', '').status).toBe(0);
  });
});

describe('post-edit-lint.sh', () => {
  // ESLint resolves its flat config from the repo, so the file must live inside it.
  function repoTempFile(name: string, content: string): string {
    const dir = mkdtempSync(path.join(repoRoot, '.hook-test-'));
    tempDirs.push(dir);
    const file = path.join(dir, name);
    writeFileSync(file, content);
    return file;
  }

  it('reports remaining lint errors on stderr with exit 2', () => {
    const file = repoTempFile('bad.ts', 'const x: any = 1;\nexport { x };\n');
    const res = runHook('post-edit-lint.sh', payload(file));
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('no-explicit-any');
  });

  it('exits 0 silently for a clean file', () => {
    const file = repoTempFile('ok.ts', 'const x = 1;\nexport { x };\n');
    const res = runHook('post-edit-lint.sh', payload(file));
    expect(res.status).toBe(0);
    expect(res.stderr).toBe('');
  });

  it('skips file types it does not handle', () => {
    // .mjs is linted by ESLint (TS syntax is a parse error) but not by the hook.
    const file = repoTempFile('bad.mjs', 'const x: any = 1;\n');
    const direct = spawnSync(
      path.join(repoRoot, 'node_modules/.bin/eslint'),
      ['--no-warn-ignored', file],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(direct.status).not.toBe(0);

    const res = runHook('post-edit-lint.sh', payload(file));
    expect(res.status).toBe(0);
    expect(res.stderr).toBe('');
  });

  it('exits 0 silently when eslint is not installed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hook-lint-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'bad.ts');
    writeFileSync(file, 'const x: any = 1;\nexport { x };\n');
    const res = runHook('post-edit-lint.sh', payload(file), { CLAUDE_PROJECT_DIR: dir });
    expect(res.status).toBe(0);
    expect(res.stderr).toBe('');
  });

  it('exits 0 on empty stdin', () => {
    expect(runHook('post-edit-lint.sh', '').status).toBe(0);
  });
});

describe('.claude/settings.json', () => {
  const settings = JSON.parse(
    readFileSync(path.join(repoRoot, '.claude/settings.json'), 'utf8'),
  ) as {
    permissions: { allow: string[] };
  };

  it.each(['Bash(git push', 'Bash(git pull', 'Bash(gh pr', 'Bash(gh api'])(
    'does not allow %s',
    (prefix) => {
      expect(settings.permissions.allow.filter((e) => e.startsWith(prefix))).toEqual([]);
    },
  );

  it('keeps the other allowed commands', () => {
    expect(settings.permissions.allow).toContain('Bash(git commit *)');
    expect(settings.permissions.allow).toContain('Bash(gh issue *)');
  });

  it('has the hook scripts present', () => {
    for (const s of ['pre-edit-guard.sh', 'post-edit-format.sh', 'post-edit-lint.sh', 'lib.sh']) {
      expect(existsSync(path.join(hooksDir, s))).toBe(true);
    }
  });
});
