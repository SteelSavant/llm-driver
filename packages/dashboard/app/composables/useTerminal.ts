import { ref, onMounted, onUnmounted, type Ref } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';

export interface UseTerminalOptions {
  fontSize?: number;
  cursorBlink?: boolean;
  /** Called with raw keystroke data typed into the terminal. */
  onData?: (data: string) => void;
  /** Called (debounced 150ms) with the fitted size after every fit change. */
  onResize?: (cols: number, rows: number) => void;
}

const RESIZE_DEBOUNCE_MS = 150;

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

  function init(): void {
    if (!containerRef.value) return;

    const term = new Terminal({
      cursorBlink: options?.cursorBlink ?? true,
      fontSize: options?.fontSize ?? 14,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      scrollback: 10000,
      theme: {
        background: '#1E1E1E',
        foreground: '#D4D4D4',
        cursor: '#AEAFAD',
        selectionBackground: '#264F78',
      },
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
    emitSizeNow();
  }

  function write(data: string): void {
    terminal.value?.write(data);
  }

  function clear(): void {
    terminal.value?.clear();
  }

  function dispose(): void {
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

  onMounted(() => init());
  onUnmounted(() => dispose());

  return { terminal, write, clear, dispose, currentSize, emitSizeNow };
}
