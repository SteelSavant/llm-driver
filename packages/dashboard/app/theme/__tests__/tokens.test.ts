import { describe, expect, it } from 'vitest';
import { CONSOLE_COLORS, terminalTheme } from '../tokens';

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)
  );
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const textColours = ['ink', 'mid', 'accent', 'amber', 'ice', 'fault', 'add', 'del'] as const;

describe('CONSOLE_COLORS', () => {
  for (const ground of ['ground', 'panel'] as const) {
    for (const name of textColours) {
      it(`${name} on ${ground} meets WCAG AA (>= 4.5)`, () => {
        expect(contrast(CONSOLE_COLORS[name], CONSOLE_COLORS[ground])).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('on-accent text is readable on accent', () => {
    expect(contrast(CONSOLE_COLORS.onAccent, CONSOLE_COLORS.accent)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('terminalTheme', () => {
  it('sets cursor to the given accent', () => {
    expect(terminalTheme('#7FE3FF').cursor).toBe('#7FE3FF');
    expect(terminalTheme(CONSOLE_COLORS.accent).cursor).toBe(CONSOLE_COLORS.accent);
  });

  it('uses the inset background and ink foreground', () => {
    const t = terminalTheme(CONSOLE_COLORS.accent);
    expect(t.background).toBe(CONSOLE_COLORS.inset);
    expect(t.foreground).toBe(CONSOLE_COLORS.ink);
  });
});
