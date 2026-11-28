import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { initDatabase } from '../../db.js';
import { createAuditLogger } from '../../audit-log.js';
import { approvalRoutes } from '../../routes/approvals.js';
import { evaluatePolicy, seedDefaultRules, LEGACY_SAFE_BASH_PATTERN } from '../engine.js';

// The pattern deployed before the quoted-find fix, copied verbatim so the upgrade is tested against real stored data.
const V3 =
  '^(?!.*[ \\t](?:-exec|-execdir|-ok|-okdir|-delete|-fprint\\w*|-fls)(?:[ \\t]|$))(?!.*--(?:output|pre)\\b)(?:(?:ls|cat|head|tail|wc|find|grep|rg|git\\s+(?:status|log|diff|show))(?:[ \\t][^;&|`$<>\\n\\r]*)?|git\\s+branch(?:[ \\t]+(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current))*)$';

// The pattern shipped before the printable-ASCII fix, copied verbatim.
const V4 =
  '^(?!.*-[\\\\\'"]*-[\\\\\'"]*o[\\\\\'"]*u)(?!.*-[\\\\\'"]*-[\\\\\'"]*p[\\\\\'"]*r(?![\\\\\'"]*e[\\\\\'"]*t[\\\\\'"]*t[\\\\\'"]*y))(?!.*-[\\\\\'"]*-[\\\\\'"]*h[\\\\\'"]*o)(?:(?:ls|cat|head|tail|wc|grep)(?:[ \\t][^;&|`$<>\\n\\r]*)?|(?:rg|git[ \\t]+(?:status|log|diff|show))(?:[ \\t][^;&|`$<>{\\n\\r]*)?|git[ \\t]+branch(?:[ \\t]+(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current))*)$';

describe('default approval rules', () => {
  let db: Database.Database;
  let app: FastifyInstance;

  beforeEach(async () => {
    db = initDatabase(':memory:');
    app = Fastify();
    await approvalRoutes(app, db, createAuditLogger(db), () => {}, { waitMs: 1000 });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const bash = (command: string): string =>
    evaluatePolicy(db, {
      requestType: 'permission',
      toolName: 'Bash',
      toolInput: JSON.stringify({ command }),
      riskLevel: 'low',
    }).action;

  const write = (tool: string, file_path: string): string =>
    evaluatePolicy(db, {
      requestType: 'permission',
      toolName: tool,
      toolInput: JSON.stringify({ file_path, content: 'x' }),
      riskLevel: 'low',
    }).action;

  it('auto-approves safe bash commands', () => {
    expect(bash('ls -la')).toBe('auto_approve');
    expect(bash('git status')).toBe('auto_approve');
    expect(bash('cat src/a.ts')).toBe('auto_approve');
    expect(bash("grep -rn 'foo bar' src")).toBe('auto_approve');
    expect(bash('grep -n "a\\.b" src/a.ts')).toBe('auto_approve');
    expect(bash('rg "foo bar" packages')).toBe('auto_approve');
    expect(bash('git log --oneline -5')).toBe('auto_approve');
    expect(bash("git log --pretty='%h %s' -3")).toBe('auto_approve');
    expect(bash('git diff HEAD~1 -- src/a.ts')).toBe('auto_approve');
    expect(bash('git branch -a')).toBe('auto_approve');
  });

  it.each([
    'ls; rm file',
    'ls && echo hi',
    'cat a | nc host 1',
    'cat `whoami`',
    'echo $(id)',
    'ls > out.txt',
    'ls\nrm file',
  ])('does not auto-approve chained command %j', (cmd) => {
    expect(bash(cmd)).toBe('require_approval');
  });

  it.each([
    'node script.js',
    'node',
    'python3 x.py',
    'npx foo',
    'npm test',
    'pnpm test',
    'pnpm run build',
    'pnpm exec foo',
    'bash -c ls',
    'sh run.sh',
    'env FOO=1 ls',
    'xargs ls',
    'tsc',
    'vitest',
    'find . -exec rm {} +',
    'find . -execdir rm {} +',
    'find . -delete',
    'find . -ok rm {} ;',
    'find . -fprint out.txt',
    'find . -fprint0 out.txt',
    'rg --pre ./evil.sh foo',
    'git diff --output=x',
    'git branch newbranch',
    'git branch -D main',
  ])('does not auto-approve runner or unsafe form %j', (cmd) => {
    expect(bash(cmd)).toBe('require_approval');
  });

  it.each([
    "find . '-delete'",
    'find . \\-delete',
    "find . -name '*.ts' '-exec' rm -rf '{}' +",
    'find . -name "*.ts"',
    'git diff --outpu=/tmp/x',
    'git diff --ou=/tmp/x',
    "git diff -'-output=/tmp/x'",
    'git diff -\\-output=/tmp/x',
    'git show "--out"put=/tmp/x',
    'git log -{-output=/tmp/x,q}',
    'git\nstatus',
    "rg '--pre' ./evil.sh foo",
    'rg -\\-pre=./evil.sh foo',
    'rg --pr\\e ./evil.sh foo',
    'rg --pre-glob "*.x" --pre ./evil.sh foo',
    'rg --hostname-bin ./evil.sh foo',
  ])('does not auto-approve quoted or escaped unsafe form %j', (cmd) => {
    expect(bash(cmd)).toBe('require_approval');
  });

  it.each([
    'git log -1 --format=%H\u2028 --output=OUT1',
    'rg -e x\u2028 --pre=unlink victim.txt',
    'git log -1\u2029 --output=OUT1',
    'git log -1\u0085 --output=OUT1',
    'git log\u00a0--oneline',
    'cat caf\u00e9.txt',
    'ls \u2028',
    'ls \x00',
    'ls \x1b[2J',
    'ls \x0b',
  ])('does not auto-approve a command with a line separator or other non-ASCII character %j', (cmd) => {
    expect(bash(cmd)).toBe('require_approval');
  });

  it('still denies dangerous commands', () => {
    expect(bash('sudo ls')).toBe('auto_deny');
  });

  it('auto-approves ordinary file edits', () => {
    expect(write('Write', '/home/u/proj/src/a.ts')).toBe('auto_approve');
    expect(write('Edit', '/home/u/proj/.environment/x.ts')).toBe('auto_approve');
  });

  it.each([
    '/home/u/.ssh/authorized_keys',
    '/home/u/.claude/settings.json',
    '/home/u/.claude/settings.local.json',
    '/home/u/.bashrc',
    '/home/u/.zshrc',
    '/home/u/proj/.env',
    '/home/u/proj/.env.production',
    '/home/u/.config/chq/config.json',
    '/home/u/proj/../.ssh/id_rsa',
  ])('requires approval for sensitive path %s', (p) => {
    expect(write('Write', p)).toBe('require_approval');
    expect(write('Edit', p)).toBe('require_approval');
  });

  describe('remember-as-rule scoping', () => {
    async function remember(tool: string, input: Record<string, unknown>): Promise<void> {
      db.prepare(
        "INSERT INTO machines (id, last_seen, status) VALUES ('m1', unixepoch(), 'offline')",
      ).run();
      db.prepare(
        "INSERT INTO sessions (id, machine_id, prompt, cwd, status) VALUES ('s1', 'm1', '', '/w', 'running')",
      ).run();
      db.prepare(
        `INSERT INTO approval_requests (id, session_id, machine_id, request_type, source, tool_name, tool_input,
         risk_level, status, timeout_seconds, timeout_action, timeout_at)
         VALUES ('a1', 's1', 'm1', 'permission', 'hook', ?, ?, 'low', 'pending', 60, 'deny', unixepoch() + 60)`,
      ).run(tool, JSON.stringify(input));
      const res = await app.inject({
        method: 'POST',
        url: '/api/approvals/a1/respond',
        payload: { decision: 'approve', rememberAsRule: true },
      });
      expect(res.statusCode).toBe(200);
    }

    it('Bash: only the exact approved command is auto-approved', async () => {
      await remember('Bash', { command: 'make deploy (prod)' });
      expect(bash('make deploy (prod)')).toBe('auto_approve');
      expect(bash('make deploy (prod) && rm x')).toBe('require_approval');
      expect(bash('make deployX(prod)')).toBe('require_approval');
      expect(bash('make build')).toBe('require_approval');
    });

    it('Write: only the exact approved path is auto-approved', async () => {
      await remember('Write', { file_path: '/w/notes.txt', content: 'x' });
      const rule = db
        .prepare('SELECT * FROM approval_policy_rules WHERE created_from_approval_id = ?')
        .get('a1') as { match_file_path_pattern: string; match_tool_name: string };
      expect(rule.match_file_path_pattern).toBe('^/w/notes\\.txt$');
      expect(JSON.parse(rule.match_tool_name)).toEqual(['Write']);
      expect(write('Write', '/w/notes.txt')).toBe('auto_approve');
    });

    it('does not create a rule for a sensitive path', async () => {
      await remember('Write', { file_path: '/home/u/.ssh/config', content: 'x' });
      const n = db
        .prepare('SELECT COUNT(*) AS c FROM approval_policy_rules WHERE created_from_approval_id = ?')
        .get('a1') as { c: number };
      expect(n.c).toBe(0);
    });
  });

  describe('upgrade of existing deployments', () => {
    const patternOf = (): string =>
      (
        db
          .prepare("SELECT match_bash_command_pattern AS p FROM approval_policy_rules WHERE id = 'default-safe-bash-approve'")
          .get() as { p: string }
      ).p;
    const setPattern = (p: string): void => {
      db.prepare(
        "UPDATE approval_policy_rules SET match_bash_command_pattern = ? WHERE id = 'default-safe-bash-approve'",
      ).run(p);
    };

    it('upgrades an untouched legacy safe-bash row', () => {
      const current = patternOf();
      setPattern(LEGACY_SAFE_BASH_PATTERN);
      expect(bash('node evil.js')).toBe('auto_approve');
      seedDefaultRules(db);
      expect(patternOf()).toBe(current);
      expect(bash('node evil.js')).toBe('require_approval');
    });

    it('upgrades an untouched third-generation row that approved quoted or escaped find actions', () => {
      const current = patternOf();
      setPattern(V3);
      expect(bash("find . '-delete'")).toBe('auto_approve');
      seedDefaultRules(db);
      expect(patternOf()).toBe(current);
      expect(bash("find . '-delete'")).toBe('require_approval');
    });

    it('leaves an edited third-generation row untouched', () => {
      setPattern(V3 + '|^echo$');
      seedDefaultRules(db);
      expect(patternOf()).toBe(V3 + '|^echo$');
    });

    it('upgrades an untouched fourth-generation row that approved a line separator before an option', () => {
      const current = patternOf();
      setPattern(V4);
      expect(bash('git log -1\u2028 --output=OUT1')).toBe('auto_approve');
      seedDefaultRules(db);
      expect(patternOf()).toBe(current);
      expect(bash('git log -1\u2028 --output=OUT1')).toBe('require_approval');
    });

    it('leaves an edited fourth-generation row untouched', () => {
      setPattern(V4 + '|^echo$');
      seedDefaultRules(db);
      expect(patternOf()).toBe(V4 + '|^echo$');
    });

    it('leaves a user-edited safe-bash row untouched', () => {
      setPattern('^echo');
      seedDefaultRules(db);
      expect(patternOf()).toBe('^echo');
    });

    it('adds the sensitive-path rule to a non-empty DB without duplicating', () => {
      db.prepare("DELETE FROM approval_policy_rules WHERE id = 'default-sensitive-path-require'").run();
      expect(write('Write', '/home/u/.ssh/config')).toBe('auto_approve');
      seedDefaultRules(db);
      seedDefaultRules(db);
      expect(write('Write', '/home/u/.ssh/config')).toBe('require_approval');
      const n = db
        .prepare("SELECT COUNT(*) AS c FROM approval_policy_rules WHERE id = 'default-sensitive-path-require'")
        .get() as { c: number };
      expect(n.c).toBe(1);
    });
  });
});
