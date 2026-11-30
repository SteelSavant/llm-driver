import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import CommandBar from '../CommandBar.vue';

const items = [
  { id: 'a', label: 'Inbox', hint: '/inbox', to: '/inbox' },
  { id: 'b', label: 'Sessions', hint: '/sessions', to: '/sessions' },
  { id: 'c', label: 'Fix login bug', hint: 'devbox / main', to: '/sessions/c' },
];

function make(
  list: Array<{ id: string; label: string; hint?: string; to: string }> = items,
  open = true,
) {
  return mount(CommandBar, { props: { open, items: list }, attachTo: document.body });
}

describe('CommandBar', () => {
  it('filters case-insensitively on label and hint', async () => {
    const w = make();
    await w.find('input').setValue('DEVBOX');
    const opts = w.findAll('[role="option"]');
    expect(opts).toHaveLength(1);
    expect(opts[0]!.text()).toContain('Fix login bug');
    w.unmount();
  });

  it('caps results at 8', () => {
    const many: Array<{ id: string; label: string; hint?: string; to: string }> = Array.from(
      { length: 20 },
      (_, i) => ({ id: `n${i}`, label: `Item ${i}`, to: `/x/${i}` }),
    );
    const w = make(many);
    expect(w.findAll('[role="option"]')).toHaveLength(8);
    w.unmount();
  });

  it('arrow keys move the active option', async () => {
    const w = make();
    const input = w.find('input');
    expect(input.attributes('aria-activedescendant')).toBe('cmd-opt-a');
    await input.trigger('keydown', { key: 'ArrowDown' });
    expect(input.attributes('aria-activedescendant')).toBe('cmd-opt-b');
    await input.trigger('keydown', { key: 'ArrowUp' });
    expect(input.attributes('aria-activedescendant')).toBe('cmd-opt-a');
    w.unmount();
  });

  it('Enter emits navigate and closes', async () => {
    const w = make();
    const input = w.find('input');
    await input.trigger('keydown', { key: 'ArrowDown' });
    await input.trigger('keydown', { key: 'Enter' });
    expect(w.emitted('navigate')![0]).toEqual(['/sessions']);
    expect(w.emitted('update:open')![0]).toEqual([false]);
    w.unmount();
  });

  it('Escape closes', async () => {
    const w = make();
    await w.find('input').trigger('keydown', { key: 'Escape' });
    expect(w.emitted('update:open')![0]).toEqual([false]);
    expect(w.emitted('navigate')).toBeUndefined();
    w.unmount();
  });

  it('focuses the input on open and restores focus on close', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const w = make(items, false);
    await w.setProps({ open: true });
    await w.vm.$nextTick();
    expect(document.activeElement).toBe(w.find('input').element);
    await w.setProps({ open: false });
    expect(document.activeElement).toBe(trigger);
    w.unmount();
    trigger.remove();
  });

  it('shows No matches', async () => {
    const w = make();
    await w.find('input').setValue('zzzz');
    expect(w.text()).toContain('No matches');
    expect(w.findAll('[role="option"]')).toHaveLength(0);
    w.unmount();
  });

  it('marks root data-shortcuts=off with dialog semantics', () => {
    const w = make();
    expect(w.find('[data-shortcuts="off"]').exists()).toBe(true);
    expect(w.find('[role="dialog"]').attributes('aria-modal')).toBe('true');
    w.unmount();
  });
});
