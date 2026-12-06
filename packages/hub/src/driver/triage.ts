import { z } from 'zod';
import {
  TRIAGE_CATEGORIES,
  triageCategorySchema,
  type AskUserQuestionInput,
  type TriageAction,
  type TriageAdvisorError,
  type TriageCategory,
} from '@chq/shared';
import { matchTriageRules } from './triage-rules.js';

export interface TriageAdvisor {
  // Extra fields on the result (host, model) are allowed and ignored.
  classifyQuestion(question: AskUserQuestionInput): Promise<{ category: unknown }>;
}

export interface TriageDeps {
  advisor?: TriageAdvisor;
  timeoutMs?: number;
}

export const DEFAULT_TRIAGE_TIMEOUT_MS = 15_000;

export type TriageResult =
  | { category: TriageCategory; source: 'rule'; ruleId: string }
  | { category: TriageCategory; source: 'advisor' }
  | { category: 'other'; source: 'default'; advisorError: TriageAdvisorError };

const advisorVerdictSchema = z.object({ category: triageCategorySchema });

const THROWN_KINDS: readonly TriageAdvisorError[] = [
  'unavailable',
  'timeout',
  'disconnected',
  'invalid_output',
];

function fallback(advisorError: TriageAdvisorError): TriageResult {
  return { category: 'other', source: 'default', advisorError };
}

// Recognises an advisor error by its `kind`, without depending on its class.
function errorKind(thrown: unknown): TriageAdvisorError {
  if (typeof thrown === 'object' && thrown !== null && 'kind' in thrown) {
    const kind = (thrown as { kind: unknown }).kind;
    const known = THROWN_KINDS.find((k) => k === kind);
    if (known) return known;
  }
  return 'unavailable';
}

async function askAdvisor(
  advisor: TriageAdvisor,
  question: AskUserQuestionInput,
  timeoutMs: number,
): Promise<TriageResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<TriageResult>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback('timeout'));
    }, timeoutMs);
  });
  const answered = (async (): Promise<TriageResult> => {
    try {
      const verdict = advisorVerdictSchema.safeParse(await advisor.classifyQuestion(question));
      return verdict.success
        ? { category: verdict.data.category, source: 'advisor' }
        : fallback('invalid_output');
    } catch (thrown) {
      return fallback(errorKind(thrown));
    }
  })();
  try {
    return await Promise.race([answered, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

// Never rejects: anything the rules or advisor can't settle becomes `other`.
export async function triageQuestion(
  question: AskUserQuestionInput,
  deps: TriageDeps = {},
): Promise<TriageResult> {
  const match = matchTriageRules(question);
  if (match) return { category: match.category, source: 'rule', ruleId: match.ruleId };
  if (!deps.advisor) return fallback('absent');
  return askAdvisor(deps.advisor, question, deps.timeoutMs ?? DEFAULT_TRIAGE_TIMEOUT_MS);
}

export type ShadowSettings = Readonly<Record<TriageCategory, boolean>>;

export const DEFAULT_SHADOW: ShadowSettings = Object.freeze(
  Object.fromEntries(TRIAGE_CATEGORIES.map((c) => [c, true])) as Record<TriageCategory, boolean>,
);

export function decideAction(
  triage: { category: TriageCategory },
  shadow: ShadowSettings,
): TriageAction {
  if (shadow[triage.category] !== false) return 'hold';
  if (triage.category === 'next_track_offer') return 'end_track';
  if (triage.category === 'followup_ticketing') return 'answer_not_now';
  return 'hold';
}
