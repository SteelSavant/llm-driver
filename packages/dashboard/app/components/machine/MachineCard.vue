<script setup lang="ts">
import { computed, onMounted } from 'vue';
import type { MachineRecord, SessionRecord } from '@chq/shared/browser';
import { useMachinesStore } from '../../stores/machines';
import { useSessionsStore } from '../../stores/sessions';
import { useActivityStore } from '../../stores/activity';
import { useMachineConditions } from '../../composables/useMachineConditions';
import { formatElapsed } from '../../utils/elapsed';

const props = defineProps<{ machine: MachineRecord }>();
const emit = defineEmits<{
  (e: 'select', id: string): void;
  (e: 'open-session', id: string): void;
  (e: 'replay-session', id: string): void;
}>();

const MAX_ROWS = 3;

const machines = useMachinesStore();
const sessionsStore = useSessionsStore();
const activity = useActivityStore();
const { derive, headline } = useMachineConditions();

onMounted(() => {
  if (props.machine.status === 'online') void machines.fetchLoad(props.machine.id);
  void activity.fetchLanes({ minutes: 60, machineId: props.machine.id });
});

const name = computed<string>(() => props.machine.display_name || props.machine.id);
const online = computed<boolean>(() => props.machine.status === 'online');
const slots = computed(() => machines.slotsFor(props.machine.id));
const load = computed(() => machines.load[props.machine.id]);
const lanes = computed(() => activity.lanesFor(props.machine.id));

function pctText(v: number | null | undefined): string {
  return typeof v === 'number' ? `${Math.round(v)}%` : '—';
}

const readout = computed(() => [
  { label: 'CPU', value: pctText(load.value?.cpu) },
  { label: 'Memory', value: pctText(load.value?.mem) },
]);

const headlineCondition = computed(() => {
  const h = headline(
    derive({
      lastSeen: props.machine.last_seen,
      cpuPercent: load.value?.cpu ?? undefined,
      memPercent: load.value?.mem ?? undefined,
      activeSessions: slots.value.used,
      maxSessions: props.machine.max_sessions,
    }),
  );
  return h && h.kind !== 'Ready' ? h : null;
});

const machineSessions = computed<SessionRecord[]>(() =>
  sessionsStore.sessions.filter((s) => s.machine_id === props.machine.id),
);

const shownSessions = computed<SessionRecord[]>(() => {
  const rank = (s: SessionRecord): number => (s.status === 'running' ? 0 : 1);
  return [...machineSessions.value]
    .sort((a, b) => rank(a) - rank(b) || (b.created_at ?? 0) - (a.created_at ?? 0))
    .slice(0, MAX_ROWS);
});

const now = computed<number>(() => Math.floor(Date.now() / 1000));
const offlineSince = computed<string>(() => formatElapsed(props.machine.last_seen, undefined, now.value));
const installCommand = computed<string>(
  () => `scripts/install-agent.sh --hub-url <hub-url> --machine-id ${props.machine.id}`,
);
</script>

<template>
  <article class="mc">
    <button type="button" class="mc__head" @click="emit('select', machine.id)">
      <span class="mc__name">{{ name }}</span>
      <ConsoleStatusWord :label="online ? 'Online' : 'Offline'" :tone="online ? 'accent' : 'mid'" />
    </button>

    <p v-if="headlineCondition" class="mc__cond">
      {{ headlineCondition.kind }}: {{ headlineCondition.reason }}
    </p>

    <div v-if="!online" class="mc__offline">
      <p>Offline since {{ offlineSince }} ago. Start the agent on this machine:</p>
      <code class="mc__code">{{ installCommand }}</code>
    </div>

    <ConsoleSlotSquares :used="slots.used" :total="slots.total" label="Slots" />
    <ConsoleReadout :items="readout" />

    <section class="mc__lanes" aria-label="Last 60 minutes">
      <p v-if="lanes.error" class="mc__note">Activity unavailable: {{ lanes.error }}</p>
      <p v-else-if="lanes.lanes.length === 0" class="mc__note">
        {{ lanes.loading ? 'Loading activity' : 'No activity in the last 60 minutes' }}
      </p>
      <ConsoleLanes
        v-else
        :from="lanes.from"
        :to="lanes.to"
        :lanes="lanes.lanes"
        :now="now"
        @select="(id: string) => emit('open-session', id)"
      />
    </section>

    <section v-if="shownSessions.length > 0" class="mc__sessions">
      <ConsoleSessionRow
        v-for="s in shownSessions"
        :key="s.id"
        :session="s"
        :machine-name="name"
        :now="now"
        @open="(id: string) => emit('open-session', id)"
        @replay="(id: string) => emit('replay-session', id)"
      />
      <p v-if="machineSessions.length > MAX_ROWS" class="mc__note">
        {{ machineSessions.length }} sessions on this machine
      </p>
    </section>
  </article>
</template>

<style scoped>
.mc {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  border: 1px solid rgb(var(--v-border-color));
  background: rgb(var(--v-theme-surface));
}
.mc__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mc__name {
  font-size: 18px;
  overflow-wrap: anywhere;
}
.mc__cond,
.mc__note,
.mc__offline p {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--v-theme-text-mid));
}
.mc__offline {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mc__code {
  display: block;
  padding: 8px;
  border: 1px solid rgb(var(--v-border-color));
  font-size: 12px;
  overflow-wrap: anywhere;
}
</style>
