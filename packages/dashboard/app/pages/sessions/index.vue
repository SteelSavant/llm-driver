<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { useSessionsStore } from '../../stores/sessions';
import { useMachinesStore } from '../../stores/machines';
import { useWebSocket } from '../../composables/useWebSocket';

definePageMeta({ layout: 'default' });

const router = useRouter();
const sessionsStore = useSessionsStore();
const machinesStore = useMachinesStore();
const search = ref('');
const tab = ref('all');
const machineFilter = ref<string>('');
const now = ref(Math.floor(Date.now() / 1000));
const { onMessage } = useWebSocket();
let tick: ReturnType<typeof setInterval> | null = null;
const unsubscribers: Array<() => void> = [];

onMounted(() => {
  sessionsStore.fetchSessions();
  machinesStore.fetchMachines();
  tick = setInterval(() => {
    now.value = Math.floor(Date.now() / 1000);
  }, 30_000);
  unsubscribers.push(
    onMessage('attention:upserted', () => sessionsStore.refetchSoon()),
    onMessage('attention:resolved', () => sessionsStore.refetchSoon()),
  );
});

onUnmounted(() => {
  if (tick) clearInterval(tick);
  for (const off of unsubscribers.splice(0)) off();
});

const tabItems = computed(() => [
  { key: 'all', label: 'All', count: sessionsStore.groupCounts.all },
  { key: 'waiting', label: 'Waiting', count: sessionsStore.groupCounts.waiting },
  { key: 'running', label: 'Running', count: sessionsStore.groupCounts.running },
  { key: 'finished', label: 'Finished', count: sessionsStore.groupCounts.finished },
]);

function machineName(id: string): string {
  return machinesStore.machineById.get(id)?.display_name ?? id;
}

// Background (agent-view) session dialog
const showNew = ref(false);
const newMachine = ref<string | null>(null);
const newCwd = ref('');
const newPrompt = ref('');
const starting = ref(false);
const startError = ref<string | null>(null);
const showPendingSnack = ref(false);

const cwdRule = (v: string): boolean | string =>
  v.startsWith('/') || 'Must be an absolute path (start with /)';
const canStart = computed(
  () => !!newMachine.value && newCwd.value.startsWith('/') && newPrompt.value.trim().length > 0,
);
const machineItems = computed(() =>
  machinesStore.onlineMachines.map((m) => ({ title: m.display_name ?? m.id, value: m.id })),
);

function openNew(): void {
  startError.value = null;
  showNew.value = true;
}

async function startSession(): Promise<void> {
  if (!newMachine.value || !canStart.value) return;
  starting.value = true;
  startError.value = null;
  try {
    const result = await sessionsStore.startBgSession(newMachine.value, {
      prompt: newPrompt.value.trim(),
      cwd: newCwd.value,
    });
    showNew.value = false;
    newPrompt.value = '';
    if (result.status === 201 && result.sessionId) {
      await router.push(`/sessions/${result.sessionId}`);
    } else {
      showPendingSnack.value = true;
      sessionsStore.fetchSessions();
    }
  } catch (e) {
    startError.value = e instanceof Error ? e.message : 'Failed to start session';
  } finally {
    starting.value = false;
  }
}

// CAP-010: start from the tab's group, narrow by the store's selected tags,
// then layer machine and search filters on top.
const filteredSessions = computed(() => {
  const group =
    tab.value === 'waiting'
      ? sessionsStore.waitingSessions
      : tab.value === 'running'
        ? sessionsStore.runningSessions
        : tab.value === 'finished'
          ? sessionsStore.finishedSessions
          : sessionsStore.sessions;
  const tagged = new Set(sessionsStore.filteredSessions.map((s) => s.id));
  let result = group.filter((s) => tagged.has(s.id));

  if (machineFilter.value) {
    result = result.filter((s) => s.machine_id === machineFilter.value);
  }
  if (search.value) {
    const q = search.value.toLowerCase();
    result = result.filter(
      (s) =>
        s.prompt.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.machine_id.toLowerCase().includes(q) ||
        (s.display_name ?? '').toLowerCase().includes(q),
    );
  }
  return result;
});

const uniqueMachines = computed(() => [
  ...new Set(sessionsStore.sessions.map((s) => s.machine_id)),
]);

function goToSession(id: string): void {
  void router.push(`/sessions/${id}`);
}

function goToReplay(id: string): void {
  void router.push(`/sessions/${id}/replay`);
}
</script>

<template>
  <div class="sessions">
    <header class="sessions__header">
      <h1 class="sessions__title">Sessions</h1>
      <button type="button" class="sessions__btn" @click="openNew">New session</button>
      <NuxtLink to="/sessions/grid" class="sessions__btn">Grid</NuxtLink>
    </header>

    <ConsoleUnderlineTabs v-model="tab" :items="tabItems" label="Session filter" />

    <div class="sessions__filters">
      <label class="sessions__field">
        <span>Search</span>
        <input v-model="search" type="search" placeholder="Prompts, IDs, machines" />
      </label>
      <label class="sessions__field">
        <span>Machine</span>
        <select v-model="machineFilter">
          <option value="">All machines</option>
          <option v-for="m in uniqueMachines" :key="m" :value="m">{{ machineName(m) }}</option>
        </select>
      </label>
    </div>

    <div v-if="sessionsStore.allTags.length > 0" class="sessions__tags" role="group" aria-label="Tags">
      <button
        type="button"
        class="sessions__tag"
        :aria-pressed="sessionsStore.selectedTags.length === 0"
        @click="sessionsStore.clearTagFilter()"
      >
        All tags
      </button>
      <button
        v-for="t in sessionsStore.allTags"
        :key="t"
        type="button"
        class="sessions__tag"
        :aria-pressed="sessionsStore.selectedTags.includes(t)"
        @click="sessionsStore.toggleTag(t)"
      >
        {{ t }}
      </button>
    </div>

    <ConsoleRowList
      :loading="sessionsStore.loading && sessionsStore.sessions.length === 0"
      :error="sessionsStore.error ? `Failed to load sessions: ${sessionsStore.error}` : null"
      :empty="filteredSessions.length === 0"
      empty-text="No sessions here. Start one with New session."
      @retry="sessionsStore.fetchSessions()"
    >
      <ConsoleSessionRow
        v-for="s in filteredSessions"
        :key="s.id"
        :session="s"
        :machine-name="machineName(s.machine_id)"
        :now="now"
        @open="goToSession"
        @replay="goToReplay"
      />
    </ConsoleRowList>

    <v-dialog v-model="showNew" max-width="560">
      <v-card>
        <v-card-title>New background session</v-card-title>
        <v-card-text>
          <v-alert v-if="startError" type="error" variant="tonal" class="mb-3">{{ startError }}</v-alert>
          <v-alert v-if="machineItems.length === 0" type="warning" variant="tonal" class="mb-3">
            No machines are online.
          </v-alert>
          <v-select
            v-model="newMachine"
            :items="machineItems"
            label="Machine"
            variant="outlined"
            density="compact"
          />
          <v-text-field
            v-model="newCwd"
            label="Working directory"
            placeholder="/home/user/project"
            :rules="[cwdRule]"
            variant="outlined"
            density="compact"
          />
          <v-textarea v-model="newPrompt" label="Prompt" rows="4" variant="outlined" />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="showNew = false">Cancel</v-btn>
          <v-btn color="primary" variant="flat" :loading="starting" :disabled="!canStart" @click="startSession">
            Start
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-snackbar v-model="showPendingSnack" timeout="5000">
      Started — it will appear in the list shortly
    </v-snackbar>
  </div>
</template>

<style scoped>
.sessions {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 960px;
  min-width: 0;
  margin: 0 auto;
  overflow-x: hidden;
}
.sessions__header {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sessions__title {
  flex-grow: 1;
  margin: 0;
  font-size: 24px;
  font-weight: 500;
  line-height: 1.2;
}
.sessions__btn,
.sessions__tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: none;
  cursor: pointer;
}
.sessions__tag[aria-pressed='true'] {
  border-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-primary));
}
.sessions__filters {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.sessions__field {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 13px;
}
.sessions__field input,
.sessions__field select {
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 16px;
}
.sessions__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.sessions__btn:focus-visible,
.sessions__tag:focus-visible,
.sessions__field input:focus-visible,
.sessions__field select:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}
</style>
