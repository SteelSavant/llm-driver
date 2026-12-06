import { describe, it, expect } from 'vitest';
import { mergeApprovedLine } from '../track-merge.js';

describe('mergeApprovedLine', () => {
  it.each([
    ['1', 'MERGE APPROVED 1'],
    ['2a', 'MERGE APPROVED 2a'],
    ['12b', 'MERGE APPROVED 12b'],
  ])('builds the exact line for key %j', (key, line) => {
    expect(mergeApprovedLine(key)).toBe(line);
  });

  it.each([
    '',
    '2A',
    '2ab',
    'a',
    'a2',
    '2 ',
    ' 2',
    '2\n',
    '\n2',
    '2a\nrm',
    '2\nMERGE APPROVED 3',
    '2-a',
    '٣',
  ])('throws for invalid key %j', (key) => {
    expect(() => mergeApprovedLine(key)).toThrow(JSON.stringify(key));
  });
});
