import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRIAGE_CATEGORIES,
  preToolUseHookSchema,
  triageFixtureSchema,
  type AskUserQuestionInput,
  type TriageCategory,
  type TriageFixture,
} from '@chq/shared';
import { classifyPreToolUse } from '../classify.js';
import { MIXED_CATEGORIES_RULE_ID, TRIAGE_RULES } from '../triage-rules.js';
import {
  DEFAULT_SHADOW,
  DEFAULT_TRIAGE_TIMEOUT_MS,
  decideAction,
  triageQuestion,
  type ShadowSettings,
  type TriageAdvisor,
} from '../triage.js';

const FIXTURE_DIR = new URL('./fixtures/triage/', import.meta.url);

function loadFixtures(): Map<string, TriageFixture> {
  const fixtures = new Map<string, TriageFixture>();
  for (const file of readdirSync(fileURLToPath(FIXTURE_DIR)).filter((f) => f.endsWith('.json'))) {
    const raw: unknown = JSON.parse(
      readFileSync(fileURLToPath(new URL(file, FIXTURE_DIR)), 'utf8'),
    );
    fixtures.set(file.replace(/\.json$/, ''), triageFixtureSchema.parse(raw));
  }
  return fixtures;
}

const fixtures = loadFixtures();

const NEAR_MISSES = [
  'near-miss-next-track-design',
  'near-miss-commit-single-option',
  'near-miss-missing-prereq-lowercase',
  'near-miss-followups-no-ticket',
  'near-miss-single-track-label',
  'near-miss-partial-multi',
];

const noMatch: AskUserQuestionInput = {
  questions: [{ question: 'Pick a colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }],
};

describe('triage fixtures', () => {
  for (const [name, fixture] of fixtures) {
    it(`${name}: ${fixture.description}`, async () => {
      const result = await triageQuestion(fixture.input);
      if (fixture.expected.ruleId !== null) {
        expect(result).toEqual({
          category: fixture.expected.category,
          source: 'rule',
          ruleId: fixture.expected.ruleId,
        });
      } else {
        expect(result).toEqual({
          category: 'other',
          source: 'default',
          advisorError: 'absent',
        });
      }
    });
  }

  it('has a rule-matched fixture for every category', () => {
    const categories = new Set(
      [...fixtures.values()]
        .filter((f) => f.expected.ruleId !== null)
        .map((f) => f.expected.category),
    );
    expect([...categories].sort()).toEqual([...TRIAGE_CATEGORIES].sort());
  });

  it('has a fixture for every rule id and the mixed-categories pseudo-rule', () => {
    const covered = new Set([...fixtures.values()].map((f) => f.expected.ruleId));
    for (const rule of TRIAGE_RULES) expect(covered.has(rule.id), rule.id).toBe(true);
    expect(covered.has(MIXED_CATEGORIES_RULE_ID)).toBe(true);
  });

  it('keeps every near-miss fixture', () => {
    for (const name of NEAR_MISSES) {
      expect(fixtures.get(name)?.expected, name).toEqual({ category: 'other', ruleId: null });
    }
  });

  it('classifies the pre-tool-use AskUserQuestion fixture as a next track offer', async () => {
    const raw: unknown = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('./fixtures/pre-tool-use-ask-user-question.json', import.meta.url)),
        'utf8',
      ),
    );
    const outcome = classifyPreToolUse(preToolUseHookSchema.parse(raw));
    if (outcome.kind !== 'question') throw new Error('expected a question outcome');
    expect(await triageQuestion({ questions: outcome.questions })).toEqual({
      category: 'next_track_offer',
      source: 'rule',
      ruleId: 'next_track_offer.track_or_stop',
    });
  });
});

describe('triage rules', () => {
  it('has unique rule ids, none equal to the mixed-categories id', () => {
    const ids = [...TRIAGE_RULES.map((r) => r.id), MIXED_CATEGORIES_RULE_ID];
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('triageQuestion advisor fallback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function advisorOf(fn: () => Promise<unknown>): TriageAdvisor & { calls: unknown[] } {
    const calls: unknown[] = [];
    return {
      calls,
      classifyQuestion: (q) => {
        calls.push(q);
        return fn() as Promise<{ category: unknown }>;
      },
    };
  }

  it('reports absent without an advisor', async () => {
    expect(await triageQuestion(noMatch)).toEqual({
      category: 'other',
      source: 'default',
      advisorError: 'absent',
    });
  });

  it.each(['unavailable', 'timeout', 'disconnected', 'invalid_output'] as const)(
    'maps a thrown kind %s to the same advisorError',
    async (kind) => {
      const advisor = advisorOf(() => Promise.reject({ kind }));
      expect(await triageQuestion(noMatch, { advisor })).toEqual({
        category: 'other',
        source: 'default',
        advisorError: kind,
      });
    },
  );

  it.each([
    ['a plain Error', new Error('boom')],
    ['a string', 'boom'],
    ['an unknown kind', { kind: 'exploded' }],
    ['a non-string kind', { kind: 3 }],
    ['null', null],
  ])('maps %s thrown to unavailable', async (_label, thrown) => {
    const advisor = advisorOf(() => Promise.reject(thrown));
    expect(await triageQuestion(noMatch, { advisor })).toEqual({
      category: 'other',
      source: 'default',
      advisorError: 'unavailable',
    });
  });

  it.each([
    ['an unknown category', { category: 'bogus' }],
    ['a bare string', 'next_track_offer'],
    ['null', null],
    ['a missing category', {}],
  ])('treats %s as invalid_output', async (_label, value) => {
    const advisor = advisorOf(() => Promise.resolve(value));
    expect(await triageQuestion(noMatch, { advisor })).toEqual({
      category: 'other',
      source: 'default',
      advisorError: 'invalid_output',
    });
  });

  it('accepts a valid verdict and ignores extra fields', async () => {
    const advisor = advisorOf(() =>
      Promise.resolve({ category: 'design_question', host: 'h', model: 'm' }),
    );
    expect(await triageQuestion(noMatch, { advisor })).toEqual({
      category: 'design_question',
      source: 'advisor',
    });
  });

  it('calls the advisor exactly once with the input when no rule matches', async () => {
    const advisor = advisorOf(() => Promise.resolve({ category: 'other' }));
    await triageQuestion(noMatch, { advisor });
    expect(advisor.calls).toEqual([noMatch]);
  });

  it('does not call the advisor when a rule matches', async () => {
    const advisor = advisorOf(() => Promise.resolve({ category: 'other' }));
    const input = fixtures.get('dirty-tree')!.input;
    const result = await triageQuestion(input, { advisor });
    expect(result.source).toBe('rule');
    expect(advisor.calls).toEqual([]);
  });

  it('does not call the advisor for mixed categories', async () => {
    const advisor = advisorOf(() => Promise.resolve({ category: 'dirty_tree' }));
    const result = await triageQuestion(fixtures.get('mixed-categories')!.input, { advisor });
    expect(result).toEqual({
      category: 'other',
      source: 'rule',
      ruleId: MIXED_CATEGORIES_RULE_ID,
    });
    expect(advisor.calls).toEqual([]);
  });

  it('asks the advisor when only some questions match a rule', async () => {
    const advisor = advisorOf(() => Promise.resolve({ category: 'design_question' }));
    const input = fixtures.get('near-miss-partial-multi')!.input;
    expect(await triageQuestion(input, { advisor })).toEqual({
      category: 'design_question',
      source: 'advisor',
    });
    expect(advisor.calls).toHaveLength(1);
  });

  it('times out a never-settling advisor after the default timeout', async () => {
    const advisor = advisorOf(() => new Promise(() => {}));
    const pending = triageQuestion(noMatch, { advisor });
    await vi.advanceTimersByTimeAsync(DEFAULT_TRIAGE_TIMEOUT_MS - 1);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({
      category: 'other',
      source: 'default',
      advisorError: 'timeout',
    });
  });

  it('honours a custom timeoutMs', async () => {
    const advisor = advisorOf(() => new Promise(() => {}));
    const pending = triageQuestion(noMatch, { advisor, timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(await pending).toEqual({
      category: 'other',
      source: 'default',
      advisorError: 'timeout',
    });
  });

  it('ignores a late rejection after the timeout', async () => {
    let rejectLate: (e: unknown) => void = () => {};
    const advisor = advisorOf(
      () =>
        new Promise((_, reject) => {
          rejectLate = reject;
        }),
    );
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const pending = triageQuestion(noMatch, { advisor, timeoutMs: 10 });
      await vi.advanceTimersByTimeAsync(10);
      expect((await pending).source).toBe('default');
      rejectLate(new Error('late'));
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('ignores a late valid resolution after the timeout', async () => {
    let resolveLate: (v: unknown) => void = () => {};
    const advisor = advisorOf(
      () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
    );
    const pending = triageQuestion(noMatch, { advisor, timeoutMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    resolveLate({ category: 'dirty_tree' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await pending).toEqual({
      category: 'other',
      source: 'default',
      advisorError: 'timeout',
    });
  });

  it('clears the timer once the advisor settles', async () => {
    const advisor = advisorOf(() => Promise.resolve({ category: 'other' }));
    await triageQuestion(noMatch, { advisor });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('decideAction', () => {
  const allOff = Object.fromEntries(TRIAGE_CATEGORIES.map((c) => [c, false])) as Record<
    TriageCategory,
    boolean
  >;

  it('defaults to shadow on for every category and is frozen', () => {
    for (const c of TRIAGE_CATEGORIES) expect(DEFAULT_SHADOW[c]).toBe(true);
    expect(Object.isFrozen(DEFAULT_SHADOW)).toBe(true);
  });

  it('holds every category with default shadow settings', () => {
    for (const category of TRIAGE_CATEGORIES) {
      expect(decideAction({ category }, DEFAULT_SHADOW)).toBe('hold');
    }
  });

  it('maps categories to actions outside shadow mode', () => {
    expect(decideAction({ category: 'next_track_offer' }, allOff)).toBe('end_track');
    expect(decideAction({ category: 'followup_ticketing' }, allOff)).toBe('answer_not_now');
    for (const category of [
      'dirty_tree',
      'missing_prereq_fix',
      'design_question',
      'other',
    ] as const) {
      expect(decideAction({ category }, allOff)).toBe('hold');
    }
  });

  it('turning shadow off for one category affects only that category', () => {
    const shadow: ShadowSettings = { ...DEFAULT_SHADOW, next_track_offer: false };
    expect(decideAction({ category: 'next_track_offer' }, shadow)).toBe('end_track');
    expect(decideAction({ category: 'followup_ticketing' }, shadow)).toBe('hold');
  });

  it('treats a missing key as shadow on', () => {
    const shadow = {} as unknown as ShadowSettings;
    expect(decideAction({ category: 'next_track_offer' }, shadow)).toBe('hold');
  });
});
