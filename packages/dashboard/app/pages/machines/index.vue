<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { useMachinesStore } from '../../stores/machines';
import { useSessionsStore } from '../../stores/sessions';
import { useActivityStore } from '../../stores/activity';
import MachineCard from '../../components/machine/MachineCard.vue';

definePageMeta({ layout: 'default' });

const router = useRouter();
const store = useMachinesStore();
const sessionsStore = useSessionsStore();
const activity = useActivityStore();

const onlineCount = computed<number>(() => store.machines.filter((m) => m.status === 'online').length);

async function load(): Promise<void> {
  await Promise.all([store.fetchMachines(), sessionsStore.fetchSessions()]);
  await Promise.all([
    store.fetchAllLoad(),
    ...store.machines.map((m) => activity.fetchLanes({ minutes: 60, machineId: m.id })),
  ]);
}

onMounted(() => {
  void load();
  activity.startAutoRefresh();
});
onUnmounted(() => {
  activity.stopAutoRefresh();
});

function goToMachine(id: string): void {
  void router.push(`/machines/${id}`);
}
function openSession(id: string): void {
  void router.push(`/sessions/${id}`);
}
function replaySession(id: string): void {
  void router.push(`/sessions/${id}/replay`);
}
</script>

<template>
  <div class="machines">
    <header class="machines__head">
      <h1>Machines</h1>
      <span v-if="store.machines.length > 0" class="machines__count">
        {{ onlineCount }} / {{ store.machines.length }} online
      </span>
    </header>

    <p v-if="store.loading && store.machines.length === 0" class="machines__state">Loading machines</p>
    <div v-else-if="store.error" class="machines__state">
      <p>{{ store.error }}</p>
      <button type="button" class="machines__btn" @click="load()">Retry</button>
    </div>
    <p v-else-if="store.machines.length === 0" class="machines__state">
      No machines registered. Start an agent with <code>chq agent start</code>.
    </p>

    <div v-else class="machines__grid">
      <MachineCard
        v-for="machine in store.machines"
        :key="machine.id"
        :machine="machine"
        @select="goToMachine"
        @open-session="openSession"
        @replay-session="replaySession"
      />
    </div>
  </div>
</template>

<style scoped>
.machines__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.machines__head h1 {
  margin: 0;
  font-size: 24px;
  font-weight: 300;
}
.machines__count,
.machines__state {
  color: rgb(var(--v-theme-text-mid));
}
.machines__grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
}
@media (min-width: 960px) {
  .machines__grid {
    grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  }
}
.machines__btn {
  min-height: 44px;
  min-width: 44px;
  padding: 0 16px;
  border: 1px solid rgb(var(--v-border-color));
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
</style>
