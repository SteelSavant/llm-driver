import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { SKILL_MARKERS, type SkillMarkerName } from '../markers.js';

const contractPath = fileURLToPath(
  new URL('../../../../../docs/llm-driver/skill-contract.md', import.meta.url),
);
const doc = readFileSync(contractPath, 'utf8');

const TABLE_ONLY: SkillMarkerName[] = ['STATUS_BLOCKED', 'MISSING_PREREQUISITE'];

function markersBlock(): Map<string, string> {
  const match = /```markers\n([\s\S]*?)\n```/.exec(doc);
  expect(match, 'markers block found in skill-contract.md').not.toBeNull();
  const entries = new Map<string, string>();
  for (const line of (match?.[1] ?? '').split('\n')) {
    if (line.trim() === '') continue;
    const m = /^(\S+) {2,}(.+)$/.exec(line);
    expect(m, `well-formed markers line: ${line}`).not.toBeNull();
    entries.set(m?.[1] ?? '', m?.[2] ?? '');
  }
  expect(entries.size).toBeGreaterThan(0);
  return entries;
}

function tableRegex(rowName: string): string {
  const row = doc.split('\n').find((l) => l.startsWith(`| ${rowName} |`));
  expect(row, `table row ${rowName}`).toBeDefined();
  const cells = (row ?? '').split('|').map((c) => c.trim());
  const m = /^`(.+)`$/.exec(cells[2] ?? '');
  expect(m, `regex cell of ${rowName}`).not.toBeNull();
  return m?.[1] ?? '';
}

describe('SKILL_MARKERS vs skill-contract.md', () => {
  it('has exactly the markers the doc block lists, plus the two table markers', () => {
    const docNames = [...markersBlock().keys()].sort();
    const codeNames = (Object.keys(SKILL_MARKERS) as SkillMarkerName[])
      .filter((n) => !TABLE_ONLY.includes(n))
      .sort();
    expect(codeNames).toEqual(docNames);
  });

  it('matches each doc block regex source and uses the m flag', () => {
    for (const [name, source] of markersBlock()) {
      const re = SKILL_MARKERS[name as SkillMarkerName];
      expect(re.source, name).toBe(source);
      expect(re.flags, name).toBe('m');
    }
  });

  it('matches the Existing markers table for blocked and missing prerequisite', () => {
    expect(SKILL_MARKERS.STATUS_BLOCKED.source).toBe(tableRegex('Lead blocked'));
    expect(SKILL_MARKERS.MISSING_PREREQUISITE.source).toBe(tableRegex('Missing prerequisite'));
    expect(SKILL_MARKERS.STATUS_BLOCKED.flags).toBe('m');
    expect(SKILL_MARKERS.MISSING_PREREQUISITE.flags).toBe('m');
  });
});
