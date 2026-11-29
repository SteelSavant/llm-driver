import { describe, it, expect, vi } from 'vitest';

const xterm = vi.hoisted(() => ({
  writes: [] as Array<{ data: string; cb?: () => void }>,
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    loadAddon(): void {}
    open(): void {}
    onData(): { dispose(): void } {
      return { dispose() {} };
    }
    onResize(): { dispose(): void } {
      return { dispose() {} };
    }
    write(data: string, cb?: () => void): void {
      xterm.writes.push({ data, cb });
    }
    clear(): void {}
    dispose(): void {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit(): void {}
  },
}));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { defineComponent, h, nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { loadTerminalFonts, useTerminal } from '../useTerminal';

type WriteFn = (data: string, onWritten?: () => void) => void;

function mountTerminal(): { write: WriteFn; unmount: () => void } {
  let write!: WriteFn;
  const Comp = defineComponent({
    setup() {
      const el = ref<HTMLElement | null>(null);
      write = useTerminal(el).write;
      return () => h('div', { ref: el });
    },
  });
  const wrapper = mount(Comp, { attachTo: document.body });
  return { write, unmount: () => wrapper.unmount() };
}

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

describe('useTerminal write callback', () => {
  it('fires onWritten only after the xterm write callback', async () => {
    xterm.writes.length = 0;
    const { write, unmount } = mountTerminal();
    await vi.waitFor(() => expect(write).toBeDefined());
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
    const onWritten = vi.fn();

    write('abc', onWritten);

    expect(xterm.writes.at(-1)?.data).toBe('abc');
    expect(onWritten).not.toHaveBeenCalled();
    xterm.writes.at(-1)?.cb?.();
    expect(onWritten).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('calls back after open for writes made before the terminal exists', async () => {
    xterm.writes.length = 0;
    let releaseFonts!: () => void;
    const fontsReady = new Promise<void>((r) => {
      releaseFonts = r;
    });
    vi.stubGlobal('document', Object.assign(Object.create(document), { fonts: { load: () => fontsReady } }));
    const { write, unmount } = mountTerminal();
    const onWritten = vi.fn();

    write('early', onWritten);
    expect(xterm.writes).toHaveLength(0);
    releaseFonts();
    await vi.waitFor(() => expect(xterm.writes).toHaveLength(1));

    expect(onWritten).not.toHaveBeenCalled();
    xterm.writes[0]?.cb?.();
    expect(onWritten).toHaveBeenCalledTimes(1);
    unmount();
    vi.unstubAllGlobals();
  });
});
