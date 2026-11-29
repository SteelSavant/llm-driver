import { ref, onMounted, onUnmounted, type Ref } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { CONSOLE_COLORS, terminalTheme } from '../theme/tokens';

export interface UseTerminalOptions {
  fontSize?: number;
  cursorBlink?: boolean;
  /** Called with raw keystroke data typed into the terminal. */
  onData?: (data: string) => void;
  /** Called (debounced 150ms) with the fitted size after every fit change. */
  onResize?: (cols: number, rows: number) => void;
}

interface PendingWrite {
  data: string;
  onWritten?: () => void;
}

const RESIZE_DEBOUNCE_MS = 150;
const TERMINAL_FONT_FAMILY =
  "'Intel One Mono Variable', ui-monospace, 'SF Mono', Menlo, monospace";

/**
 * Loads the terminal font weights (400, 700) and the box/block glyph fallback
 * ('─█' forces the symbols face) before the terminal measures cells.
 * Never rejects: on failure the terminal opens with the fallback stack.
 */
export async function loadTerminalFonts(fonts: FontFaceSet): Promise<void> {
  try {
    await Promise.all([
      fonts.load(`400 14px ${TERMINAL_FONT_FAMILY}`),
      fonts.load(`700 14px ${TERMINAL_FONT_FAMILY}`),
      fonts.load(`400 14px ${TERMINAL_FONT_FAMILY}`, '─█'),
    ]);
  } catch {
    // fallback stack is fine
  }
}

function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(pointer: coarse)').matches === true || navigator.maxTouchPoints > 0;
}

export function useTerminal(containerRef: Ref<HTMLElement | null>, options?: UseTerminalOptions) {
  const terminal = ref<Terminal | null>(null);
  const fitAddon = ref<FitAddon | null>(null);
  let resizeObserver: ResizeObserver | null = null;
  let fitDebounce: ReturnType<typeof setTimeout> | null = null;
  let sizeDebounce: ReturnType<typeof setTimeout> | null = null;
  let viewportCleanup: (() => void) | null = null;
  const disposables: Array<{ dispose(): void }> = [];
  let disposed = false;
  let pendingWrites: PendingWrite[] = [];

  function currentSize(): { cols: number; rows: number } | null {
    const t = terminal.value;
    return t ? { cols: t.cols, rows: t.rows } : null;
  }

  function emitSizeNow(): void {
    const size = currentSize();
    if (size) options?.onResize?.(size.cols, size.rows);
  }

  // Keep the terminal wrapper (marked data-terminal-wrapper; falls back to the container)
  // above the soft keyboard on touch devices, leaving data-reserve px for the key bar and input.
  function trackVisualViewport(container: HTMLElement): void {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv || !isTouchDevice()) return;
    const el = container.closest<HTMLElement>('[data-terminal-wrapper]') ?? container;
    const reserve = Number(el.dataset.reserve ?? 0) || 0;
    const apply = (): void => {
      const top = el.getBoundingClientRect().top;
      const h = Math.max(200, Math.floor(vv.height - Math.max(top, 0) - reserve));
      el.style.height = `${h}px`;
    };
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    apply();
    viewportCleanup = () => {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', apply);
      el.style.height = '';
    };
  }

  async function init(): Promise<void> {
    if (!containerRef.value) return;
    if (typeof document !== 'undefined' && document.fonts) {
      await loadTerminalFonts(document.fonts);
    }
    // dispose() or unmount may have happened while fonts were loading
    if (disposed || !containerRef.value) return;

    const term = new Terminal({
      cursorBlink: options?.cursorBlink ?? true,
      fontSize: options?.fontSize ?? 14,
      fontFamily: TERMINAL_FONT_FAMILY,
      scrollback: 10000,
      theme: terminalTheme(CONSOLE_COLORS.accent),
    });

    const fit = new FitAddon();
    term.loadAddon(fit);

    term.open(containerRef.value);
    fit.fit();

    // Try WebGL (skipped on touch devices), fall back to DOM
    if (!isTouchDevice()) {
      try {
        term.loadAddon(new WebglAddon());
      } catch {
        // DOM renderer is fine
      }
    }

    if (options?.onData) {
      disposables.push(term.onData(options.onData));
    }
    disposables.push(
      term.onResize(() => {
        if (sizeDebounce) clearTimeout(sizeDebounce);
        sizeDebounce = setTimeout(emitSizeNow, RESIZE_DEBOUNCE_MS);
      }),
    );

    // Resize on container change
    resizeObserver = new ResizeObserver(() => {
      if (fitDebounce) clearTimeout(fitDebounce);
      fitDebounce = setTimeout(() => fit.fit(), 50);
    });
    resizeObserver.observe(containerRef.value);

    terminal.value = term;
    fitAddon.value = fit;
    trackVisualViewport(containerRef.value);
    for (const w of pendingWrites.splice(0)) term.write(w.data, w.onWritten);
    emitSizeNow();
  }

  function write(data: string, onWritten?: () => void): void {
    if (terminal.value) terminal.value.write(data, onWritten);
    else if (!disposed) pendingWrites.push({ data, onWritten });
  }

  function clear(): void {
    pendingWrites = [];
    terminal.value?.clear();
  }

  function dispose(): void {
    disposed = true;
    pendingWrites = [];
    if (fitDebounce) clearTimeout(fitDebounce);
    if (sizeDebounce) clearTimeout(sizeDebounce);
    resizeObserver?.disconnect();
    viewportCleanup?.();
    viewportCleanup = null;
    for (const d of disposables.splice(0)) d.dispose();
    terminal.value?.dispose();
    terminal.value = null;
    fitAddon.value = null;
  }

  onMounted(() => {
    disposed = false;
    void init();
  });
  onUnmounted(() => dispose());

  return { terminal, write, clear, dispose, currentSize, emitSizeNow };
}
