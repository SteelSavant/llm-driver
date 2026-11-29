import { describe, it, expect } from 'vitest';
import { initDatabase } from '../../db.js';
import { evaluatePolicy, seedDefaultRules } from '../engine.js';
import { classifyRisk, explainRisk } from '../risk-classifier.js';

describe('explainRisk', () => {
  it.each([
    ['permission', 'Read', undefined],
    ['permission', 'Write', undefined],
    ['permission', 'Bash', 'sudo ls'],
    ['permission', 'Bash', 'ls -la'],
    ['permission', 'Bash', 'make deploy'],
    ['permission', 'mcp_x', undefined],
    ['ask_user', undefined, undefined],
  ])('starts with the level classifyRisk gives for %s %s', (type, tool, input) => {
    const text = explainRisk(type, tool, input);
    expect(text.startsWith(`${classifyRisk(type, tool, input)} risk: `)).toBe(true);
  });

  it('does not echo the command', () => {
    expect(explainRisk('permission', 'Bash', 'sudo cat SECRET_TOKEN')).not.toContain('SECRET_TOKEN');
  });
});

describe('PolicyResult.reason', () => {
  it('names the matched rule and its action', () => {
    const db = initDatabase(':memory:');
    seedDefaultRules(db);
    const r = evaluatePolicy(db, { requestType: 'permission', toolName: 'Bash', toolInput: JSON.stringify({ command: 'make deploy' }), riskLevel: 'high' });
    expect(r.reason).toBe('Rule "Require approval for other bash" requires approval');
  });

  it('explains the no-match case with the risk clause', () => {
    const db = initDatabase(':memory:');
    const r = evaluatePolicy(db, { requestType: 'permission', toolName: 'Write', riskLevel: 'medium' });
    expect(r.ruleId).toBeNull();
    expect(r.reason).toBe('No rule matched; medium risk: changes files');
  });
});
