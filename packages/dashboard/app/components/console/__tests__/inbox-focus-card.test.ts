import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import InboxFocusCard from '../InboxFocusCard.vue';
import type { AttentionEntry } from '../../../stores/attention';

const NOW = 1_000_000;

function entry(overrides: Partial<AttentionEntry> = {}): AttentionEntry {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    sessionId: 'sess-1',
    machineId: 'devbox-01',
    state: 'awaiting_approval',
    reason: 'permission_prompt',
    summary: 'Waiting for approval',
    autoContinueCount: 0,
    createdAt: NOW - 120,
    session: {
      name: 'Add inbox tabs',
      prompt: null,
      cwd: '/home/dev/claudeHQ',
      machineId: 'devbox-01',
      kind: null,
      isBackground: true,
      status: 'running',
      source: null,
      lastActivityAt: null,
    },
    approval: {
      id: 'appr-1',
      toolName: 'Bash',
      toolInput: 'pnpm test',
      riskLevel: 'medium',
      heldReason: 'no policy rule covers test commands.',
    },
    ...overrides,
  } as AttentionEntry;
}

describe('InboxFocusCard', () => {
  it('renders an approval with payload, risk, age and held reason', () => {
    const wrapper = mount(InboxFocusCard, { props: { item: entry(), now: NOW } });

    const text = wrapper.text();
    expect(text).toContain('Approval');
    expect(text).toContain('Medium risk');
    expect(text).toContain('2m ago');
    expect(text).toContain('Add inbox tabs');
    expect(text).toContain('devbox-01 / /home/dev/claudeHQ');
    expect(text).toContain('Bash: pnpm test');
    expect(text).toContain('Held because no policy rule covers test commands.');
    expect(text).toContain('Remember for similar requests');
  });

  it('omits the held line when there is no reason', () => {
    const item = entry();
    item.approval = { ...item.approval!, heldReason: null };
    const wrapper = mount(InboxFocusCard, { props: { item, now: NOW } });

    expect(wrapper.text()).not.toContain('Held because');
  });

  it('emits rememberAsRule updates from the checkbox', async () => {
    const wrapper = mount(InboxFocusCard, { props: { item: entry(), now: NOW } });

    await wrapper.find('input[type="checkbox"]').setValue(true);

    expect(wrapper.emitted('update:rememberAsRule')?.[0]).toEqual([true]);
  });

  it('links to the session when an approval item has no pending approval', () => {
    const wrapper = mount(InboxFocusCard, { props: { item: entry({ approval: null }), now: NOW } });

    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('No approval is pending');
  });

  it('shows a reply input for background questions and emits drafts', async () => {
    const item = entry({
      state: 'awaiting_reply',
      approval: null,
      lastAssistantMessage: 'Which retention window?',
    });
    const wrapper = mount(InboxFocusCard, { props: { item, now: NOW, draft: '' } });

    expect(wrapper.text()).toContain('Which retention window?');
    await wrapper.find('input[type="text"]').setValue('7 days');

    expect(wrapper.emitted('update:draft')?.[0]).toEqual(['7 days']);
  });

  it('tells the user to reply in the terminal for non-background questions', () => {
    const item = entry({ state: 'awaiting_reply', approval: null });
    item.session = { ...item.session, isBackground: false };
    const wrapper = mount(InboxFocusCard, { props: { item, now: NOW } });

    expect(wrapper.find('input[type="text"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Started in a terminal: reply there.');
  });

  it('shows the action error and emits resolve and open-session', async () => {
    const wrapper = mount(InboxFocusCard, {
      props: {
        item: entry({ state: 'stalled', approval: null }),
        now: NOW,
        actionError: 'HTTP 500',
      },
    });

    expect(wrapper.text()).toContain('Stalled');
    expect(wrapper.text()).toContain('HTTP 500');
    await wrapper.find('button').trigger('click');
    await wrapper.find('.focus-card__links a').trigger('click');

    expect(wrapper.emitted('resolve')).toHaveLength(1);
    expect(wrapper.emitted('open-session')).toHaveLength(1);
  });
});
