import { describe, it, expect, vi } from 'vitest';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { loadTerminalFonts } from '../useTerminal';

function fakeFonts(load: (font: string, text?: string) => Promise<unknown>): FontFaceSet {
  return { load } as unknown as FontFaceSet;
}

describe('loadTerminalFonts', () => {
  it('requests weight 400, weight 700 and the symbols probe text', async () => {
    const load = vi.fn().mockResolvedValue([]);

    await loadTerminalFonts(fakeFonts(load));

    expect(load).toHaveBeenCalledTimes(3);
    const calls = load.mock.calls as Array<[string, string | undefined]>;
    expect(calls.some(([f, t]) => f.startsWith('400 ') && t === undefined)).toBe(true);
    expect(calls.some(([f, t]) => f.startsWith('700 ') && t === undefined)).toBe(true);
    expect(calls.some(([f, t]) => f.startsWith('400 ') && t === '─█')).toBe(true);
    expect(calls.every(([f]) => f.includes('Intel One Mono Variable'))).toBe(true);
  });

  it('resolves when a font load rejects', async () => {
    const load = vi.fn().mockRejectedValue(new Error('network'));

    await expect(loadTerminalFonts(fakeFonts(load))).resolves.toBeUndefined();
  });
});
