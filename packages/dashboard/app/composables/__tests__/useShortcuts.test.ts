import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import { useShortcuts } from '../useShortcuts';

type Setup = ReturnType<typeof useShortcuts>;

function host(a: () => void, opts?: { allowWhenDisabled?: string[] }, out?: { api?: Setup }) {
  return defineComponent({
    setup() {
      const api = useShortcuts({ a, 'mod+k': a }, opts);
      if (out) out.api = api;
      return () => h('div', { 'data-testid': 'root' });
    },
  });
}

function press(target: Element | Document, init: KeyboardEventInit): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(ev);
  return ev;
}

let wrapper: VueWrapper | undefined;
const extra: Element[] = [];

function add(html: string): Element {
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  document.body.appendChild(wrap);
  extra.push(wrap);
  return wrap;
}

function mountHost(a: () => void, opts?: { allowWhenDisabled?: string[] }): Setup {
  const out: { api?: Setup } = {};
  wrapper = mount(host(a, opts, out), { attachTo: document.body });
  return out.api!;
}

beforeEach(() => {
  localStorage.clear();
  // reset shared state to the default
  const out: { api?: Setup } = {};
  mount(host(() => {}, undefined, out)).unmount();
  out.api!.setEnabled(false);
  localStorage.clear();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  extra.splice(0).forEach((el) => el.remove());
  (document.activeElement as HTMLElement | null)?.blur?.();
});

describe('useShortcuts', () => {
  it('is disabled by default: a does nothing', () => {
    const fn = vi.fn();
    mountHost(fn);
    const ev = press(document.body, { key: 'a' });
    expect(fn).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it('fires and preventDefaults when enabled', () => {
    const fn = vi.fn();
    mountHost(fn).setEnabled(true);
    const ev = press(document.body, { key: 'a' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('persists across instances via localStorage', () => {
    mountHost(vi.fn()).setEnabled(true);
    expect(localStorage.getItem('chq.shortcuts')).toBe('on');
    wrapper!.unmount();
    const second = mountHost(vi.fn());
    expect(second.enabled.value).toBe(true);
    second.setEnabled(false);
    expect(localStorage.getItem('chq.shortcuts')).toBe('off');
  });

  it.each([
    ['input', '<input id="t">', '#t'],
    ['textarea', '<textarea id="t"></textarea>', '#t'],
    ['contenteditable', '<div id="t" contenteditable="true">x</div>', '#t'],
    ['role=textbox', '<div id="t" role="textbox" tabindex="0">x</div>', '#t'],
    ['xterm textarea', '<div class="xterm"><textarea class="xterm-helper-textarea" id="t"></textarea></div>', '#t'],
    ['data-shortcuts=off', '<div data-shortcuts="off"><button id="t">b</button></div>', '#t'],
  ])('is suppressed from %s even when enabled', (_n, html, sel) => {
    const fn = vi.fn();
    mountHost(fn).setEnabled(true);
    const el = add(html).querySelector<HTMLElement>(sel)!;
    el.focus();
    const ev = press(el, { key: 'a' });
    expect(fn).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it('is suppressed when focus is in xterm even if the event targets body', () => {
    const fn = vi.fn();
    mountHost(fn).setEnabled(true);
    add('<div class="xterm"><textarea class="xterm-helper-textarea" id="t"></textarea></div>')
      .querySelector<HTMLElement>('#t')!.focus();
    press(document.body, { key: 'a' });
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ['ctrlKey'], ['metaKey'], ['altKey'], ['shiftKey'],
  ])('ignores %s + a', (mod) => {
    const fn = vi.fn();
    mountHost(fn).setEnabled(true);
    press(document.body, { key: 'a', [mod]: true });
    expect(fn).not.toHaveBeenCalled();
  });

  it('mod+k fires when disabled if allowed, not otherwise', () => {
    const fn = vi.fn();
    mountHost(fn, { allowWhenDisabled: ['mod+k'] });
    const mac = /mac|iphone|ipad|ipod/i.test(navigator.platform);
    const init = mac ? { key: 'k', metaKey: true } : { key: 'k', ctrlKey: true };
    press(document.body, init);
    expect(fn).toHaveBeenCalledTimes(1);
    wrapper!.unmount();
    const fn2 = vi.fn();
    mountHost(fn2);
    press(document.body, init);
    expect(fn2).not.toHaveBeenCalled();
  });

  it('mod+k never fires from an input or .xterm', () => {
    const fn = vi.fn();
    mountHost(fn, { allowWhenDisabled: ['mod+k'] });
    const mac = /mac|iphone|ipad|ipod/i.test(navigator.platform);
    const init = mac ? { key: 'k', metaKey: true } : { key: 'k', ctrlKey: true };
    const root = add('<input id="i"><div class="xterm"><textarea class="xterm-helper-textarea" id="x"></textarea></div>');
    press(root.querySelector('#i')!, init);
    press(root.querySelector('#x')!, init);
    expect(fn).not.toHaveBeenCalled();
  });

  it('removes the listener on unmount', () => {
    const fn = vi.fn();
    mountHost(fn).setEnabled(true);
    wrapper!.unmount();
    wrapper = undefined;
    press(document.body, { key: 'a' });
    expect(fn).not.toHaveBeenCalled();
  });
});
