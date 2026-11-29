import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ApprovalCard from '../ApprovalCard.vue';
import type { ApprovalRequest } from '@chq/shared/browser';

function approval(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'appr-1',
    session_id: 'abcdef1234567890',
    machine_id: 'devbox-01',
    request_type: 'permission',
    source: 'hook',
    tool_name: 'Bash',
    tool_input: JSON.stringify({ command: 'pnpm test' }),
    risk_level: 'medium',
    status: 'pending',
    held_reason: 'no rule covers test commands',
    timeout_seconds: 300,
    timeout_action: 'deny',
    timeout_at: 0,
    created_at: Math.floor(Date.now() / 1000) - 120,
    ...overrides,
  } as ApprovalRequest;
}

describe('ApprovalCard', () => {
  it('renders risk, tool, command, session, machine and held reason', () => {
    const wrapper = mount(ApprovalCard, { props: { approval: approval() } });
    const text = wrapper.text();
    expect(text).toContain('medium risk');
    expect(text).toContain('Bash');
    expect(text).toContain('pnpm test');
    expect(text).toContain('abcdef12');
    expect(text).toContain('devbox-01');
    expect(text).toContain('Held because no rule covers test commands');
    expect(text).toContain('2m ago');
  });

  it('emits approve and deny from the action buttons', async () => {
    const wrapper = mount(ApprovalCard, { props: { approval: approval() } });
    const buttons = wrapper.findAll('.acard__actions button');
    expect(buttons.map((b) => b.text())).toEqual(['Deny', 'Approve']);
    await buttons[0]!.trigger('click');
    await buttons[1]!.trigger('click');
    expect(wrapper.emitted('deny')).toHaveLength(1);
    expect(wrapper.emitted('approve')).toHaveLength(1);
  });

  it('emits open when the body is clicked', async () => {
    const wrapper = mount(ApprovalCard, { props: { approval: approval() } });
    await wrapper.find('.acard__body').trigger('click');
    expect(wrapper.emitted('open')).toHaveLength(1);
  });

  it('shows a single Answer button for non-permission requests', async () => {
    const wrapper = mount(ApprovalCard, {
      props: { approval: approval({ request_type: 'ask_user', tool_name: undefined }) },
    });
    const buttons = wrapper.findAll('.acard__actions button');
    expect(buttons.map((b) => b.text())).toEqual(['Answer']);
    await buttons[0]!.trigger('click');
    expect(wrapper.emitted('open')).toHaveLength(1);
    expect(wrapper.emitted('approve')).toBeUndefined();
  });

  it('disables actions while busy', () => {
    const wrapper = mount(ApprovalCard, { props: { approval: approval(), busy: true } });
    for (const b of wrapper.findAll('.acard__actions button')) {
      expect(b.attributes('disabled')).toBeDefined();
    }
  });
});
