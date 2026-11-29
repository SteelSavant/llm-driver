import { describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';

describe('dashboard test harness', () => {
  it('mounts a render-function component and reads its text', () => {
    const Hello = defineComponent({
      props: { name: { type: String, required: true } },
      setup(props) {
        return () => h('p', `hello ${props.name}`);
      },
    });

    const wrapper = mount(Hello, { props: { name: 'console' } });

    expect(wrapper.text()).toBe('hello console');
  });
});
