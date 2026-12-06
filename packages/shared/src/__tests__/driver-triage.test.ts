import { describe, it, expect } from 'vitest';
import {
  TRIAGE_CATEGORIES,
  triageActionSchema,
  triageAdvisorErrorSchema,
  triageFixtureSchema,
  triageSourceSchema,
} from '../driver-triage.js';

const validFixture = {
  description: 'a case',
  input: { questions: [{ question: 'Q?', options: [{ label: 'A' }] }] },
  expected: { category: 'other', ruleId: null },
};

describe('triage enums', () => {
  it('lists the six categories', () => {
    expect([...TRIAGE_CATEGORIES]).toEqual([
      'next_track_offer',
      'followup_ticketing',
      'dirty_tree',
      'missing_prereq_fix',
      'design_question',
      'other',
    ]);
  });

  it('lists sources, advisor errors and actions', () => {
    expect(triageSourceSchema.options).toEqual(['rule', 'advisor', 'default']);
    expect(triageAdvisorErrorSchema.options).toEqual([
      'absent',
      'unavailable',
      'timeout',
      'disconnected',
      'invalid_output',
    ]);
    expect(triageActionSchema.options).toEqual(['end_track', 'answer_not_now', 'hold']);
  });
});

describe('triageFixtureSchema', () => {
  it('accepts a valid fixture, with a rule id or null', () => {
    expect(triageFixtureSchema.safeParse(validFixture).success).toBe(true);
    const withRule = { ...validFixture, expected: { category: 'dirty_tree', ruleId: 'r.x' } };
    expect(triageFixtureSchema.safeParse(withRule).success).toBe(true);
  });

  it('rejects an unknown category', () => {
    const bad = { ...validFixture, expected: { category: 'bogus', ruleId: null } };
    expect(triageFixtureSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects extra keys at the top level and in expected', () => {
    expect(triageFixtureSchema.safeParse({ ...validFixture, extra: 1 }).success).toBe(false);
    const bad = { ...validFixture, expected: { category: 'other', ruleId: null, x: 1 } };
    expect(triageFixtureSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects an empty rule id and a missing ruleId', () => {
    const empty = { ...validFixture, expected: { category: 'other', ruleId: '' } };
    expect(triageFixtureSchema.safeParse(empty).success).toBe(false);
    const missing = { ...validFixture, expected: { category: 'other' } };
    expect(triageFixtureSchema.safeParse(missing).success).toBe(false);
  });
});
