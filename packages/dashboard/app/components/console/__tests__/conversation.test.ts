import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import type { TranscriptMessage } from '@chq/shared/browser';
import Conversation from '../Conversation.vue';

const messages: TranscriptMessage[] = [
  { role: 'user', text: 'Fix the bug' },
  { role: 'assistant', text: 'Looking\nat it' },
  { role: 'tool', toolName: 'Read', text: 'src/a.ts' },
];

describe('Conversation', () => {
  it('labels roles and renders a compact tool line', () => {
    const w = mount(Conversation, { props: { messages } });
    const items = w.findAll('li');
    expect(items).toHaveLength(3);
    expect(items[0]!.text()).toContain('You');
    expect(items[0]!.text()).toContain('Fix the bug');
    expect(items[1]!.text()).toContain('Claude');
    expect(items[2]!.text()).toBe('Read src/a.ts');
  });

  it('shows the truncated note only when truncated', () => {
    const on = mount(Conversation, { props: { messages, truncated: true } });
    expect(on.text()).toContain('Showing the most recent part of a long conversation');
    const off = mount(Conversation, { props: { messages } });
    expect(off.text()).not.toContain('Showing the most recent part');
  });

  it('renders loading, empty and error states', async () => {
    const loading = mount(Conversation, { props: { messages: [], loading: true } });
    expect(loading.text()).toContain('Loading');
    const empty = mount(Conversation, { props: { messages: [] } });
    expect(empty.text()).toContain('No messages yet');
    const err = mount(Conversation, { props: { messages: [], error: 'boom' } });
    expect(err.text()).toContain('boom');
    await err.find('button').trigger('click');
    expect(err.emitted('retry')).toHaveLength(1);
  });

  it('does not interpret text as HTML', () => {
    const w = mount(Conversation, {
      props: { messages: [{ role: 'assistant', text: '<img src=x onerror=alert(1)><b>hi</b>' }] },
    });
    expect(w.find('img').exists()).toBe(false);
    expect(w.find('b').exists()).toBe(false);
    expect(w.text()).toContain('<b>hi</b>');
  });
});
