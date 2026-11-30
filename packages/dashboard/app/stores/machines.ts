import { ref, computed } from 'vue';
import { defineStore } from 'pinia';
import { useSessionsStore } from './sessions';
import type { MachineRecord, HubToDashboardMessage } from '@chq/shared/browser';

export interface MachineLoad {
  cpu: number | null;
  mem: number | null;
  at: number | null;
  loading: boolean;
  error: string | null;
}

export interface MachineSlots {
  used: number;
  total: number;
  free: number;
}

interface HealthPoint {
  recorded_at: number;
  cpu_percent: number;
  mem_percent: number;
  active_sessions: number;
}

export const useMachinesStore = defineStore('machines', () => {
  const machines = ref<MachineRecord[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);

  const onlineMachines = computed(() =>
    machines.value.filter((m) => m.status === 'online'),
  );

  const machineById = computed(() => {
    const map = new Map<string, MachineRecord>();
    for (const m of machines.value) {
      map.set(m.id, m);
    }
    return map;
  });

  async function fetchMachines(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const res = await fetch('/api/machines');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      machines.value = (await res.json()) as MachineRecord[];
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to fetch machines';
    } finally {
      loading.value = false;
    }
  }

  const load = ref<Record<string, MachineLoad>>({});

  async function fetchLoad(machineId: string): Promise<void> {
    const prev = load.value[machineId];
    load.value[machineId] = {
      cpu: prev?.cpu ?? null,
      mem: prev?.mem ?? null,
      at: prev?.at ?? null,
      loading: true,
      error: null,
    };
    try {
      const res = await fetch(`/api/machines/${encodeURIComponent(machineId)}/health?hours=0.5`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const points = (await res.json()) as HealthPoint[];
      const latest = points[points.length - 1];
      load.value[machineId] = {
        cpu: latest?.cpu_percent ?? null,
        mem: latest?.mem_percent ?? null,
        at: latest?.recorded_at ?? null,
        loading: false,
        error: null,
      };
    } catch (e) {
      load.value[machineId] = {
        cpu: prev?.cpu ?? null,
        mem: prev?.mem ?? null,
        at: prev?.at ?? null,
        loading: false,
        error: e instanceof Error ? e.message : 'Failed to fetch machine load',
      };
    }
  }

  async function fetchAllLoad(): Promise<void> {
    await Promise.all(onlineMachines.value.map((m) => fetchLoad(m.id)));
  }

  function slotsFor(machineId: string): MachineSlots {
    const sessionsStore = useSessionsStore();
    const used = sessionsStore.sessions.filter(
      (s) => s.machine_id === machineId && s.status === 'running' && s.kind !== 'terminal',
    ).length;
    const total = machineById.value.get(machineId)?.max_sessions ?? 0;
    return { used, total, free: Math.max(0, total - used) };
  }

  function handleWsMessage(msg: HubToDashboardMessage): void {
    // ME-24: extract into a local const so TypeScript narrows correctly even
    // if the compiler cannot prove msg.machine is stable across the block.
    if (msg.type === 'machine:updated') {
      const machine = msg.machine;
      const idx = machines.value.findIndex((m) => m.id === machine.id);
      if (idx >= 0) {
        machines.value[idx] = machine;
      } else {
        machines.value.push(machine);
      }
    }
  }

  return {
    machines,
    loading,
    error,
    onlineMachines,
    machineById,
    load,
    fetchMachines,
    fetchLoad,
    fetchAllLoad,
    slotsFor,
    handleWsMessage,
  };
});
