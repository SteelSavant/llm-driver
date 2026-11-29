<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { StatusTone } from '../../components/console/StatusWord.vue';
import type { ReadoutItem } from '../../components/console/Readout.vue';
import { useRoute, useRouter } from 'vue-router';
import { useSessionsStore } from '../../stores/sessions';
import TerminalView from '../../components/terminal/TerminalView.vue';
import TerminalInput from '../../components/terminal/TerminalInput.vue';
import TerminalKeyBar from '../../components/terminal/TerminalKeyBar.vue';
import { stopMode } from '../../utils/stopMode';
import SessionEventsTab from '../../components/session/SessionEventsTab.vue';
import ApprovalBanner from '../../components/approval/ApprovalBanner.vue';
import { useApprovalsStore } from '../../stores/approvals';
import { formatElapsed } from '../../utils/elapsed';

definePageMeta({ layout: 'default' });

const route = useRoute();
const router = useRouter();
const sessionsStore = useSessionsStore();
const sessionId = computed(() => route.params.id as string);
const session = computed(() => sessionsStore.sessionById.get(sessionId.value));
type Panel = 'stop' | 'resume' | null;
// Only one confirm strip or panel is open at a time.
const openPanel = ref<Panel>(null);
const resumePrompt = ref('');
const resuming = ref(false);
const actionError = ref<string | null>(null);
// CAP-017: terminal / events tab selector.
const activeTab = ref<'terminal' | 'events'>('terminal');

const isCompleted = computed(
  () => session.value?.status === 'completed' || session.value?.status === 'failed',
);

const isAgentView = computed(() => session.value?.source === 'agent_view');
const viewOnly = computed(() => isAgentView.value && session.value?.attachable === false);
const stopping = ref(false);
let attached = false;
// Fitted terminal size (from TerminalView); attach waits for it so the PTY gets the real size.
const termSize = ref<{ cols: number; rows: number } | null>(null);

const terminalRef = ref<InstanceType<typeof TerminalView> | null>(null);

function onKeyBar(sequence: string): void {
  terminalRef.value?.sendInput(sequence);
}

function onTerminalFit(size: { cols: number; rows: number }): void {
  termSize.value = size;
  void maybeAttach();
}

async function maybeAttach(): Promise<void> {
  if (attached || !isAgentView.value || viewOnly.value || !termSize.value) return;
  attached = true;
  try {
    await sessionsStore.attachSession(sessionId.value, termSize.value);
  } catch (e) {
    attached = false;
    actionError.value = e instanceof Error ? e.message : 'Failed to attach';
  }
}

// Approvals: the oldest pending one for this session, live via the store's handlers.
const approvalsStore = useApprovalsStore();
const approvalBusy = ref(false);
const approvalError = ref<string | null>(null);
const pendingApproval = computed(() =>
  approvalsStore.pending
    .filter((a) => a.session_id === sessionId.value)
    .sort((a, b) => a.created_at - b.created_at)[0],
);

async function decideApproval(decision: 'approve' | 'deny', remember = false): Promise<void> {
  const approval = pendingApproval.value;
  if (!approval) return;
  approvalBusy.value = true;
  approvalError.value = null;
  try {
    await approvalsStore.respond(approval.id, decision, undefined, remember);
  } catch (e) {
    approvalError.value = e instanceof Error ? e.message : 'Failed to send decision';
  } finally {
    approvalBusy.value = false;
  }
}

// Readout: state, elapsed (ticks every 10s while running), machine.
const nowSec = ref(Date.now() / 1000);
let tick: ReturnType<typeof setInterval> | null = null;

function sentenceCase(value: string): string {
  const text = value.replace(/[_-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const readoutItems = computed<ReadoutItem[]>(() => {
  const s = session.value;
  if (!s) return [];
  const state = s.attention_state ?? s.agent_status ?? s.status;
  const tone: StatusTone | undefined =
    s.status === 'failed' ? 'fault' : s.status === 'running' ? 'accent' : undefined;
  const start = s.started_at ?? s.created_at;
  return [
    { label: 'State', value: sentenceCase(state), tone },
    { label: 'Elapsed', value: formatElapsed(start, s.ended_at, nowSec.value) },
    { label: 'Machine', value: s.machine_id },
  ];
});

onMounted(async () => {
  tick = setInterval(() => {
    if (isRunning.value) nowSec.value = Date.now() / 1000;
  }, 10_000);
  void approvalsStore.fetchApprovals('pending');
  if (!session.value) {
    await sessionsStore.fetchSessions();
  }
  await maybeAttach();
});

onBeforeUnmount(() => {
  if (tick) clearInterval(tick);
  if (attached) {
    // fire-and-forget: never block navigation
    sessionsStore.detachSession(sessionId.value).catch(() => undefined);
  }
});

function closePanel(): void {
  if (stopping.value || resuming.value) return;
  openPanel.value = null;
}

async function deleteSession(): Promise<void> {
  const res = await fetch(`/api/sessions/${sessionId.value}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Kill failed: HTTP ${res.status}`);
}

async function performStop(): Promise<void> {
  if (!session.value) return;
  stopping.value = true;
  actionError.value = null;
  try {
    if (stopMode(session.value).method === 'POST') {
      await sessionsStore.stopBgSession(sessionId.value);
    } else {
      await deleteSession();
    }
    openPanel.value = null;
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Failed to stop session';
  } finally {
    stopping.value = false;
  }
}

function requestStop(): void {
  if (!session.value) return;
  if (stopMode(session.value).confirm) {
    openPanel.value = 'stop';
  } else {
    openPanel.value = null;
    void performStop();
  }
}

const isRunning = computed(() => session.value?.status === 'running');

const statusColor: Record<string, string> = {
  running: 'success',
  completed: 'default',
  failed: 'error',
  queued: 'info',
};

async function resumeSession(): Promise<void> {
  if (!resumePrompt.value) return;
  resuming.value = true;
  actionError.value = null;
  try {
    const res = await fetch(`/api/sessions/${sessionId.value}/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: resumePrompt.value }),
    });
    if (!res.ok) throw new Error(`Resume failed: HTTP ${res.status}`);
    const data = (await res.json()) as { id: string };
    router.push(`/sessions/${data.id}`);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Failed to resume session';
  } finally {
    resuming.value = false;
    openPanel.value = null;
    resumePrompt.value = '';
  }
}
</script>

<template>
  <div>
    <div class="d-flex flex-wrap align-center ga-2 ga-sm-3 mb-4">
      <v-btn icon="mdi-arrow-left" variant="text" aria-label="Back" @click="router.back()" />
      <h1 class="text-h5 font-weight-bold">Session</h1>
      <v-chip v-if="session" :color="statusColor[session.status] ?? 'default'" size="small">
        {{ session.status }}
      </v-chip>
      <v-spacer />
      <div class="d-flex flex-wrap ga-2">
      <v-btn
        v-if="isCompleted"
        variant="tonal"
        prepend-icon="mdi-replay"
        :to="`/sessions/${sessionId}/replay`"
      >
        Replay
      </v-btn>
      <v-btn
        v-if="isCompleted"
        color="primary"
        variant="tonal"
        prepend-icon="mdi-message-reply"
        @click="openPanel = 'resume'"
      >
        Resume
      </v-btn>
      <v-btn
        v-if="!viewOnly && (isAgentView || isRunning)"
        :disabled="stopping"
        color="error"
        variant="tonal"
        prepend-icon="mdi-stop"
        @click="requestStop"
      >
        Stop
      </v-btn>
      </div>
    </div>

    <ConsoleReadout v-if="session" :items="readoutItems" class="mb-4" />

    <div class="mb-4" @keydown.esc="closePanel">
      <ConsoleConfirmStrip
        v-if="openPanel === 'stop'"
        message="Stop this session? The process is ended and cannot be resumed."
        cancel-label="Keep running"
        confirm-label="Stop session"
        :busy="stopping"
        @cancel="closePanel"
        @confirm="performStop"
      />
      <section v-else-if="openPanel === 'resume'" class="resume-panel" aria-label="Resume session">
        <p class="text-body-2 text-medium-emphasis mb-3">
          Continue this conversation with a follow-up prompt. A new session will be created linked
          to this one.
        </p>
        <v-textarea
          v-model="resumePrompt"
          label="Follow-up prompt"
          placeholder="Now add tests for the fix..."
          rows="3"
          autofocus
        />
        <div class="d-flex ga-2">
          <v-btn variant="text" :disabled="resuming" @click="closePanel">Cancel</v-btn>
          <v-btn
            color="primary"
            variant="flat"
            :loading="resuming"
            :disabled="!resumePrompt"
            @click="resumeSession"
          >
            Resume
          </v-btn>
        </div>
      </section>
    </div>

    <v-alert
      v-if="actionError"
      type="error"
      variant="tonal"
      closable
      class="mb-4"
      @click:close="actionError = null"
    >
      {{ actionError }}
    </v-alert>

    <v-alert v-if="!session && !sessionsStore.loading" type="warning" variant="tonal">
      Session not found.
    </v-alert>

    <template v-else-if="session">
      <v-alert v-if="viewOnly" type="info" variant="tonal" class="mb-4">
        Interactive sessions started outside claudeHQ are view-only; they cannot be attached.
        <div class="text-caption mt-1 text-break">
          {{ session.display_name ?? session.id }} · {{ session.kind ?? 'unknown' }} ·
          {{ session.agent_status ?? session.status }} · {{ session.machine_id }} ·
          {{ session.cwd }}
        </div>
      </v-alert>

      <!-- Metadata -->
      <v-card class="mb-4">
        <v-card-text>
          <v-row dense>
            <v-col cols="12" sm="6" class="min-w-0">
              <div class="text-caption text-medium-emphasis">Prompt</div>
              <div class="text-break">{{ session.prompt }}</div>
            </v-col>
            <v-col cols="6" sm="3" class="min-w-0">
              <div class="text-caption text-medium-emphasis">Machine</div>
              <div class="text-truncate">{{ session.machine_id }}</div>
            </v-col>
            <v-col cols="6" sm="3" class="min-w-0">
              <div class="text-caption text-medium-emphasis">Directory</div>
              <div class="text-truncate" :title="session.cwd">{{ session.cwd }}</div>
            </v-col>
          </v-row>
        </v-card-text>
      </v-card>

      <!-- Terminal / Events tabs -->
      <v-card class="mb-4">
        <v-tabs v-model="activeTab" density="compact">
          <v-tab value="terminal">
            <v-icon start>mdi-console</v-icon>
            Terminal
          </v-tab>
          <v-tab value="events">
            <v-icon start>mdi-format-list-bulleted</v-icon>
            Events
          </v-tab>
        </v-tabs>
        <v-divider />
        <v-window v-model="activeTab">
          <v-window-item value="terminal">
            <div class="terminal-wrapper" data-terminal-wrapper :data-reserve="viewOnly ? 0 : 150">
              <TerminalView
                ref="terminalRef"
                :session-id="sessionId"
                :readonly="viewOnly || !isRunning"
                @fit="onTerminalFit"
              />
            </div>
            <TerminalKeyBar v-if="!viewOnly" @key="onKeyBar" />
          </v-window-item>
          <v-window-item value="events">
            <div style="min-height: 500px; max-height: 500px; overflow-y: auto">
              <SessionEventsTab :session-id="sessionId" />
            </div>
          </v-window-item>
        </v-window>
      </v-card>

      <ApprovalBanner
        v-if="pendingApproval"
        :approval="pendingApproval"
        :busy="approvalBusy"
        :error="approvalError"
        class="mb-4"
        @approve="(remember: boolean) => decideApproval('approve', remember)"
        @deny="decideApproval('deny')"
      />

      <!-- Input -->
      <TerminalInput :session-id="sessionId" :disabled="!isRunning || viewOnly" />
    </template>
  </div>
</template>

<style scoped>
.resume-panel {
  padding: 12px 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: rgb(var(--v-theme-surface));
}
.min-w-0 {
  min-width: 0;
}
.terminal-wrapper {
  height: 500px;
  max-width: 100%;
}
.terminal-wrapper :deep(.terminal-container) {
  min-height: 0;
}
</style>
