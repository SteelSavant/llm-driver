import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ConversationPanel from '../ConversationPanel.vue';

function okResponse(messages: unknown[]): Response {
  return { ok: true, status: 200, json: async () => ({ messages, truncated: false }) } as Response;
}

describe('ConversationPanel', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows fetched messages', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse([{ role: 'user', text: 'Fix the bug' }]));
    vi.stubGlobal('fetch', fetchMock);
    const w = mount(ConversationPanel, { props: { sessionId: 's1' } });
    await flushPromises();
    expect(w.text()).toContain('Fix the bug');
    expect(fetchMock.mock.calls[0]![0]).toContain('/api/sessions/s1/transcript');
  });

  it('shows the empty state', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okResponse([])));
    const w = mount(ConversationPanel, { props: { sessionId: 's1' } });
    await flushPromises();
    expect(w.text()).toContain('No messages yet');
  });

  it('shows an error and retries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
      .mockResolvedValueOnce(okResponse([{ role: 'assistant', text: 'back' }]));
    vi.stubGlobal('fetch', fetchMock);
    const w = mount(ConversationPanel, { props: { sessionId: 's1' } });
    await flushPromises();
    expect(w.text()).toContain('boom');
    const retry = w.findAll('button').find((b) => b.text().includes('Retry'));
    expect(retry).toBeDefined();
    await retry!.trigger('click');
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(w.text()).toContain('back');
  });

  it('polls while active and clears the interval on unmount', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(okResponse([]));
    vi.stubGlobal('fetch', fetchMock);
    const w = mount(ConversationPanel, { props: { sessionId: 's1' } });
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    w.unmount();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
