import { posix } from 'node:path';
import type Database from 'better-sqlite3';
import type { ApprovalPolicyRule } from '@chq/shared';
import { explainRisk } from './risk-classifier.js';

// Prepared statement cache keyed by Database instance — compiled once per db
const listRulesStmtCache = new WeakMap<Database.Database, Database.Statement>();
const countRulesStmtCache = new WeakMap<Database.Database, Database.Statement>();

function getListRulesStmt(db: Database.Database): Database.Statement {
  const cached = listRulesStmtCache.get(db);
  if (cached) return cached;
  const stmt = db.prepare('SELECT * FROM approval_policy_rules WHERE enabled = 1 ORDER BY priority ASC');
  listRulesStmtCache.set(db, stmt);
  return stmt;
}

function getCountRulesStmt(db: Database.Database): Database.Statement {
  const cached = countRulesStmtCache.get(db);
  if (cached) return cached;
  const stmt = db.prepare('SELECT COUNT(*) as c FROM approval_policy_rules');
  countRulesStmtCache.set(db, stmt);
  return stmt;
}

/** Paths Write/Edit must never auto-approve: ssh, claude settings, shell rc, .env*, chq config. */
export const SENSITIVE_PATH_PATTERN =
  '(^|/)\\.ssh(/|$)|(^|/)\\.claude/settings[^/]*$|(^|/)\\.(bashrc|bash_profile|bash_login|bash_logout|profile|zshrc|zshenv|zprofile|zlogin|zlogout)$|(^|/)\\.config/fish/config\\.fish$|(^|/)\\.env[^/]*$|(^|/)\\.config/chq(/|$)';

function parseToolInput(toolInput: string | undefined): Record<string, unknown> | null {
  if (!toolInput) return null;
  try {
    const v: unknown = JSON.parse(toolInput);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Returns tool_input.command from a JSON-encoded tool input, or null. */
export function extractBashCommand(toolInput: string | undefined): string | null {
  const c = parseToolInput(toolInput)?.command;
  return typeof c === 'string' ? c : null;
}

/** Returns tool_input.file_path (normalized) from a JSON-encoded tool input, or null. */
export function extractFilePath(toolInput: string | undefined): string | null {
  const p = parseToolInput(toolInput)?.file_path;
  return typeof p === 'string' ? posix.normalize(p) : null;
}

export interface PolicyResult {
  action: 'auto_approve' | 'auto_deny' | 'require_approval';
  ruleId: string | null;
  timeoutOverride: number | null;
  reason: string;
}

export function evaluatePolicy(
  db: Database.Database,
  request: {
    requestType: string;
    toolName?: string;
    toolInput?: string;
    riskLevel: string;
    sessionTags?: string[];
  },
): PolicyResult {
  const rules = getListRulesStmt(db).all() as Record<string, unknown>[];

  for (const row of rules) {
    if (matchesRule(row, request)) {
      return {
        action: row.action as 'auto_approve' | 'auto_deny' | 'require_approval',
        ruleId: row.id as string,
        timeoutOverride: (row.timeout_override_seconds as number) ?? null,
        reason: ruleReason(row),
      };
    }
  }

  return {
    action: 'require_approval',
    ruleId: null,
    timeoutOverride: null,
    reason: `No rule matched; ${explainRisk(request.requestType, request.toolName, request.toolInput)}`,
  };
}

const ACTION_PHRASE: Record<string, string> = {
  auto_approve: 'auto-approves',
  auto_deny: 'auto-denies',
  require_approval: 'requires approval',
};

function ruleReason(row: Record<string, unknown>): string {
  const name = typeof row.name === 'string' && row.name ? row.name : String(row.id);
  const action = ACTION_PHRASE[String(row.action)] ?? String(row.action);
  return `Rule "${name}" ${action}`.slice(0, 200);
}

function matchesRule(
  rule: Record<string, unknown>,
  request: {
    requestType: string;
    toolName?: string;
    toolInput?: string;
    riskLevel: string;
    sessionTags?: string[];
  },
): boolean {
  // Match request type
  if (rule.match_request_type) {
    const types = JSON.parse(rule.match_request_type as string) as string[];
    if (!types.includes(request.requestType)) return false;
  }

  // Match tool name
  if (rule.match_tool_name) {
    const names = JSON.parse(rule.match_tool_name as string) as string[];
    if (!request.toolName || !names.includes(request.toolName)) return false;
  }

  // Match bash command pattern
  if (rule.match_bash_command_pattern && request.toolInput) {
    try {
      const regex = new RegExp(rule.match_bash_command_pattern as string);
      const subject = extractBashCommand(request.toolInput) ?? request.toolInput;
      if (!regex.test(subject)) return false;
    } catch {
      return false;
    }
  } else if (rule.match_bash_command_pattern && !request.toolInput) {
    return false;
  }

  // Match file path pattern (Write/Edit tool_input.file_path)
  if (rule.match_file_path_pattern) {
    const filePath = extractFilePath(request.toolInput);
    if (!filePath) return false;
    try {
      if (!new RegExp(rule.match_file_path_pattern as string).test(filePath)) return false;
    } catch {
      return false;
    }
  }

  // Match risk level
  if (rule.match_risk_level) {
    const levels = JSON.parse(rule.match_risk_level as string) as string[];
    if (!levels.includes(request.riskLevel)) return false;
  }

  // Match session tags
  if (rule.match_session_tags) {
    const requiredTags = JSON.parse(rule.match_session_tags as string) as string[];
    const hasTags = request.sessionTags ?? [];
    if (!requiredTags.every((t) => hasTags.includes(t))) return false;
  }

  return true;
}

/** Safe-bash patterns previously shipped; upgraded in place when untouched. */
export const LEGACY_SAFE_BASH_PATTERN =
  '^(ls|cat|head|tail|wc|find|grep|rg|git\\s+(status|log|diff|branch|show)|npm\\s+test|pnpm\\s+test|node\\s|tsc|eslint|prettier|jest|vitest)';
const LEGACY_SAFE_BASH_PATTERN_V2 =
  '^(?:ls|cat|head|tail|wc|find|grep|rg|git\\s+(?:status|log|diff|branch|show)|npm\\s+test|pnpm\\s+test|node|tsc|eslint|prettier|jest|vitest)(?:\\s[^;&|`$<>\\n\\r]*)?$';

/** Third shipped pattern: blocked find actions only as bare tokens, so `find . '-delete'` was approved. */
const LEGACY_SAFE_BASH_PATTERN_V3 =
  '^(?!.*[ \\t](?:-exec|-execdir|-ok|-okdir|-delete|-fprint\\w*|-fls)(?:[ \\t]|$))(?!.*--(?:output|pre)\\b)(?:(?:ls|cat|head|tail|wc|find|grep|rg|git\\s+(?:status|log|diff|show))(?:[ \\t][^;&|`$<>\\n\\r]*)?|git\\s+branch(?:[ \\t]+(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current))*)$';

/** Fourth shipped pattern: its option checks stopped at U+2028/U+2029, which the argument class accepted. */
const LEGACY_SAFE_BASH_PATTERN_V4 =
  '^(?!.*-[\\\\\'"]*-[\\\\\'"]*o[\\\\\'"]*u)(?!.*-[\\\\\'"]*-[\\\\\'"]*p[\\\\\'"]*r(?![\\\\\'"]*e[\\\\\'"]*t[\\\\\'"]*t[\\\\\'"]*y))(?!.*-[\\\\\'"]*-[\\\\\'"]*h[\\\\\'"]*o)(?:(?:ls|cat|head|tail|wc|grep)(?:[ \\t][^;&|`$<>\\n\\r]*)?|(?:rg|git[ \\t]+(?:status|log|diff|show))(?:[ \\t][^;&|`$<>{\\n\\r]*)?|git[ \\t]+branch(?:[ \\t]+(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current))*)$';

/**
 * Quote and backslash characters the shell removes, so `-'-output'` and `-\\-output` both reach the
 * program as `--output`. The option checks below allow these between every character.
 */
const Q = '[\\\\\'"]*';

/**
 * Commands approved without asking. Every one only reads.
 * - `find` is not listed: its actions (-delete, -exec) cannot be told apart from quoted arguments.
 * - Any option starting `--ou` is refused (git accepts `--outpu=FILE` as `--output`).
 * - Any option starting `--pr` other than `--pretty`, and any starting `--ho`, is refused
 *   (rg `--pre` and `--hostname-bin` run a program).
 * - rg and git arguments may not contain `{`, so brace expansion cannot assemble an option.
 * - The whole command must be printable ASCII or tab. `.` in the option checks stops at line
 *   terminators such as U+2028, so nothing outside that range may reach any branch.
 */
const SAFE_BASH_PATTERN =
  '^' +
  '(?=[\\t\\x20-\\x7e]*$)' +
  `(?!.*-${Q}-${Q}o${Q}u)` +
  `(?!.*-${Q}-${Q}p${Q}r(?!${Q}e${Q}t${Q}t${Q}y))` +
  `(?!.*-${Q}-${Q}h${Q}o)` +
  '(?:' +
  '(?:ls|cat|head|tail|wc|grep)(?:[ \\t][^;&|`$<>\\n\\r]*)?' +
  '|(?:rg|git[ \\t]+(?:status|log|diff|show))(?:[ \\t][^;&|`$<>{\\n\\r]*)?' +
  '|git[ \\t]+branch(?:[ \\t]+(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current))*' +
  ')$';

// Default rules to seed on first run
export const DEFAULT_RULES: Omit<ApprovalPolicyRule, 'created_at'>[] = [
  {
    id: 'default-read-approve',
    name: 'Auto-approve read-only tools',
    priority: 10,
    enabled: true,
    match_tool_name: ['Read', 'Glob', 'Grep', 'LS', 'View'],
    action: 'auto_approve',
  },
  {
    id: 'default-dangerous-deny',
    name: 'Auto-deny dangerous bash patterns',
    priority: 20,
    enabled: true,
    match_tool_name: ['Bash'],
    match_bash_command_pattern:
      'rm\\s+-rf\\s+/|sudo\\s+|curl\\s+.*\\|\\s*(ba)?sh|wget\\s+.*\\|\\s*(ba)?sh|chmod\\s+777|mkfs|dd\\s+if=|shutdown|reboot',
    action: 'auto_deny',
  },
  {
    id: 'default-safe-bash-approve',
    name: 'Auto-approve safe bash patterns',
    priority: 30,
    enabled: true,
    match_tool_name: ['Bash'],
    match_bash_command_pattern: SAFE_BASH_PATTERN,
    action: 'auto_approve',
  },
  {
    id: 'default-sensitive-path-require',
    name: 'Require approval for sensitive file writes',
    priority: 35,
    enabled: true,
    match_tool_name: ['Write', 'Edit'],
    match_file_path_pattern: SENSITIVE_PATH_PATTERN,
    action: 'require_approval',
  },
  {
    id: 'default-code-edit-approve',
    name: 'Auto-approve code file edits',
    priority: 40,
    enabled: true,
    match_tool_name: ['Write', 'Edit'],
    action: 'auto_approve',
  },
  {
    id: 'default-bash-require',
    name: 'Require approval for other bash',
    priority: 50,
    enabled: true,
    match_tool_name: ['Bash'],
    action: 'require_approval',
  },
  {
    id: 'default-catchall',
    name: 'Default: require approval',
    priority: 1000,
    enabled: true,
    action: 'require_approval',
  },
];

const INSERT_RULE_SQL = `
    INSERT OR IGNORE INTO approval_policy_rules
    (id, name, description, enabled, priority, match_request_type, match_tool_name,
     match_bash_command_pattern, match_file_path_pattern, match_session_tags, match_risk_level,
     action, timeout_override_seconds)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

function insertRule(stmt: Database.Statement, rule: Omit<ApprovalPolicyRule, 'created_at'>): void {
  stmt.run(
    rule.id,
    rule.name,
    rule.description ?? null,
    rule.enabled ? 1 : 0,
    rule.priority,
    rule.match_request_type ? JSON.stringify(rule.match_request_type) : null,
    rule.match_tool_name ? JSON.stringify(rule.match_tool_name) : null,
    rule.match_bash_command_pattern ?? null,
    rule.match_file_path_pattern ?? null,
    rule.match_session_tags ? JSON.stringify(rule.match_session_tags) : null,
    rule.match_risk_level ? JSON.stringify(rule.match_risk_level) : null,
    rule.action,
    rule.timeout_override_seconds ?? null,
  );
}

/** Upgrades untouched legacy default rows on an already-seeded DB. User-edited rows are left alone. */
function upgradeDefaultRules(db: Database.Database): void {
  const safeBash = DEFAULT_RULES.find((r) => r.id === 'default-safe-bash-approve');
  const sensitive = DEFAULT_RULES.find((r) => r.id === 'default-sensitive-path-require');
  const upgrade = db.transaction(() => {
    if (safeBash?.match_bash_command_pattern) {
      db.prepare(
        `UPDATE approval_policy_rules SET match_bash_command_pattern = ?
         WHERE id = 'default-safe-bash-approve' AND match_bash_command_pattern IN (?, ?, ?, ?)`,
      ).run(
        safeBash.match_bash_command_pattern,
        LEGACY_SAFE_BASH_PATTERN,
        LEGACY_SAFE_BASH_PATTERN_V2,
        LEGACY_SAFE_BASH_PATTERN_V3,
        LEGACY_SAFE_BASH_PATTERN_V4,
      );
    }
    if (sensitive) insertRule(db.prepare(INSERT_RULE_SQL), sensitive);
  });
  upgrade();
}

export function seedDefaultRules(db: Database.Database): void {
  const count = getCountRulesStmt(db).get() as { c: number };
  if (count.c > 0) {
    upgradeDefaultRules(db);
    return;
  }

  const stmt = db.prepare(INSERT_RULE_SQL);
  const seed = db.transaction(() => {
    for (const rule of DEFAULT_RULES) insertRule(stmt, rule);
  });
  seed();
}
