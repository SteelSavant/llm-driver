import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import type { ApprovalRequest } from '@chq/shared/browser';
import ApprovalBanner from '../ApprovalBanner.vue';

function makeApproval(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'a1',
    session_id: 's1',
    machine_id: 'm1',
    request_type: 'tool_use',
    source: 'hook',
    tool_name: 'Bash',
    tool_input: JSON.stringify({ command: 'rm -rf build' }),
    risk_level: 'high',
    status: 'pending',
    timeout_seconds: 300,
    timeout_action: 'deny',
    timeout_at: 2000,
    created_at: 1000,
    ...overrides,
  } as ApprovalRequest;
}

describe('ApprovalBanner', () => {
  it('shows the risk word, tool and extracted command', () => {
    const wrapper = mount(ApprovalBanner, { props: { approval: makeApproval() } });

    expect(wrapper.text()).toContain('high risk');
    expect(wrapper.text()).toContain('Bash');
    expect(wrapper.find('pre').text()).toBe('rm -rf build');
    expect(wrapper.find('[data-tone="fault"]').exists()).toBe(true);
  });

  it('falls back to the raw string, truncated to 400 chars', () => {
    const raw = 'x'.repeat(500);
    const wrapper = mount(ApprovalBanner, {
      props: { approval: makeApproval({ tool_input: raw }) },
    });

    expect(wrapper.find('pre').text()).toBe('x'.repeat(400));
  });

  it('shows Held because only when held_reason is present', () => {
    const without = mount(ApprovalBanner, { props: { approval: makeApproval() } });
    const withReason = mount(ApprovalBanner, {
      props: { approval: makeApproval({ held_reason: 'it touches a protected path' }) },
    });

    expect(without.text()).not.toContain('Held because');
    expect(withReason.text()).toContain('Held because it touches a protected path');
  });

  it('emits approve with the remember flag and deny', async () => {
    const wrapper = mount(ApprovalBanner, { props: { approval: makeApproval() } });
    const buttons = wrapper.findAll('button');

    await buttons[0]?.trigger('click');
    await wrapper.find('input[type="checkbox"]').setValue(true);
    await buttons[1]?.trigger('click');

    expect(buttons[0]?.text()).toBe('Deny');
    expect(wrapper.emitted('deny')).toHaveLength(1);
    expect(wrapper.emitted('approve')).toEqual([[true]]);
  });

  it('disables actions while busy and shows the error', () => {
    const wrapper = mount(ApprovalBanner, {
      props: { approval: makeApproval(), busy: true, error: 'HTTP 500' },
    });

    expect(wrapper.findAll('button').every((b) => b.attributes('disabled') !== undefined)).toBe(
      true,
    );
    expect(wrapper.text()).toContain('HTTP 500');
  });
});
