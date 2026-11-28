<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useSessionsStore } from '../../stores/sessions';
import { useMachinesStore } from '../../stores/machines';
import StatusIndicator from '../../components/StatusIndicator.vue';

definePageMeta({ layout: 'default' });

const router = useRouter();
const sessionsStore = useSessionsStore();
const machinesStore = useMachinesStore();
const search = ref('');
const statusFilter = ref<string | null>(null);
const machineFilter = ref<string | null>(null);

onMounted(() => {
  sessionsStore.fetchSessions();
  machinesStore.fetchMachines();
});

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

function shortId(id: string): string {
  return id.slice(0, 8);
}

// CAP-010: start from the store's tag-filtered list, then layer
// search/status/machine filters on top.
const filteredSessions = computed(() => {
  let result = sessionsStore.filteredSessions;

  if (statusFilter.value) {
    result = result.filter((s) => s.status === statusFilter.value);
  }
  if (machineFilter.value) {
    result = result.filter((s) => s.machine_id === machineFilter.value);
  }
  if (search.value) {
    const q = search.value.toLowerCase();
    result = result.filter(
      (s) =>
        s.prompt.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.machine_id.toLowerCase().includes(q),
    );
  }
  return result;
});

const uniqueMachines = computed(() => [
  ...new Set(sessionsStore.sessions.map((s) => s.machine_id)),
]);

const statusColor: Record<string, string> = {
  running: 'success',
  completed: 'default',
  failed: 'error',
  queued: 'info',
  blocked: 'warning',
  cancelled: 'default',
};

function goToSession(id: string): void {
  router.push(`/sessions/${id}`);
}
</script>

<template>
  <div>
    <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-4">
      <h1 class="text-h4 font-weight-bold">Sessions</h1>
      <div class="d-flex flex-wrap ga-2">
        <v-btn color="primary" prepend-icon="mdi-plus" @click="openNew">New background session</v-btn>
        <v-btn variant="tonal" prepend-icon="mdi-grid" to="/sessions/grid">
          Grid View
        </v-btn>
      </div>
    </div>

    <!-- Filters -->
    <v-row class="mb-4" dense>
      <v-col cols="12" sm="5">
        <v-text-field
          v-model="search"
          prepend-inner-icon="mdi-magnify"
          placeholder="Search prompts, IDs, machines..."
          density="compact"
          variant="outlined"
          hide-details
          clearable
        />
      </v-col>
      <v-col cols="6" sm="3">
        <v-select
          v-model="statusFilter"
          :items="[
            { title: 'All', value: null },
            { title: 'Running', value: 'running' },
            { title: 'Queued', value: 'queued' },
            { title: 'Completed', value: 'completed' },
            { title: 'Failed', value: 'failed' },
          ]"
          label="Status"
          density="compact"
          variant="outlined"
          hide-details
        />
      </v-col>
      <v-col cols="6" sm="3">
        <v-select
          v-model="machineFilter"
          :items="[{ title: 'All', value: null }, ...uniqueMachines.map(m => ({ title: m, value: m }))]"
          label="Machine"
          density="compact"
          variant="outlined"
          hide-details
        />
      </v-col>
    </v-row>

    <!-- CAP-010: tag filter pills -->
    <div v-if="sessionsStore.allTags.length > 0" class="d-flex flex-wrap ga-2 mb-4 align-center">
      <span class="text-caption text-medium-emphasis mr-2">Tags:</span>
      <v-chip
        :color="sessionsStore.selectedTags.length === 0 ? 'primary' : undefined"
        :variant="sessionsStore.selectedTags.length === 0 ? 'flat' : 'outlined'"
        size="small"
        @click="sessionsStore.clearTagFilter()"
      >
        All
      </v-chip>
      <v-chip
        v-for="tag in sessionsStore.allTags"
        :key="tag"
        :color="sessionsStore.selectedTags.includes(tag) ? 'primary' : undefined"
        :variant="sessionsStore.selectedTags.includes(tag) ? 'flat' : 'outlined'"
        size="small"
        @click="sessionsStore.toggleTag(tag)"
      >
        {{ tag }}
      </v-chip>
    </div>

    <v-skeleton-loader v-if="sessionsStore.loading" type="table" />

    <v-alert v-else-if="sessionsStore.error" type="error" variant="tonal" class="mb-4">
      {{ sessionsStore.error }}
      <template #append>
        <v-btn variant="text" @click="sessionsStore.fetchSessions()">Retry</v-btn>
      </template>
    </v-alert>

    <v-alert v-else-if="filteredSessions.length === 0" type="info" variant="tonal">
      No sessions found.
    </v-alert>

    <div v-else class="sessions-table">
    <v-data-table
      :items="filteredSessions"
      :headers="[
        { title: 'Status', key: 'status', width: '100px' },
        { title: 'Kind', key: 'kind', width: '110px' },
        { title: 'Agent status', key: 'agent_status', width: '130px' },
        { title: 'Name', key: 'display_name' },
        { title: 'Prompt', key: 'prompt' },
        { title: 'Directory', key: 'cwd' },
        { title: 'Machine', key: 'machine_id', width: '140px' },
        { title: 'Created', key: 'created_at', width: '160px' },
        { title: 'Actions', key: 'actions', width: '120px', sortable: false },
      ]"
      density="comfortable"
      hover
      items-per-page="25"
      @click:row="(_: unknown, row: { item: { id: string } }) => goToSession(row.item.id)"
    >
      <template #item.status="{ value }">
        <StatusIndicator :status="value as string" size="small" />
      </template>
      <template #item.kind="{ item }">
        <v-chip v-if="item.kind" size="small" variant="tonal">{{ item.kind }}</v-chip>
      </template>
      <template #item.agent_status="{ item }">
        <v-chip v-if="item.agent_status" size="small" variant="tonal" color="info">{{ item.agent_status }}</v-chip>
      </template>
      <template #item.display_name="{ item }">
        {{ item.display_name ?? shortId(item.id) }}
      </template>
      <template #item.cwd="{ value }">
        <span class="text-truncate d-inline-block" style="max-width: 240px">{{ value }}</span>
      </template>
      <template #item.prompt="{ value }">
        <span class="text-truncate d-inline-block" style="max-width: 400px">{{ value }}</span>
      </template>
      <template #item.created_at="{ value }">
        {{ new Date((value as number) * 1000).toLocaleString() }}
      </template>
      <template #item.actions="{ item }">
        <v-btn icon="mdi-console" size="small" variant="text"
          @click.stop="goToSession((item as { id: string }).id)" />
        <v-btn icon="mdi-replay" size="small" variant="text"
          @click.stop="router.push(`/sessions/${(item as { id: string }).id}/replay`)" />
      </template>
    </v-data-table>
    </div>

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
.sessions-table {
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
}
</style>
