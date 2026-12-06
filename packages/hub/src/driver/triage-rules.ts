import type { AskUserQuestion, AskUserQuestionInput, TriageCategory } from '@chq/shared';

export interface TriageRule {
  readonly id: string;
  readonly category: TriageCategory;
  matches(question: AskUserQuestion): boolean;
}

export interface RuleMatch {
  category: TriageCategory;
  ruleId: string;
}

// Pseudo-rule: a multi-question payload whose questions match different rules.
export const MIXED_CATEGORIES_RULE_ID = 'other.mixed_categories';

const TICKET_ID = /\b[A-Z]{2,5}-\d{3}\b/;
const TRACK_LABEL = /\btrack\s+[0-9]+[a-z]?\b/i;
const DECLINE_LABEL = /\b(?:stop|no|not now|later|done|skip|end)\b/i;
const FOLLOW_UPS = /\bfollow-?ups?\b/i;
const TICKET_WORD = /\bticket/i;
const DIRTY_TREE_WORDS = ['commit', 'stash', 'stop'] as const;

function labels(q: AskUserQuestion): string[] {
  return q.options.map((o) => o.label);
}

function allText(q: AskUserQuestion): string[] {
  const text = [q.header ?? '', q.question];
  for (const o of q.options) text.push(o.label, o.description ?? '');
  return text;
}

function headerAndQuestion(q: AskUserQuestion): string {
  return `${q.header ?? ''}\n${q.question}`;
}

function anyTextIncludes(q: AskUserQuestion, marker: string): boolean {
  return allText(q).some((t) => t.includes(marker));
}

function trackLabelCount(q: AskUserQuestion): number {
  return labels(q).filter((l) => TRACK_LABEL.test(l)).length;
}

function hasDeclineLabel(q: AskUserQuestion): boolean {
  return labels(q).some((l) => DECLINE_LABEL.test(l));
}

// Distinct options that each contain a different one of commit/stash/stop.
function matchesDirtyTree(q: AskUserQuestion): boolean {
  const perOption = labels(q).map((label) =>
    DIRTY_TREE_WORDS.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(label)),
  );
  for (let i = 0; i < perOption.length; i++) {
    for (let j = i + 1; j < perOption.length; j++) {
      const a = perOption[i] ?? [];
      const b = perOption[j] ?? [];
      if (a.some((x) => b.some((y) => x !== y))) return true;
    }
  }
  return false;
}

// Evaluated in order, first match wins. Hold-action categories come first so an
// ambiguous question errs toward holding.
export const TRIAGE_RULES: readonly TriageRule[] = [
  {
    id: 'missing_prereq_fix.marker',
    category: 'missing_prereq_fix',
    matches: (q) => anyTextIncludes(q, 'MISSING PREREQUISITE'),
  },
  {
    id: 'design_question.needs_user',
    category: 'design_question',
    matches: (q) => anyTextIncludes(q, 'NEEDS_USER'),
  },
  {
    id: 'design_question.lead_relay',
    category: 'design_question',
    matches: (q) =>
      TICKET_ID.test(headerAndQuestion(q)) &&
      labels(q).some((l) => l.trimEnd().endsWith('(Recommended)')),
  },
  {
    id: 'dirty_tree.commit_stash_stop',
    category: 'dirty_tree',
    matches: matchesDirtyTree,
  },
  {
    id: 'followup_ticketing.ticket_followups',
    category: 'followup_ticketing',
    matches: (q) =>
      FOLLOW_UPS.test(headerAndQuestion(q)) &&
      (labels(q).some((l) => TICKET_WORD.test(l)) || anyTextIncludes(q, 'write-tickets')),
  },
  {
    id: 'next_track_offer.track_or_stop',
    category: 'next_track_offer',
    matches: (q) => trackLabelCount(q) >= 1 && hasDeclineLabel(q),
  },
  {
    id: 'other.track_choice',
    category: 'other',
    matches: (q) => trackLabelCount(q) >= 2 && !hasDeclineLabel(q),
  },
];

function matchQuestion(q: AskUserQuestion): RuleMatch | null {
  const rule = TRIAGE_RULES.find((r) => r.matches(q));
  return rule ? { category: rule.category, ruleId: rule.id } : null;
}

// Each question is matched separately. Null when any question matches no rule.
export function matchTriageRules(input: AskUserQuestionInput): RuleMatch | null {
  const matches: RuleMatch[] = [];
  for (const q of input.questions) {
    const match = matchQuestion(q);
    if (!match) return null;
    matches.push(match);
  }
  const first = matches[0];
  if (!first) return null;
  if (matches.some((m) => m.category !== first.category)) {
    return { category: 'other', ruleId: MIXED_CATEGORIES_RULE_ID };
  }
  return first;
}
