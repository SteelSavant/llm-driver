<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import {
  useAttentionStore,
  type AttentionEntry,
  type AttentionFilter,
} from '../../stores/attention';
import { useApprovalsStore } from '../../stores/approvals';

definePageMeta({ layout: 'default' });

const store = useAttentionStore();
const approvals = useApprovalsStore();
const started = ref(false);
const busy = ref(false);
const confirmingKillId = ref<string | null>(null);
const drafts = ref<Record<string, string>>({});
const remember = ref<Record<string, boolean>>({});
const respondErrors = ref<Record<string, string>>({});
const now = ref(Math.floor(Date.now() / 1000));
let tick: ReturnType<typeof setInterval> | null = null;

// Live updates (attention:upserted / attention:resolved) are wired in the default layout.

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

const filterTabs = computed(() => [
  { key: 'all', label: 'All', count: store.counts.all },
  { key: 'questions', label: 'Questions', count: store.counts.questions },
  { key: 'approvals', label: 'Approvals', count: store.counts.approvals },
  { key: 'faults', label: 'Faults', count: store.counts.faults },
]);

const showState = computed(
  () => !started.value || (store.loading && store.items.length === 0) || !!store.error,
);
const loadingState = computed(() => !started.value || (store.loading && store.items.length === 0));

const focused = computed<AttentionEntry | null>(() => store.focused);
const confirming = computed(() => !!focused.value && confirmingKillId.value === focused.value.id);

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

const bar = computed<{
  primary: string;
  secondary?: string;
  tone: 'default' | 'fault';
  disabled: boolean;
}>(() => {
  const item = focused.value;
  const draft = item ? (drafts.value[item.id] ?? '').trim() : '';
  switch (barKind.value) {
    case 'approval':
      return { primary: 'Approve', secondary: 'Deny', tone: 'default', disabled: false };
    case 'question':
      return {
        primary: 'Send',
        secondary: 'Skip',
        tone: 'default',
        disabled:
          !draft || !item?.session.isBackground || !!(item && store.pendingReplies[item.id]),
      };
    case 'fault':
      return { primary: 'Nudge', secondary: 'Kill', tone: 'fault', disabled: false };
    default:
      return { primary: 'Skip', tone: 'default', disabled: false };
  }
});

function titleOf(item: AttentionEntry): string {
  return item.session.name ?? item.session.prompt?.slice(0, 80) ?? item.sessionId;
}

function kindLabel(item: AttentionEntry): string {
  switch (item.state) {
    case 'awaiting_approval':
      return 'Approval';
    case 'awaiting_reply':
      return 'Question';
    case 'stalled':
      return 'Stalled';
    case 'errored':
      return 'Errored';
    default:
      return 'Finished';
  }
}

function tone(item: AttentionEntry): 'amber' | 'ice' | 'fault' | 'mid' {
  switch (item.state) {
    case 'awaiting_approval':
      return 'amber';
    case 'awaiting_reply':
      return 'ice';
    case 'stalled':
    case 'errored':
      return 'fault';
    default:
      return 'mid';
  }
}

function openSession(item: AttentionEntry): void {
  void navigateTo(`/sessions/${item.sessionId}`);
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
    confirmingKillId.value = null;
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
      confirmingKillId.value = item.id;
      break;
    default:
      store.skip();
  }
}

function setFilter(key: string): void {
  confirmingKillId.value = null;
  store.filter = key as AttentionFilter;
}

function setDraft(item: AttentionEntry, value: string): void {
  drafts.value = { ...drafts.value, [item.id]: value };
}

function setRemember(item: AttentionEntry, value: boolean): void {
  remember.value = { ...remember.value, [item.id]: value };
}

function pick(item: AttentionEntry): void {
  confirmingKillId.value = null;
  store.bringToFront(item.id);
}

async function retry(): Promise<void> {
  await store.fetchItems();
}
</script>

<template>
  <div class="inbox">
    <header class="inbox__header">
      <h1 class="inbox__title">Inbox</h1>
      <span class="inbox__total">{{ store.counts.all }} waiting on you</span>
    </header>

    <ConsoleUnderlineTabs
      :model-value="store.filter"
      :items="filterTabs"
      label="Inbox filter"
      @update:model-value="setFilter"
    />

    <ConsoleRowList
      v-if="showState"
      :loading="loadingState"
      :error="store.error ? `Failed to load inbox: ${store.error}` : null"
      @retry="retry"
    />

    <template v-else>
      <ConsoleInboxFocusCard
        v-if="focused"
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
      <p v-else class="inbox__empty">Queue clear. Nothing is waiting on you.</p>

      <section v-if="store.upNext.length" class="inbox__section">
        <h2 class="inbox__heading">Up next</h2>
        <ul class="inbox__list" role="list">
          <li v-for="item in store.upNext" :key="item.id">
            <button type="button" class="inbox__row" @click="pick(item)">
              <ConsoleStatusWord :label="kindLabel(item)" :tone="tone(item)" />
              <span class="inbox__row-title">{{ titleOf(item) }}</span>
              <span class="inbox__row-sub">{{ item.machineId }}</span>
            </button>
          </li>
        </ul>
      </section>

      <section v-if="store.done.length" class="inbox__section">
        <h2 class="inbox__heading">Finished</h2>
        <ul class="inbox__list" role="list">
          <li v-for="item in store.done" :key="item.id" class="inbox__done">
            <div class="inbox__done-text">
              <a :href="`/sessions/${item.sessionId}`" @click.prevent="openSession(item)">
                {{ titleOf(item) }}
              </a>
              <span class="inbox__row-sub">{{ item.machineId }} / {{ item.summary }}</span>
              <span v-if="store.actionErrors[item.id]" class="inbox__error" role="alert">
                {{ store.actionErrors[item.id] }}
              </span>
            </div>
            <button type="button" class="inbox__dismiss" @click="store.resolve(item.id)">
              Dismiss
            </button>
          </li>
        </ul>
      </section>

      <div v-if="focused && barKind" class="inbox__bar">
        <ConsoleConfirmStrip
          v-if="confirming"
          :message="`Kill this session on ${focused.machineId}? It ends now and cannot be resumed.`"
          cancel-label="Cancel"
          confirm-label="Kill session"
          :busy="busy"
          @cancel="confirmingKillId = null"
          @confirm="kill(focused)"
        />
        <ConsoleActionBar
          v-else
          :primary-label="bar.primary"
          :secondary-label="bar.secondary"
          :secondary-tone="bar.tone"
          :primary-disabled="bar.disabled"
          :busy="busy"
          @primary="onPrimary"
          @secondary="onSecondary"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.inbox {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  max-width: 720px;
  min-width: 0;
  margin: 0 auto;
  overflow-x: hidden;
}
.inbox__header {
  display: flex;
  align-items: baseline;
  gap: 12px;
}
.inbox__title {
  flex-grow: 1;
  margin: 0;
  font-size: 24px;
  font-weight: 500;
  line-height: 1.2;
}
.inbox__total {
  font-size: 13px;
  opacity: 0.7;
}
.inbox__empty {
  margin: 0;
  padding: 40px 16px;
  border: 1px solid var(--v-border-color, currentColor);
  text-align: center;
  opacity: 0.8;
}
.inbox__section {
  display: flex;
  flex-direction: column;
}
.inbox__heading {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 400;
  opacity: 0.7;
}
.inbox__list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.inbox__row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  min-height: 60px;
  padding: 10px 0;
  border: 0;
  border-bottom: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.inbox__row-title {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inbox__row-sub {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  opacity: 0.7;
}
.inbox__done {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  padding: 10px 0;
  border-bottom: 1px solid var(--v-border-color, currentColor);
}
.inbox__done-text {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.inbox__done-text a {
  color: inherit;
  overflow-wrap: anywhere;
}
.inbox__error {
  color: rgb(var(--v-theme-error));
  font-size: 13px;
}
.inbox__dismiss {
  flex: none;
  min-width: 44px;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: inherit;
  font-family: inherit;
  cursor: pointer;
}
.inbox__bar {
  position: sticky;
  bottom: calc(56px + env(safe-area-inset-bottom));
  z-index: 1;
}
@media (min-width: 960px) {
  .inbox__bar {
    bottom: 0;
  }
}
</style>
