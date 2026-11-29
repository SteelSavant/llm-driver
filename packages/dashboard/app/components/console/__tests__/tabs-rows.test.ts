import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import UnderlineTabs from '../UnderlineTabs.vue';
import RowList from '../RowList.vue';

const items = [
  { key: 'all', label: 'All', count: 3 },
  { key: 'running', label: 'Running' },
  { key: 'done', label: 'Done', count: 0 },
];

describe('UnderlineTabs', () => {
  it('marks the active tab selected with roving tabindex', () => {
    const wrapper = mount(UnderlineTabs, {
      props: { modelValue: 'running', items, label: 'Session filter' },
    });

    const tabs = wrapper.findAll('[role="tab"]');
    expect(wrapper.find('[role="tablist"]').attributes('aria-label')).toBe('Session filter');
    expect(tabs.map((t) => t.attributes('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(tabs.map((t) => t.attributes('tabindex'))).toEqual(['-1', '0', '-1']);
    expect(tabs[0]?.text()).toContain('3');
    expect(tabs[2]?.text()).toContain('0');
  });

  it('emits update:modelValue on click and arrow/Home/End keys', async () => {
    const wrapper = mount(UnderlineTabs, {
      props: { modelValue: 'all', items, label: 'Filter' },
      attachTo: document.body,
    });
    const tabs = wrapper.findAll('[role="tab"]');

    await tabs[1]?.trigger('click');
    await tabs[0]?.trigger('keydown', { key: 'ArrowRight' });
    await tabs[0]?.trigger('keydown', { key: 'ArrowLeft' });
    await tabs[0]?.trigger('keydown', { key: 'End' });
    await tabs[2]?.trigger('keydown', { key: 'Home' });

    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['running'],
      ['running'],
      ['done'],
      ['done'],
      ['all'],
    ]);
    wrapper.unmount();
  });
});

describe('RowList', () => {
  it('renders slot rows inside a list', () => {
    const wrapper = mount(RowList, { slots: { default: '<li>one</li><li>two</li>' } });

    expect(wrapper.find('ul[role="list"]').exists()).toBe(true);
    expect(wrapper.findAll('li')).toHaveLength(2);
  });

  it('shows loading with aria-busy', () => {
    const wrapper = mount(RowList, {
      props: { loading: true },
      slots: { default: '<li>one</li>' },
    });

    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true);
    expect(wrapper.find('li').exists()).toBe(false);
  });

  it('shows empty text', () => {
    const wrapper = mount(RowList, { props: { empty: true, emptyText: 'No sessions' } });

    expect(wrapper.text()).toContain('No sessions');
    expect(wrapper.find('ul').exists()).toBe(false);
  });

  it('shows error and emits retry', async () => {
    const wrapper = mount(RowList, { props: { error: 'Failed to load' } });

    expect(wrapper.text()).toContain('Failed to load');
    await wrapper.find('button').trigger('click');

    expect(wrapper.emitted('retry')).toHaveLength(1);
  });
});
