<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useShortcuts } from '../../composables/useShortcuts';
import { useAttentionStore, type AttentionEntry } from '../../stores/attention';
import { useApprovalsStore } from '../../stores/approvals';
import InboxFocusCard from './InboxFocusCard.vue';
import ActionBar from './ActionBar.vue';
import ConfirmStrip from './ConfirmStrip.vue';
import StatusWord, { type StatusTone } from './StatusWord.vue';

const UP_NEXT_MAX = 5;

const emit = defineEmits<{
  'open-session': [sessionId: string];
  'open-inbox': [];
}>();

const store = useAttentionStore();
const approvals = useApprovalsStore();
const started = ref(false);
const busy = ref(false);
const confirmingKill = ref(false);
const drafts = ref<Record<string, string>>({});
const remember = ref<Record<string, boolean>>({});
const respondErrors = ref<Record<string, string>>({});
const now = ref(Math.floor(Date.now() / 1000));
let tick: ReturnType<typeof setInterval> | null = null;

onMounted(async () => {
  tick = setInterval(() => {
    now.value = Math.floor(Date.now() / 1000);
  }, 30_000);
  await store.fetchItems();
  started.value = true;
});

onUnmounted(() => {
  if (tick) clearInterval(tick);
});

const focused = computed<AttentionEntry | null>(() => store.focused);
const loading = computed(() => !started.value || (store.loading && store.items.length === 0));
const upNext = computed(() => store.upNext.slice(0, UP_NEXT_MAX));
const moreCount = computed(() => Math.max(0, store.upNext.length - UP_NEXT_MAX));

const focusedError = computed<string | null>(() => {
  const item = focused.value;
  return item ? (respondErrors.value[item.id] ?? store.actionErrors[item.id] ?? null) : null;
});

type BarKind = 'approval' | 'approval-missing' | 'question' | 'fault';
const barKind = computed<BarKind | null>(() => {
  const item = focused.value;
  if (!item) return null;
  if (item.state === 'awaiting_approval') return item.approval ? 'approval' : 'approval-missing';
  if (item.state === 'awaiting_reply') return 'question';
  return 'fault';
});

const bar = computed(() => {
  const item = focused.value;
  const draft = item ? (drafts.value[item.id] ?? '').trim() : '';
  switch (barKind.value) {
    case 'approval':
      return { primary: 'Approve', secondary: 'Deny', tone: 'default' as const, disabled: false };
    case 'question':
      return {
        primary: 'Send',
        secondary: 'Skip',
        tone: 'default' as const,
        disabled:
          !draft || !item?.session.isBackground || !!(item && store.pendingReplies[item.id]),
      };
    case 'fault':
      return { primary: 'Nudge', secondary: 'Kill', tone: 'fault' as const, disabled: false };
    default:
      return { primary: 'Skip', secondary: undefined, tone: 'default' as const, disabled: false };
  }
});

function titleOf(item: AttentionEntry): string {
  return item.session.name ?? item.session.prompt?.slice(0, 80) ?? item.sessionId;
}

function kindOf(item: AttentionEntry): { label: string; tone: StatusTone } {
  switch (item.state) {
    case 'awaiting_approval':
      return { label: 'Approval', tone: 'amber' };
    case 'awaiting_reply':
      return { label: 'Question', tone: 'ice' };
    case 'stalled':
      return { label: 'Stalled', tone: 'fault' };
    case 'errored':
      return { label: 'Errored', tone: 'fault' };
    default:
      return { label: 'Finished', tone: 'mid' };
  }
}

function openSession(item: AttentionEntry): void {
  emit('open-session', item.sessionId);
}

async function decide(item: AttentionEntry, decision: 'approve' | 'deny'): Promise<void> {
  if (!item.approval) return;
  busy.value = true;
  const { [item.id]: _cleared, ...rest } = respondErrors.value;
  respondErrors.value = rest;
  try {
    await approvals.respond(
      item.approval.id,
      decision,
      undefined,
      decision === 'approve' ? (remember.value[item.id] ?? false) : false,
    );
    await store.fetchItems();
  } catch (e) {
    respondErrors.value = {
      ...respondErrors.value,
      [item.id]: e instanceof Error ? e.message : 'Failed to respond',
    };
  } finally {
    busy.value = false;
  }
}

async function send(item: AttentionEntry): Promise<void> {
  const text = (drafts.value[item.id] ?? '').trim();
  if (!text) return;
  busy.value = true;
  try {
    if (await store.reply(item.id, text)) {
      const { [item.id]: _removed, ...rest } = drafts.value;
      drafts.value = rest;
    }
  } finally {
    busy.value = false;
  }
}

async function nudge(item: AttentionEntry): Promise<void> {
  busy.value = true;
  try {
    await store.nudge(item);
  } finally {
    busy.value = false;
  }
}

async function kill(item: AttentionEntry): Promise<void> {
  busy.value = true;
  try {
    await store.kill(item);
    confirmingKill.value = false;
    await store.fetchItems();
  } finally {
    busy.value = false;
  }
}

async function onPrimary(): Promise<void> {
  const item = focused.value;
  if (!item) return;
  switch (barKind.value) {
    case 'approval':
      await decide(item, 'approve');
      break;
    case 'question':
      await send(item);
      break;
    case 'fault':
      await nudge(item);
      break;
    default:
      store.skip();
  }
}

async function onSecondary(): Promise<void> {
  const item = focused.value;
  if (!item) return;
  switch (barKind.value) {
    case 'approval':
      await decide(item, 'deny');
      break;
    case 'fault':
      confirmingKill.value = true;
      break;
    default:
      store.skip();
  }
}

function pick(item: AttentionEntry): void {
  confirmingKill.value = false;
  store.bringToFront(item.id);
}

const history = ref<string[]>([]);

function approveFocused(): void {
  const item = focused.value;
  if (busy.value || !item || barKind.value !== 'approval') return;
  void decide(item, 'approve');
}

function denyFocused(): void {
  const item = focused.value;
  if (busy.value || !item || barKind.value !== 'approval') return;
  void decide(item, 'deny');
}

function nextItem(): void {
  const item = focused.value;
  const next = store.upNext[0];
  if (busy.value || !item || !next) return;
  history.value = [...history.value, item.id];
  pick(next);
}

function previousItem(): void {
  if (busy.value) return;
  while (history.value.length) {
    const id = history.value[history.value.length - 1]!;
    history.value = history.value.slice(0, -1);
    const target = store.upNext.find((i) => i.id === id);
    if (target) {
      pick(target);
      return;
    }
  }
}

const { enabled: keysEnabled } = useShortcuts({
  a: approveFocused,
  d: denyFocused,
  j: nextItem,
  k: previousItem,
});

function setDraft(item: AttentionEntry, value: string): void {
  drafts.value = { ...drafts.value, [item.id]: value };
}

function setRemember(item: AttentionEntry, value: boolean): void {
  remember.value = { ...remember.value, [item.id]: value };
}

async function retry(): Promise<void> {
  await store.fetchItems();
}
</script>

<template>
  <section class="triage" aria-label="Triage">
    <h2 class="triage__heading">Needs you</h2>

    <p v-if="loading" class="triage__state" role="status">Loading...</p>
    <div v-else-if="store.error" class="triage__state" role="alert">
      <p class="triage__error">Failed to load inbox: {{ store.error }}</p>
      <button type="button" class="triage__btn" @click="retry">Retry</button>
    </div>
    <p v-else-if="!focused" class="triage__state">Nothing needs you.</p>

    <template v-else>
      <InboxFocusCard
        :item="focused"
        :now="now"
        :remember-as-rule="remember[focused.id] ?? false"
        :draft="drafts[focused.id] ?? ''"
        :pending-reply="!!store.pendingReplies[focused.id]"
        :action-error="focusedError"
        @update:remember-as-rule="(v: boolean) => focused && setRemember(focused, v)"
        @update:draft="(v: string) => focused && setDraft(focused, v)"
        @open-session="focused && openSession(focused)"
        @resolve="focused && store.resolve(focused.id)"
      />

      <ConfirmStrip
        v-if="confirmingKill"
        :message="`Kill this session on ${focused.machineId}? It ends now and cannot be resumed.`"
        cancel-label="Cancel"
        confirm-label="Kill session"
        :busy="busy"
        @cancel="confirmingKill = false"
        @confirm="kill(focused)"
      />
      <ActionBar
        v-else-if="barKind"
        :primary-label="bar.primary"
        :secondary-label="bar.secondary"
        :secondary-tone="bar.tone"
        :primary-disabled="bar.disabled"
        :busy="busy"
        @primary="onPrimary"
        @secondary="onSecondary"
      />

      <div v-if="upNext.length" class="triage__next">
        <h3 class="triage__sub">Up next</h3>
        <ul class="triage__list" role="list">
          <li v-for="item in upNext" :key="item.id">
            <button type="button" class="triage__row" @click="pick(item)">
              <StatusWord :label="kindOf(item).label" :tone="kindOf(item).tone" />
              <span class="triage__row-title">{{ titleOf(item) }}</span>
              <span class="triage__row-sub">{{ item.machineId }}</span>
            </button>
          </li>
        </ul>
        <a v-if="moreCount" href="/inbox" class="triage__more" @click.prevent="emit('open-inbox')">
          {{ moreCount }} more in Inbox
        </a>
      </div>
      <p v-if="keysEnabled" class="triage__hint" data-test="keys-hint">
        A approve · D deny · J next · K previous
      </p>
    </template>
  </section>
</template>

<style scoped>
.triage {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.triage__heading,
.triage__sub {
  margin: 0;
  font-size: 13px;
  font-weight: 400;
  opacity: 0.7;
}
.triage__state {
  margin: 0;
  padding: 32px 16px;
  border: 1px solid rgb(var(--v-border-color));
  text-align: center;
  opacity: 0.85;
}
.triage__error {
  margin: 0 0 12px;
  color: rgb(var(--v-theme-error));
}
.triage__btn {
  min-width: 44px;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid rgb(var(--v-border-color));
  background: transparent;
  color: inherit;
  font-family: inherit;
  cursor: pointer;
}
.triage__hint {
  margin: 0;
  font-size: 12px;
  opacity: 0.7;
}
.triage__list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.triage__row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  min-height: 56px;
  padding: 8px 0;
  border: 0;
  border-bottom: 1px solid rgb(var(--v-border-color));
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.triage__row-title,
.triage__row-sub {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.triage__row-sub {
  font-size: 12px;
  opacity: 0.7;
}
.triage__more {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: inherit;
  font-size: 13px;
}
</style>
