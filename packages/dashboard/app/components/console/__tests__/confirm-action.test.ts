import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ConfirmStrip from '../ConfirmStrip.vue';
import ActionBar from '../ActionBar.vue';

const stripProps = {
  message: 'Delete this session?',
  cancelLabel: 'Keep',
  confirmLabel: 'Delete session',
};

describe('ConfirmStrip', () => {
  it('does not emit confirm on first render and focuses Cancel', () => {
    const wrapper = mount(ConfirmStrip, { props: stripProps, attachTo: document.body });

    expect(wrapper.emitted('confirm')).toBeUndefined();
    expect(wrapper.text()).toContain('Delete this session?');
    const buttons = wrapper.findAll('button');
    expect(buttons[0]?.text()).toBe('Keep');
    expect(document.activeElement).toBe(buttons[0]?.element);
    wrapper.unmount();
  });

  it('emits cancel on Escape', async () => {
    const wrapper = mount(ConfirmStrip, { props: stripProps });

    await wrapper.trigger('keydown', { key: 'Escape' });

    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('confirm')).toBeUndefined();
  });

  it('emits confirm only on confirm click', async () => {
    const wrapper = mount(ConfirmStrip, { props: stripProps });

    await wrapper.findAll('button')[1]?.trigger('click');

    expect(wrapper.emitted('confirm')).toHaveLength(1);
  });

  it('disables both buttons when busy', () => {
    const wrapper = mount(ConfirmStrip, { props: { ...stripProps, busy: true } });

    const buttons = wrapper.findAll('button');
    expect(buttons.every((b) => b.attributes('disabled') !== undefined)).toBe(true);
  });
});

describe('ActionBar', () => {
  it('disables both buttons when busy', () => {
    const wrapper = mount(ActionBar, {
      props: { primaryLabel: 'Approve', secondaryLabel: 'Deny', busy: true },
    });

    const buttons = wrapper.findAll('button');
    expect(buttons).toHaveLength(2);
    expect(buttons.every((b) => b.attributes('disabled') !== undefined)).toBe(true);
  });

  it('disables only the primary when primaryDisabled', () => {
    const wrapper = mount(ActionBar, {
      props: { primaryLabel: 'Approve', secondaryLabel: 'Deny', primaryDisabled: true },
    });

    const buttons = wrapper.findAll('button');
    expect(buttons[0]?.attributes('disabled')).toBeUndefined();
    expect(buttons[1]?.attributes('disabled')).toBeDefined();
  });

  it('emits primary and secondary and renders the slot', async () => {
    const wrapper = mount(ActionBar, {
      props: { primaryLabel: 'Approve', secondaryLabel: 'Deny', secondaryTone: 'fault' },
      slots: { default: '<p>extra</p>' },
    });

    await wrapper.findAll('button')[0]?.trigger('click');
    await wrapper.findAll('button')[1]?.trigger('click');

    expect(wrapper.text()).toContain('extra');
    expect(wrapper.emitted('secondary')).toHaveLength(1);
    expect(wrapper.emitted('primary')).toHaveLength(1);
  });
});
