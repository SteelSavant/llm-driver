import { describe, it, expect } from 'vitest';
import { plannerTrackSummarySchema, plannerTracksSchema } from '../index.js';

describe('plannerTrackSummarySchema', () => {
  it('accepts a row and strips extra fields', () => {
    const row = plannerTrackSummarySchema.parse({
      key: '1a',
      name: 'Foundation',
      passes: true,
      next: 'DRV-009',
      tickets: ['DRV-009'],
    });
    expect(row).toEqual({ key: '1a', name: 'Foundation', passes: true, next: 'DRV-009' });
  });

  it('accepts next: null', () => {
    expect(
      plannerTrackSummarySchema.safeParse({ key: '1a', name: 'F', passes: false, next: null })
        .success,
    ).toBe(true);
  });

  it('rejects a row missing key or passes', () => {
    expect(
      plannerTrackSummarySchema.safeParse({ name: 'F', passes: true, next: null }).success,
    ).toBe(false);
    expect(plannerTrackSummarySchema.safeParse({ key: '1a', name: 'F', next: null }).success).toBe(
      false,
    );
  });

  it('parses an array of rows', () => {
    expect(plannerTracksSchema.parse([])).toEqual([]);
  });
});
