import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { setActivePinia, createPinia } from 'pinia';
import SlotSquares from '../SlotSquares.vue';
import { useMachinesStore } from '../../../stores/machines';
import { useSessionsStore } from '../../../stores/sessions';
import type { MachineRecord, SessionRecord } from '@chq/shared/browser';

describe('SlotSquares', () => {
  it('fills used squares and outlines the rest', () => {
    const w = mount(SlotSquares, { props: { used: 2, total: 5 } });
    expect(w.findAll('[data-state="used"]')).toHaveLength(2);
    expect(w.findAll('[data-state="free"]')).toHaveLength(3);
    expect(w.findAll('[data-state="over"]')).toHaveLength(0);
  });

  it('shows over-capacity squares in the error state', () => {
    const w = mount(SlotSquares, { props: { used: 4, total: 2 } });
    expect(w.findAll('[data-state="used"]')).toHaveLength(2);
    expect(w.findAll('[data-state="over"]')).toHaveLength(2);
  });

  it('caps at 16 squares with +N beyond', () => {
    const w = mount(SlotSquares, { props: { used: 1, total: 20 } });
    expect(w.findAll('.slots__square')).toHaveLength(16);
    expect(w.text()).toContain('+4');
  });

  it('exposes accessible text', () => {
    const w = mount(SlotSquares, { props: { used: 1, total: 3, label: 'box' } });
    expect(w.attributes('aria-label')).toBe('box: 1 of 3 slots in use');
    expect(w.text()).toContain('1 of 3 slots in use');
  });
});

function machine(id: string, max: number): MachineRecord {
  return { id, display_name: id, status: 'online', last_seen: 1, max_sessions: max } as MachineRecord;
}
function session(id: string, machineId: string, status: string, kind?: string): SessionRecord {
  return { id, machine_id: machineId, status, kind } as unknown as SessionRecord;
}

describe('machines store slots and load', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('slotsFor counts only running non-terminal sessions on that machine', () => {
    const machines = useMachinesStore();
    const sessions = useSessionsStore();
    machines.machines = [machine('m1', 4), machine('m2', 2)];
    sessions.sessions = [
      session('a', 'm1', 'running'),
      session('b', 'm1', 'running', 'terminal'),
      session('c', 'm1', 'completed'),
      session('d', 'm2', 'running'),
      session('e', 'm1', 'running', 'claude'),
    ];
    expect(machines.slotsFor('m1')).toEqual({ used: 2, total: 4, free: 2 });
    expect(machines.slotsFor('m2')).toEqual({ used: 1, total: 2, free: 1 });
  });

  it('free never goes negative', () => {
    const machines = useMachinesStore();
    const sessions = useSessionsStore();
    machines.machines = [machine('m1', 1)];
    sessions.sessions = [session('a', 'm1', 'running'), session('b', 'm1', 'running')];
    expect(machines.slotsFor('m1')).toEqual({ used: 2, total: 1, free: 0 });
  });

  it('fetchLoad takes the latest point', async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      new Response(
        JSON.stringify([
          { recorded_at: 1, cpu_percent: 10, mem_percent: 20, active_sessions: 0 },
          { recorded_at: 2, cpu_percent: 30, mem_percent: 40, active_sessions: 1 },
        ]),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const store = useMachinesStore();
    await store.fetchLoad('m1');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/machines/m1/health?hours=0.5');
    expect(store.load['m1']).toEqual({ cpu: 30, mem: 40, at: 2, loading: false, error: null });
  });

  it('fetchLoad with empty array yields nulls', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]')));
    const store = useMachinesStore();
    await store.fetchLoad('m1');
    expect(store.load['m1']).toEqual({ cpu: null, mem: null, at: null, loading: false, error: null });
  });

  it('fetchLoad records an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 500 })));
    const store = useMachinesStore();
    await store.fetchLoad('m1');
    expect(store.load['m1']?.error).toBe('HTTP 500');
    expect(store.load['m1']?.loading).toBe(false);
  });
});
