<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useDisplay } from 'vuetify';
import { useActivityStore } from '../stores/activity';
import ConsoleLanes from '../components/console/Lanes.vue';
import ConsoleReadout, { type ReadoutItem } from '../components/console/Readout.vue';
import ConsoleTriagePanel from '../components/console/TriagePanel.vue';
import { useSessionsStore } from '../stores/sessions';
import { useMachinesStore } from '../stores/machines';
import MachineCard from '../components/machine/MachineCard.vue';
import NewSessionModal from '../components/session/NewSessionModal.vue';

definePageMeta({ layout: 'default' });

const router = useRouter();
const sessionsStore = useSessionsStore();
const machinesStore = useMachinesStore();
const activityStore = useActivityStore();
const { mdAndUp } = useDisplay();
const showNewSession = ref(false);
const now = ref(Math.floor(Date.now() / 1000));
let tick: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  sessionsStore.fetchSessions();
  machinesStore.fetchMachines();
  void activityStore.fetchLanes({ minutes: 60 });
  activityStore.startAutoRefresh();
  tick = setInterval(() => {
    now.value = Math.floor(Date.now() / 1000);
  }, 30_000);
});

onUnmounted(() => {
  activityStore.stopAutoRefresh();
  if (tick) clearInterval(tick);
});

const lanes = computed(() => activityStore.lanesFor('all'));

const readout = computed<ReadoutItem[]>(() => {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const startSec = Math.floor(dayStart.getTime() / 1000);
  const finishedToday = sessionsStore.finishedSessions.filter(
    (s) => (s.ended_at ?? s.last_activity_at ?? s.created_at) >= startSec,
  ).length;
  const waiting = sessionsStore.waitingSessions.length;
  return [
    { label: 'Running', value: String(sessionsStore.runningSessions.length), tone: 'accent' },
    { label: 'Waiting', value: String(waiting), tone: waiting > 0 ? 'amber' : undefined },
    { label: 'Finished today', value: String(finishedToday) },
    {
      label: 'Machines online',
      value: `${machinesStore.onlineMachines.length}/${machinesStore.machines.length}`,
    },
  ];
});

function goToMachine(id: string): void {
  router.push(`/machines/${id}`);
}

function goToSession(id: string): void {
  router.push(`/sessions/${id}`);
}

function goToReplay(id: string): void {
  router.push(`/sessions/${id}/replay`);
}

function onSessionCreated(id: string): void {
  router.push(`/sessions/${id}`);
}

const statusColor: Record<string, string> = {
  running: 'success',
  completed: 'default',
  failed: 'error',
  queued: 'info',
};
</script>

<template>
  <div>
    <div class="d-flex align-center justify-space-between mb-6">
      <h1 class="text-h4 font-weight-bold">Overview</h1>
      <v-btn color="primary" prepend-icon="mdi-plus" @click="showNewSession = true">
        New Session
      </v-btn>
    </div>

    <div v-if="mdAndUp" class="deck">
      <div class="deck__main">
        <ConsoleReadout :items="readout" />
        <section class="deck__section" aria-label="Activity, last 60 minutes">
          <h2 class="deck__heading">Last 60 minutes</h2>
          <p v-if="lanes.loading && lanes.lanes.length === 0" class="deck__state" role="status">
            Loading...
          </p>
          <div v-else-if="lanes.error" class="deck__state" role="alert">
            <p class="deck__error">Failed to load activity: {{ lanes.error }}</p>
            <button type="button" class="deck__btn" @click="activityStore.fetchLanes({ minutes: 60 })">
              Retry
            </button>
          </div>
          <p v-else-if="lanes.lanes.length === 0" class="deck__state">
            No session activity in the last hour.
          </p>
          <ConsoleLanes
            v-else
            :from="lanes.from"
            :to="lanes.to"
            :lanes="lanes.lanes"
            :now="now"
            @select="goToSession"
          />
        </section>
      </div>
      <aside class="deck__side">
        <ConsoleTriagePanel @open-session="goToSession" @open-inbox="router.push('/inbox')" />
      </aside>
    </div>

    <template v-else>
    <!-- Machines -->
    <h2 class="text-h6 mb-3">Machines</h2>
    <v-skeleton-loader v-if="machinesStore.loading" type="card" />
    <v-alert v-else-if="machinesStore.error" type="error" variant="tonal">
      {{ machinesStore.error }}
      <template #append>
        <v-btn variant="text" size="small" @click="machinesStore.fetchMachines()">Retry</v-btn>
      </template>
    </v-alert>
    <v-alert v-else-if="machinesStore.machines.length === 0" type="info" variant="tonal">
      No machines registered. Start an agent with <code>chq agent start</code>.
    </v-alert>
    <v-row v-else>
      <v-col v-for="machine in machinesStore.machines" :key="machine.id" cols="12" sm="6" md="4" lg="3">
        <MachineCard
          :machine="machine"
          @select="goToMachine"
          @open-session="goToSession"
          @replay-session="goToReplay"
        />
      </v-col>
    </v-row>

    <!-- Sessions -->
    <h2 class="text-h6 mt-8 mb-3">Recent Sessions</h2>
    <v-skeleton-loader v-if="sessionsStore.loading" type="table" />
    <v-alert v-else-if="sessionsStore.error" type="error" variant="tonal">
      {{ sessionsStore.error }}
      <template #append>
        <v-btn variant="text" size="small" @click="sessionsStore.fetchSessions()">Retry</v-btn>
      </template>
    </v-alert>
    <v-alert v-else-if="sessionsStore.sessions.length === 0" type="info" variant="tonal">
      No sessions yet. Start one with the button above.
    </v-alert>
    <v-data-table
      v-else
      :items="sessionsStore.sessions"
      :headers="[
        { title: 'Status', key: 'status', width: '100px' },
        { title: 'Prompt', key: 'prompt' },
        { title: 'Machine', key: 'machine_id', width: '150px' },
        { title: 'Created', key: 'created_at', width: '150px' },
        { title: '', key: 'actions', width: '100px', sortable: false },
      ]"
      density="comfortable"
      hover
      @click:row="(_: unknown, row: { item: { id: string } }) => goToSession(row.item.id)"
    >
      <template #item.status="{ value }">
        <v-chip :color="statusColor[value as string] ?? 'default'" size="small">
          {{ value }}
        </v-chip>
      </template>
      <template #item.prompt="{ value }">
        <span class="text-truncate d-inline-block" style="max-width: 400px">{{ value }}</span>
      </template>
      <template #item.created_at="{ value }">
        {{ new Date((value as number) * 1000).toLocaleTimeString() }}
      </template>
      <template #item.actions="{ item }">
        <v-btn icon="mdi-console" size="small" variant="text" @click.stop="goToSession((item as { id: string }).id)" />
      </template>
    </v-data-table>

    </template>

    <NewSessionModal v-model="showNewSession" @created="onSessionCreated" />
  </div>
</template>

<style scoped>
.deck {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 380px;
  gap: 24px;
  align-items: start;
}
.deck__main,
.deck__section {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.deck__heading {
  margin: 0;
  font-size: 13px;
  font-weight: 400;
  opacity: 0.7;
}
.deck__state {
  margin: 0;
  padding: 32px 16px;
  border: 1px solid rgb(var(--v-border-color));
  text-align: center;
  opacity: 0.85;
}
.deck__error {
  margin: 0 0 12px;
  color: rgb(var(--v-theme-error));
}
.deck__btn {
  min-width: 44px;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid rgb(var(--v-border-color));
  background: transparent;
  color: inherit;
  font-family: inherit;
  cursor: pointer;
}
</style>
