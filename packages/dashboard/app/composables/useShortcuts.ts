import { onMounted, onUnmounted, ref, type Ref } from 'vue';

const STORAGE_KEY = 'chq.shortcuts';

const BLOCKING_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '.xterm',
  '.xterm-helper-textarea',
  '[data-shortcuts="off"]',
].join(',');

function readStored(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Shared across every caller: one switch for the whole app. */
const enabled = ref<boolean>(readStored());

export type ShortcutHandler = (e: KeyboardEvent) => void;

export interface ShortcutOptions {
  /** Binding keys (e.g. 'mod+k') that may fire while shortcuts are switched off. */
  allowWhenDisabled?: string[];
}

export interface UseShortcutsReturn {
  enabled: Ref<boolean>;
  setEnabled: (value: boolean) => void;
}

function setEnabled(value: boolean): void {
  enabled.value = value;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, value ? 'on' : 'off');
  } catch {
    /* storage unavailable: keep the in-memory value */
  }
}

function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function isBlocked(el: EventTarget | null): boolean {
  return el instanceof Element && el.closest(BLOCKING_SELECTOR) !== null;
}

/** Normalised binding key for an event, or null when modifiers make it unbindable. */
function normalise(e: KeyboardEvent): string | null {
  const key = e.key.toLowerCase();
  const mac = isMac();
  const mod = mac ? e.metaKey : e.ctrlKey;
  const otherMod = mac ? e.ctrlKey : e.metaKey;
  if (otherMod || e.altKey) return null;
  if (mod) return e.shiftKey ? null : `mod+${key}`;
  if (e.shiftKey && key.length === 1) return null;
  return key;
}

/**
 * Registers one window keydown listener while the host component is mounted.
 * Never fires from inputs, contenteditable, role=textbox, `.xterm` or `[data-shortcuts="off"]`,
 * so keys cannot reach the PTY or swallow typing. Off by default (WCAG 2.1.4).
 * @param bindings - normalised key ('a', 'mod+k', 'escape') to handler
 * @param opts - `allowWhenDisabled`: keys that still fire while shortcuts are off
 * @returns shared `enabled` ref and `setEnabled` (persisted in localStorage 'chq.shortcuts')
 */
export function useShortcuts(
  bindings: Record<string, ShortcutHandler>,
  opts: ShortcutOptions = {},
): UseShortcutsReturn {
  const allowed = new Set(opts.allowWhenDisabled ?? []);

  function onKeydown(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing) return;
    if (isBlocked(e.target) || isBlocked(document.activeElement)) return;
    const key = normalise(e);
    if (key === null || !Object.prototype.hasOwnProperty.call(bindings, key)) return;
    if (!enabled.value && !allowed.has(key)) return;
    e.preventDefault();
    bindings[key]!(e);
  }

  onMounted(() => window.addEventListener('keydown', onKeydown));
  onUnmounted(() => window.removeEventListener('keydown', onKeydown));

  return { enabled, setEnabled };
}
