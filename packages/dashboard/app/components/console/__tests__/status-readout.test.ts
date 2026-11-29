import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import StatusWord from '../StatusWord.vue';
import Readout from '../Readout.vue';

describe('StatusWord', () => {
  it('renders the word and the tone', () => {
    const wrapper = mount(StatusWord, { props: { label: 'running', tone: 'accent' } });

    expect(wrapper.text()).toBe('running');
    expect(wrapper.attributes('data-tone')).toBe('accent');
    expect(wrapper.find('.status-word__square').exists()).toBe(true);
  });

  it('defaults to the mid tone', () => {
    const wrapper = mount(StatusWord, { props: { label: 'idle' } });

    expect(wrapper.attributes('data-tone')).toBe('mid');
  });
});

describe('Readout', () => {
  it('renders each label/value pair in a dl', () => {
    const wrapper = mount(Readout, {
      props: {
        items: [
          { label: 'Files', value: '12' },
          { label: 'Failed', value: '3', tone: 'fault' },
        ],
      },
    });

    expect(wrapper.element.tagName).toBe('DL');
    expect(wrapper.findAll('dt').map((n) => n.text())).toEqual(['Files', 'Failed']);
    expect(wrapper.findAll('dd').map((n) => n.text())).toEqual(['12', '3']);
  });
});
