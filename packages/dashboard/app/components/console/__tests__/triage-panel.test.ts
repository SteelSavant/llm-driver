import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import TriagePanel from '../TriagePanel.vue';
import type { AttentionEntry } from '../../../stores/attention';

function entry(n: number, overrides: Partial<AttentionEntry> = {}): AttentionEntry {
  return {
    id: `id-${n}`,
    sessionId: `sess-${n}`,
    machineId: 'devbox-01',
    state: 'awaiting_reply',
    reason: 'stop_question',
    summary: `summary ${n}`,
    autoContinueCount: 0,
    createdAt: 1000 + n,
    session: {
      name: `Session ${n}`,
      prompt: null,
      cwd: '/work',
      machineId: 'devbox-01',
      kind: null,
      isBackground: true,
      status: 'running',
      source: null,
      lastActivityAt: null,
    },
    approval: null,
    ...overrides,
  } as AttentionEntry;
}

const approval = entry(0, {
  state: 'awaiting_approval',
  createdAt: 1,
  approval: {
    id: 'appr-1',
    toolName: 'Bash',
    toolInput: 'pnpm test',
    riskLevel: 'medium',
    heldReason: null,
  },
} as Partial<AttentionEntry>);

enableAutoUnmount(afterEach);

const fetchMock = vi.fn();

function serve(items: AttentionEntry[]): void {
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).startsWith('/api/attention')) {
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TriagePanel', () => {
  it('renders the focused item', async () => {
    serve([approval]);
    const wrapper = mount(TriagePanel);
    await flushPromises();
    expect(wrapper.text()).toContain('Session 0');
    expect(wrapper.text()).toContain('Bash: pnpm test');
    expect(wrapper.text()).toContain('Approve');
  });

  it('shows the empty state', async () => {
    serve([]);
    const wrapper = mount(TriagePanel);
    await flushPromises();
    expect(wrapper.text()).toContain('Nothing needs you.');
  });

  it('shows an error with retry', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const wrapper = mount(TriagePanel);
    await flushPromises();
    expect(wrapper.text()).toContain('Failed to load inbox');
    serve([approval]);
    await wrapper.find('button.triage__btn').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Session 0');
  });

  it('caps up next at 5 and focuses on click', async () => {
    serve([approval, ...[1, 2, 3, 4, 5, 6, 7].map((n) => entry(n))]);
    const wrapper = mount(TriagePanel);
    await flushPromises();
    const rows = wrapper.findAll('button.triage__row');
    expect(rows).toHaveLength(5);
    expect(wrapper.text()).toContain('2 more in Inbox');
    await rows[2]!.trigger('click');
    expect(wrapper.find('.focus-card__title').text()).toBe('Session 3');
  });

  it('approve posts the decision with remember-as-rule', async () => {
    serve([approval]);
    const wrapper = mount(TriagePanel);
    await flushPromises();
    await wrapper.find('.focus-card__remember input').setValue(true);
    const approve = wrapper.findAll('button').find((b) => b.text() === 'Approve');
    await approve!.trigger('click');
    await flushPromises();
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/approvals/appr-1/respond'));
    expect(call).toBeDefined();
    expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({
      decision: 'approve',
      rememberAsRule: true,
    });
  });

  describe('keyboard shortcuts', () => {
    function press(key: string): void {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    }
    const respondCalls = (): unknown[] =>
      fetchMock.mock.calls.filter((c) => String(c[0]).includes('/respond'));

    afterEach(() => localStorage.removeItem('chq.shortcuts'));

    it('A approves an approval when keys are on', async () => {
      const { useShortcuts } = await import('../../../composables/useShortcuts');
      serve([approval]);
      const wrapper = mount(TriagePanel);
      await flushPromises();
      useShortcuts({}).setEnabled(true);
      press('a');
      await flushPromises();
      expect(respondCalls()).toHaveLength(1);
      useShortcuts({}).setEnabled(false);
      wrapper.unmount();
    });

    it('A does nothing for a question item and nothing when keys are off', async () => {
      const { useShortcuts } = await import('../../../composables/useShortcuts');
      serve([entry(1)]);
      const wrapper = mount(TriagePanel);
      await flushPromises();
      useShortcuts({}).setEnabled(true);
      press('a');
      await flushPromises();
      expect(respondCalls()).toHaveLength(0);
      useShortcuts({}).setEnabled(false);
      serve([approval]);
      wrapper.unmount();
      const w2 = mount(TriagePanel);
      await flushPromises();
      press('a');
      await flushPromises();
      expect(respondCalls()).toHaveLength(0);
      w2.unmount();
    });

    it('J focuses next and K goes back', async () => {
      const { useShortcuts } = await import('../../../composables/useShortcuts');
      serve([approval, entry(1), entry(2)]);
      const wrapper = mount(TriagePanel);
      await flushPromises();
      useShortcuts({}).setEnabled(true);
      const first = wrapper.find('.focus-card__title').text();
      press('j');
      await flushPromises();
      const second = wrapper.find('.focus-card__title').text();
      expect(second).not.toBe(first);
      press('k');
      await flushPromises();
      expect(wrapper.find('.focus-card__title').text()).toBe(first);
      useShortcuts({}).setEnabled(false);
      wrapper.unmount();
    });
  });
});
