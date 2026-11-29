# xterm.js Integration Rules

- Packages are scoped: `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-webgl`, `@xterm/addon-serialize` (xterm 6) — never the unscoped `xterm` / `xterm-addon-*`
- Await the terminal font (`document.fonts.load` for weights 400 and 700, plus `'─█'` for box/block glyphs) BEFORE `terminal.open` — xterm measures cells at open time
- Re-check `disposed` / container after the font await; unmount may have happened meanwhile
- Load addons: fit (responsive resize), webgl (GPU rendering), serialize (replay scrub)
- WebGL addon: skip on touch devices, wrap in try/catch — falls back to DOM renderer
- Dispose terminal and addons in `onUnmounted` — xterm leaks memory if not cleaned up
- Handle container resize with `fitAddon.fit()` via ResizeObserver (debounced)
- Theme comes from `terminalTheme()` in `app/theme/tokens.ts`, not inline colours
- Real implementation: `packages/dashboard/app/composables/useTerminal.ts`

```typescript
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { CONSOLE_COLORS, terminalTheme } from '../theme/tokens';

async function init() {
  await loadTerminalFonts(document.fonts); // before open
  if (disposed || !containerRef.value) return;

  const terminal = new Terminal({
    cursorBlink: true,
    fontSize: 14,
    theme: terminalTheme(CONSOLE_COLORS.accent),
  });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.open(containerRef.value);
  fitAddon.fit();
  if (!isTouchDevice()) {
    try {
      terminal.loadAddon(new WebglAddon());
    } catch {
      /* DOM renderer fallback */
    }
  }
}

onMounted(() => {
  void init();
});
onUnmounted(() => {
  terminal.dispose();
});
```

- For replay: use serialize addon to snapshot terminal state at scrub points
- Never call `terminal.write()` with unsanitized HTML — xterm handles ANSI natively
- Session input: `terminal.onData(data => sendInput(sessionId, data))`
