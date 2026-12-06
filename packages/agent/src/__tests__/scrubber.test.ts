import { describe, it, expect } from 'vitest';
import { Scrubber } from '../scrubber.js';

describe('Scrubber', () => {
  it('redacts ANTHROPIC_AUTH_TOKEN values', () => {
    expect(new Scrubber().scrub('export ANTHROPIC_AUTH_TOKEN=abc123 done')).toBe(
      'export [REDACTED] done',
    );
  });

  it('still redacts ANTHROPIC_API_KEY values', () => {
    expect(new Scrubber().scrub('ANTHROPIC_API_KEY=abc123 x')).toBe('[REDACTED] x');
  });
});
