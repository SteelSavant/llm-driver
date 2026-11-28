<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useAttentionStore, type AttentionEntry } from '../../stores/attention';

definePageMeta({ layout: 'default' });

type TabKey = 'reply' | 'approvals' | 'errors' | 'done';

const store = useAttentionStore();
const tab = ref<TabKey>('reply');
const started = ref(false);
const drafts = ref<Record<string, string>>({});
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

const tabItems = computed<AttentionEntry[]>(() => {
  switch (tab.value) {
    case 'reply':
      return store.needsReply;
    case 'approvals':
      return store.approvals;
    case 'errors':
      return store.problems;
    default:
      return store.done;
  }
});

const emptyText: Record<TabKey, string> = {
  reply: 'Nothing is waiting for your reply.',
  approvals: 'No pending approvals.',
  errors: 'No errored or stalled sessions.',
  done: 'No finished sessions to review.',
};

function age(createdAt: number): string {
  const s = Math.max(0, now.value - createdAt);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function title(item: AttentionEntry): string {
  return item.session.name ?? item.session.prompt?.slice(0, 80) ?? item.sessionId;
}

async function send(item: AttentionEntry): Promise<void> {
  const text = (drafts.value[item.id] ?? '').trim();
  if (!text) return;
  if (await store.reply(item.id, text)) {
    const { [item.id]: _removed, ...rest } = drafts.value;
    drafts.value = rest;
  }
}

async function retry(): Promise<void> {
  await store.fetchItems();
}
</script>

<template>
  <div>
    <h1 class="text-h5 mb-3">Inbox</h1>

    <v-tabs v-model="tab" grow show-arrows class="mb-3">
      <v-tab value="reply">
        Needs reply
        <v-badge
          v-if="store.needsReply.length"
          inline
          color="error"
          :content="store.needsReply.length"
        />
      </v-tab>
      <v-tab value="approvals">
        Approvals
        <v-badge
          v-if="store.approvals.length"
          inline
          color="warning"
          :content="store.approvals.length"
        />
      </v-tab>
      <v-tab value="errors">
        Errors/Stalled
        <v-badge
          v-if="store.problems.length"
          inline
          color="error"
          :content="store.problems.length"
        />
      </v-tab>
      <v-tab value="done">
        Done
        <v-badge v-if="store.done.length" inline color="info" :content="store.done.length" />
      </v-tab>
    </v-tabs>

    <v-skeleton-loader
      v-if="!started || (store.loading && store.items.length === 0)"
      type="card, card"
    />

    <v-alert v-else-if="store.error" type="error" variant="tonal">
      Failed to load inbox: {{ store.error }}
      <template #append>
        <v-btn variant="outlined" min-height="44" @click="retry">Retry</v-btn>
      </template>
    </v-alert>

    <template v-else>
      <v-btn
        v-if="tab === 'approvals'"
        to="/approvals"
        color="primary"
        block
        min-height="44"
        class="mb-3"
        prepend-icon="mdi-shield-check"
      >
        Open approvals page
      </v-btn>

      <v-alert v-if="tabItems.length === 0" type="info" variant="tonal">
        {{ emptyText[tab] }}
      </v-alert>

      <div class="d-flex flex-column ga-3">
        <v-card v-for="item in tabItems" :key="item.id" variant="outlined">
          <v-card-title class="text-wrap text-body-1 font-weight-bold">
            {{ title(item) }}
          </v-card-title>
          <v-card-subtitle class="text-wrap">
            {{ item.machineId }} &middot; {{ item.session.cwd ?? 'unknown cwd' }} &middot;
            {{ age(item.createdAt) }}
          </v-card-subtitle>

          <v-card-text>
            <p class="text-body-1 mb-2">{{ item.summary }}</p>
            <div
              v-if="item.lastAssistantMessage"
              class="text-body-2 pa-2 rounded bg-surface-variant message"
            >
              {{ item.lastAssistantMessage }}
            </div>

            <v-alert v-if="item.error" type="error" variant="tonal" density="compact" class="mt-3">
              {{ item.error }}
            </v-alert>
            <v-alert
              v-if="store.actionErrors[item.id]"
              type="error"
              variant="tonal"
              density="compact"
              class="mt-3"
            >
              {{ store.actionErrors[item.id] }}
            </v-alert>

            <template v-if="item.state === 'awaiting_reply'">
              <v-alert
                v-if="store.pendingReplies[item.id]"
                type="info"
                variant="tonal"
                density="compact"
                class="mt-3"
                icon="mdi-progress-clock"
              >
                Reply sent, waiting for the agent to confirm...
              </v-alert>
              <div v-else-if="item.session.isBackground" class="mt-3">
                <v-textarea
                  v-model="drafts[item.id]"
                  label="Reply"
                  rows="2"
                  auto-grow
                  hide-details
                  variant="outlined"
                />
                <v-btn
                  color="primary"
                  block
                  min-height="44"
                  class="mt-2"
                  prepend-icon="mdi-send"
                  :disabled="!(drafts[item.id] ?? '').trim()"
                  @click="send(item)"
                >
                  Send
                </v-btn>
              </div>
              <v-alert v-else type="info" variant="tonal" density="compact" class="mt-3">
                Started in a terminal: reply there.
              </v-alert>
            </template>
          </v-card-text>

          <v-card-actions class="flex-column ga-2 px-4 pb-4 align-stretch">
            <v-btn
              :to="`/sessions/${item.sessionId}`"
              variant="tonal"
              block
              min-height="44"
              prepend-icon="mdi-console"
              class="ml-0"
            >
              Open session
            </v-btn>
            <v-btn
              variant="text"
              block
              min-height="44"
              prepend-icon="mdi-check"
              class="ml-0"
              @click="store.resolve(item.id)"
            >
              Resolve
            </v-btn>
          </v-card-actions>
        </v-card>
      </div>
    </template>
  </div>
</template>

<style scoped>
.message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 14rem;
  overflow-y: auto;
}
</style>
