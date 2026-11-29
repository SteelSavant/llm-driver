import type { RiskLevel } from '@chq/shared';

const DANGEROUS_PATTERNS = /rm\s+-rf\s+\/|sudo\s+|curl\s+.*\|\s*(ba)?sh|wget\s+.*\|\s*(ba)?sh|chmod\s+777|mkfs|dd\s+if=|shutdown|reboot/;
const SAFE_BASH_PATTERNS = /^(ls|cat|head|tail|wc|find|grep|rg|git\s+(status|log|diff|branch|show)|npm\s+test|pnpm\s+test|node\s|tsc|eslint|prettier|jest|vitest)/;

interface Classification {
  level: RiskLevel;
  why: string;
}

function classify(requestType: string, toolName?: string, toolInput?: string): Classification {
  if (requestType === 'ask_user') return { level: 'low', why: 'asks the user a question' };

  if (!toolName) return { level: 'medium', why: 'unidentified tool' };

  const name = toolName.toLowerCase();

  // Read-only tools
  if (['read', 'glob', 'grep', 'ls', 'view'].includes(name)) return { level: 'low', why: 'only reads files' };

  // Write/Edit — medium
  if (['write', 'edit'].includes(name)) return { level: 'medium', why: 'changes files' };

  // Bash — depends on command
  if (name === 'bash' && toolInput) {
    if (DANGEROUS_PATTERNS.test(toolInput)) return { level: 'critical', why: 'runs a destructive or privileged shell command' };
    if (SAFE_BASH_PATTERNS.test(toolInput)) return { level: 'medium', why: 'runs a common read or test shell command' };
    return { level: 'high', why: 'runs an unrecognised shell command' };
  }

  // MCP tools
  if (name.startsWith('mcp_') || requestType === 'mcp_elicitation') return { level: 'high', why: 'calls an external MCP tool' };

  return { level: 'medium', why: 'uses a tool with no specific risk rule' };
}

export function classifyRisk(requestType: string, toolName?: string, toolInput?: string): RiskLevel {
  return classify(requestType, toolName, toolInput).level;
}

/** One plain-English clause for the level classifyRisk returns, e.g. "high risk: runs an unrecognised shell command". */
export function explainRisk(requestType: string, toolName?: string, toolInput?: string): string {
  const { level, why } = classify(requestType, toolName, toolInput);
  return `${level} risk: ${why}`;
}
