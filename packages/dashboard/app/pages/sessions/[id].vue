<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { TranscriptMessage } from '@chq/shared/browser';
import ConsoleConversation from '../../components/console/Conversation.vue';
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
const sharedSize = ref<boolean | null>(null);
const attachMode = ref<'control' | 'readonly'>('control');
const fitting = ref(false);
const fitError = ref<string | null>(null);
// Shown on every confirmed control-mode attach: Fit takes the size from another viewer (tmux client
// or another dashboard). sharedSize === null means the attach result is not known yet.
const showFit = computed(() => sharedSize.value !== null && attachMode.value === 'control');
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
    const res = await sessionsStore.attachSession(sessionId.value, termSize.value, attachMode.value);
    sharedSize.value = res.sharedSize;
    // No size claim here: a second viewer opening the page must not take the size; only Fit claims.
  } catch (e) {
    attached = false;
    actionError.value = e instanceof Error ? e.message : 'Failed to attach';
  }
}

async function fitToScreen(): Promise<void> {
  if (fitting.value) return;
  fitting.value = true;
  fitError.value = null;
  try {
    await sessionsStore.fitSession(sessionId.value);
    sharedSize.value = false;
    terminalRef.value?.claimSize();
  } catch (e) {
    fitError.value = e instanceof Error ? e.message : 'Failed to fit the terminal';
  } finally {
    fitting.value = false;
  }
}

// Client-side only: this viewer stops sending keystrokes/resizes. The agent's shared attach
// PTY is not re-attached (attach is a no-op when already attached).
function toggleReadOnly(): void {
  attachMode.value = attachMode.value === 'readonly' ? 'control' : 'readonly';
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

// View-only sessions: read the conversation instead of mounting a terminal.
const transcript = ref<TranscriptMessage[]>([]);
const transcriptTruncated = ref(false);
const transcriptLoading = ref(false);
const transcriptError = ref<string | null>(null);
const conversationRef = ref<HTMLElement | null>(null);
const continueText = ref('');
const continuing = ref(false);
const continueError = ref<string | null>(null);
const rehostStep = ref<'idle' | 'confirm' | 'interrupt'>('idle');
const rehosting = ref(false);
const rehostError = ref<string | null>(null);
let transcriptTimer: ReturnType<typeof setInterval> | null = null;

async function loadTranscript(): Promise<void> {
  transcriptLoading.value = true;
  const el = conversationRef.value;
  const wasAtBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  try {
    const res = await sessionsStore.fetchTranscript(sessionId.value);
    transcript.value = res.messages;
    transcriptTruncated.value = res.truncated;
    transcriptError.value = null;
    if (wasAtBottom) {
      await nextTick();
      const box = conversationRef.value;
      if (box) box.scrollTop = box.scrollHeight;
    }
  } catch (e) {
    transcriptError.value = e instanceof Error ? e.message : 'Failed to load the conversation';
  } finally {
    transcriptLoading.value = false;
  }
}

function startTranscriptPolling(): void {
  if (transcriptTimer) return;
  transcriptTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && session.value && !isCompleted.value && session.value.status !== 'cancelled') {
      void loadTranscript();
    }
  }, 10_000);
}

watch(
  viewOnly,
  (v) => {
    if (v) {
      void loadTranscript();
      startTranscriptPolling();
    }
  },
  { immediate: true },
);

async function continueAsCopy(): Promise<void> {
  const text = continueText.value.trim();
  if (!text || continuing.value) return;
  continuing.value = true;
  continueError.value = null;
  try {
    const res = await sessionsStore.continueSession(sessionId.value, text);
    continueText.value = '';
    if (res.forkedSessionId) {
      await router.push(`/sessions/${res.forkedSessionId}`);
    } else {
      await Promise.all([sessionsStore.fetchSessions(), loadTranscript()]);
    }
  } catch (e) {
    continueError.value = e instanceof Error ? e.message : 'Failed to continue the session';
  } finally {
    continuing.value = false;
  }
}

async function performRehost(interrupt: boolean): Promise<void> {
  if (rehosting.value) return;
  rehosting.value = true;
  rehostError.value = null;
  try {
    const res = await sessionsStore.rehostSession(sessionId.value, interrupt ? { interrupt: true } : undefined);
    if (res.kind === 'working') {
      rehostStep.value = 'interrupt';
      return;
    }
    rehostStep.value = 'idle';
    await sessionsStore.fetchSessions();
  } catch (e) {
    rehostStep.value = 'idle';
    rehostError.value = e instanceof Error ? e.message : 'Failed to restart the session';
  } finally {
    rehosting.value = false;
  }
}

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
  if (transcriptTimer) clearInterval(transcriptTimer);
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
      <p v-if="viewOnly" class="view-notice">
        This session is running in a terminal on {{ session.machine_id }}. You can read it here. To
        control it from claudeHQ, type /bg in that terminal, or continue it below as a background
        copy.
      </p>
      <div v-if="viewOnly" class="mb-4 rehost-block">
        <ConsoleConfirmStrip
          v-if="rehostStep === 'confirm'"
          message="Restart this session in claudeHQ? The conversation is kept. A running tool call and background shells are not."
          cancel-label="Cancel"
          confirm-label="Restart in claudeHQ"
          :busy="rehosting"
          @cancel="rehostStep = 'idle'"
          @confirm="performRehost(false)"
        />
        <ConsoleConfirmStrip
          v-else-if="rehostStep === 'interrupt'"
          message="This session is working. Restarting interrupts the running turn."
          cancel-label="Cancel"
          confirm-label="Interrupt the running turn"
          :busy="rehosting"
          @cancel="rehostStep = 'idle'"
          @confirm="performRehost(true)"
        />
        <v-btn v-else :disabled="rehosting" @click="rehostStep = 'confirm'">
          {{ rehosting ? 'Restarting…' : 'Restart in claudeHQ' }}
        </v-btn>
        <p v-if="rehosting" class="view-notice" role="status">Restarting…</p>
        <p v-if="rehostError" class="continue-form__error" role="alert">{{ rehostError }}</p>
      </div>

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

      <section v-if="viewOnly" class="mb-4 conversation-panel" aria-label="Conversation">
        <div class="conversation-panel__head">
          <h2 class="conversation-panel__title">Conversation</h2>
          <button
            type="button"
            class="conversation-panel__btn"
            :disabled="transcriptLoading"
            @click="loadTranscript"
          >
            Refresh
          </button>
        </div>
        <div ref="conversationRef" class="conversation-panel__scroll">
          <ConsoleConversation
            :messages="transcript"
            :loading="transcriptLoading"
            :error="transcriptError"
            :truncated="transcriptTruncated"
            @retry="loadTranscript"
          />
        </div>
        <form class="continue-form" @submit.prevent="continueAsCopy">
          <label class="continue-form__label" for="continue-text">Continue as a background copy</label>
          <textarea
            id="continue-text"
            v-model="continueText"
            class="continue-form__input"
            rows="2"
          />
          <p v-if="continueError" class="continue-form__error" role="alert">{{ continueError }}</p>
          <button
            type="submit"
            class="continue-form__submit"
            :disabled="!continueText.trim() || continuing"
          >
            Send and continue
          </button>
          <p class="continue-form__hint">
            The terminal session is not changed. The copy continues from the same conversation in
            the same directory.
          </p>
        </form>
      </section>

      <!-- Terminal / Events tabs -->
      <v-card v-if="!viewOnly" class="mb-4">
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
                :readonly="viewOnly || !isRunning || attachMode === 'readonly'"
                @fit="onTerminalFit"
              />
            </div>
            <div v-if="isAgentView" class="attach-bar">
              <button
                type="button"
                class="attach-bar__btn"
                :aria-pressed="attachMode === 'readonly'"
                                @click="toggleReadOnly"
              >
                Read only: {{ attachMode === 'readonly' ? 'on' : 'off' }}
              </button>
              <button
                v-if="showFit"
                type="button"
                class="attach-bar__btn"
                :disabled="fitting"
                @click="fitToScreen"
              >
                {{ fitting ? 'Fitting…' : 'Fit to this screen' }}
              </button>
              <p v-if="fitError" class="continue-form__error" role="alert">{{ fitError }}</p>
            </div>
            <TerminalKeyBar v-if="!viewOnly && attachMode !== 'readonly'" @key="onKeyBar" />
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
      <TerminalInput v-if="!viewOnly" :session-id="sessionId" :disabled="!isRunning" />
    </template>
  </div>
</template>

<style scoped>
.view-notice {
  margin: 0 0 16px;
  font-size: 13px;
  color: rgb(var(--v-theme-text-mid));
  overflow-wrap: anywhere;
}
.conversation-panel {
  min-width: 0;
  padding: 12px 16px;
  border: 1px solid rgb(var(--v-border-color));
  background: rgb(var(--v-theme-surface));
}
.conversation-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.conversation-panel__title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
}
.conversation-panel__btn,
.continue-form__submit {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid rgb(var(--v-border-color));
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 14px;
  cursor: pointer;
}
.conversation-panel__btn:disabled,
.continue-form__submit:disabled {
  opacity: 0.5;
  cursor: default;
}
.conversation-panel__scroll {
  max-height: 60vh;
  margin: 12px 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.continue-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid rgb(var(--v-border-color));
}
.continue-form__label {
  font-size: 14px;
}
.continue-form__input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid rgb(var(--v-border-color));
  background: rgb(var(--v-theme-background));
  color: inherit;
  font-family: inherit;
  font-size: 16px;
  resize: vertical;
}
.continue-form__submit {
  align-self: flex-start;
  border-color: rgb(var(--v-theme-primary));
  background: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary));
}
.continue-form__error {
  margin: 0;
  color: rgb(var(--v-theme-error));
  overflow-wrap: anywhere;
}
.continue-form__hint {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--v-theme-text-mid));
}
.attach-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
}
.attach-bar__btn {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid rgb(var(--v-border-color));
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 16px;
  cursor: pointer;
}
.attach-bar__btn[aria-pressed='true'] {
  border-color: rgb(var(--v-theme-primary));
}
.attach-bar__btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.resume-panel {
  padding: 12px 16px;
  border: 1px solid rgb(var(--v-border-color));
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
