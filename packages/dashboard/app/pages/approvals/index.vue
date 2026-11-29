<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useApprovalsStore } from '../../stores/approvals';
import type { HistoryEntry } from '../../stores/approvals';
import ApproveWithRememberDialog from '../../components/approval/ApproveWithRememberDialog.vue';
import ApprovalDetailDrawer from '../../components/approval/ApprovalDetailDrawer.vue';
import type { ApprovalRequest } from '@chq/shared/browser';
import type { StatusTone } from '../../components/console/StatusWord.vue';

definePageMeta({ layout: 'default' });

const HISTORY_PAGE = 100;

const store = useApprovalsStore();
const actionError = ref<string | null>(null);
const tab = ref('pending');
const historyLimit = ref(HISTORY_PAGE);
const confirmLowRisk = ref(false);
const lowRiskBusy = ref(false);

const route = useRoute();
const router = useRouter();

// Deep link (?action=approve|deny&id=): confirm strip before acting.
const linkAction = ref<{ id: string; action: 'approve' | 'deny' } | null>(null);
const linkBusy = ref(false);

onMounted(async () => {
  void store.fetchRules();
  await store.fetchApprovals();
  const action = route.query.action;
  const id = route.query.id;
  if ((action === 'approve' || action === 'deny') && typeof id === 'string' && id) {
    if (store.approvals.some((a) => a.id === id && a.status === 'pending')) {
      linkAction.value = { id, action };
    } else {
      actionError.value = 'That approval is no longer pending.';
    }
    void router.replace({ path: route.path, query: {} });
  }
});

async function confirmLinkAction(): Promise<void> {
  if (!linkAction.value) return;
  linkBusy.value = true;
  try {
    actionError.value = null;
    await store.respond(linkAction.value.id, linkAction.value.action);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Failed to resolve approval';
  } finally {
    linkAction.value = null;
    linkBusy.value = false;
  }
}

const tabItems = computed(() => [
  { key: 'pending', label: 'Pending', count: store.pendingCount },
  { key: 'rules', label: 'Rules', count: store.rules.length },
  { key: 'history', label: 'History', count: store.history.length },
]);

// CAP-027: three-way decision drawer state.
const drawerOpen = ref(false);
const drawerApproval = ref<ApprovalRequest | null>(null);

function openDrawer(approval: ApprovalRequest): void {
  drawerApproval.value = approval;
  drawerOpen.value = true;
}

async function onDrawerResolve(
  id: string,
  decision: 'approve' | 'deny',
  opts: { editedInput?: string; responseText?: string },
): Promise<void> {
  try {
    actionError.value = null;
    await store.respond(id, decision, opts.responseText, false, opts.editedInput);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Failed to resolve approval';
  }
}

// CAP-028: Approve-and-Remember dialog state.
const approveDialogOpen = ref(false);
const dialogApproval = ref<ApprovalRequest | null>(null);

function openApproveDialog(approval: ApprovalRequest): void {
  dialogApproval.value = approval;
  approveDialogOpen.value = true;
}

async function onApproveConfirm(
  id: string,
  rememberAsRule: boolean,
  _ruleName: string | null,
): Promise<void> {
  try {
    actionError.value = null;
    await store.respond(id, 'approve', undefined, rememberAsRule);
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Failed to approve';
  }
}

async function handleDeny(id: string): Promise<void> {
  try {
    actionError.value = null;
    await store.respond(id, 'deny');
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Failed to deny';
  }
}

async function runApproveLowRisk(): Promise<void> {
  lowRiskBusy.value = true;
  try {
    actionError.value = null;
    await store.approveLowRisk();
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'Bulk approve failed';
  } finally {
    lowRiskBusy.value = false;
    confirmLowRisk.value = false;
  }
}

function commandOf(a: ApprovalRequest): string {
  const raw = a.tool_input ?? a.prompt_text ?? '';
  if (!raw) return a.tool_name ?? a.request_type;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const input = parsed as Record<string, unknown>;
      for (const key of ['command', 'file_path', 'path']) {
        const value = input[key];
        if (typeof value === 'string' && value) return value.slice(0, 200);
      }
    }
  } catch {
    // not JSON: use the raw string
  }
  return raw.slice(0, 200);
}

function decisionWord(status: string): string {
  return status === 'timed_out' ? 'timed out' : status;
}

function decisionTone(status: string): StatusTone {
  if (status === 'approved') return 'accent';
  if (status === 'denied') return 'fault';
  return 'mid';
}

function actorLabel(actor: string): string {
  if (actor === 'you') return 'by you';
  if (actor === 'rule') return 'by rule';
  if (actor === 'timeout') return 'timed out';
  return actor ? `by ${actor}` : '';
}

function timeLabel(entry: HistoryEntry): string {
  return new Date((entry.resolved_at ?? entry.created_at) * 1000).toLocaleString();
}

const shownHistory = computed(() => store.history.slice(0, historyLimit.value));
</script>

<template>
  <div class="approvals">
    <h1 class="approvals__title">Approvals</h1>

    <p v-if="actionError" class="approvals__error" role="alert">
      <span>{{ actionError }}</span>
      <button type="button" class="approvals__btn" @click="actionError = null">Dismiss</button>
    </p>

    <ConsoleConfirmStrip
      v-if="linkAction"
      :message="`${linkAction.action === 'approve' ? 'Approve' : 'Deny'} request ${linkAction.id.slice(0, 8)}?`"
      cancel-label="Cancel"
      :confirm-label="linkAction.action === 'approve' ? 'Approve' : 'Deny'"
      :busy="linkBusy"
      @cancel="linkAction = null"
      @confirm="confirmLinkAction"
    />

    <ConsoleUnderlineTabs v-model="tab" :items="tabItems" label="Approvals" />

    <section v-if="tab === 'pending'" aria-label="Pending approvals">
      <div v-if="store.lowRiskPending.length > 0" class="approvals__bulk">
        <ConsoleConfirmStrip
          v-if="confirmLowRisk"
          :message="`Approve ${store.lowRiskPending.length} low-risk requests?`"
          cancel-label="Cancel"
          :confirm-label="`Approve ${store.lowRiskPending.length}`"
          :busy="lowRiskBusy"
          @cancel="confirmLowRisk = false"
          @confirm="runApproveLowRisk"
        />
        <button v-else type="button" class="approvals__btn" @click="confirmLowRisk = true">
          Approve {{ store.lowRiskPending.length }} low-risk
        </button>
      </div>
      <ConsoleRowList
        :loading="store.loading"
        :error="store.error"
        :empty="store.pending.length === 0"
        empty-text="No pending approvals."
        @retry="store.fetchApprovals()"
      >
        <li v-for="a in store.pending" :key="a.id">
          <ConsoleApprovalCard
            :approval="a"
            @approve="openApproveDialog(a)"
            @deny="handleDeny(a.id)"
            @open="openDrawer(a)"
          />
        </li>
      </ConsoleRowList>
    </section>

    <section v-else-if="tab === 'rules'" aria-label="Approval rules">
      <p v-if="store.rulesError && store.rules.length > 0" class="approvals__error" role="alert">
        {{ store.rulesError }}
      </p>
      <ConsoleRowList
        :loading="store.rulesLoading && store.rules.length === 0"
        :error="store.rules.length === 0 ? store.rulesError : null"
        :empty="store.rules.length === 0"
        empty-text="No rules yet."
        @retry="store.fetchRules()"
      >
        <li v-for="r in store.rules" :key="r.id" class="approvals__rule">
          <span class="approvals__rule-text">
            <span class="approvals__pattern">{{ r.pattern }}</span>
            <span class="approvals__secondary">{{ r.name }} / {{ r.action }}</span>
          </span>
          <button
            type="button"
            role="switch"
            class="approvals__switch"
            :aria-checked="r.enabled"
            :aria-label="`Rule ${r.name}`"
            @click="store.toggleRule(r.id, !r.enabled)"
          >
            {{ r.enabled ? 'On' : 'Off' }}
          </button>
        </li>
      </ConsoleRowList>
      <NuxtLink to="/settings/approval-policies" class="approvals__link">Manage rules</NuxtLink>
    </section>

    <section v-else aria-label="Decision history">
      <ConsoleRowList
        :loading="store.loading"
        :error="store.error"
        :empty="store.history.length === 0"
        empty-text="No decisions yet."
        @retry="store.fetchApprovals()"
      >
        <li v-for="h in shownHistory" :key="h.id" class="approvals__hist">
          <span class="approvals__hist-head">
            <ConsoleStatusWord :label="decisionWord(h.status)" :tone="decisionTone(h.status)" />
            <span class="approvals__secondary">{{ actorLabel(h.actor) }}</span>
            <span class="approvals__secondary approvals__time">{{ timeLabel(h) }}</span>
          </span>
          <span class="approvals__cmd">{{ commandOf(h) }}</span>
        </li>
      </ConsoleRowList>
      <button
        v-if="store.history.length > historyLimit"
        type="button"
        class="approvals__btn approvals__more"
        @click="historyLimit += HISTORY_PAGE"
      >
        Show more
      </button>
    </section>

    <!-- CAP-028: Approve-and-Remember flow -->
    <ApproveWithRememberDialog
      v-model="approveDialogOpen"
      :approval="dialogApproval"
      @confirm="onApproveConfirm"
    />

    <!-- CAP-027: three-way decision detail drawer -->
    <ApprovalDetailDrawer
      v-model="drawerOpen"
      :approval="drawerApproval"
      @resolve="onDrawerResolve"
    />
  </div>
</template>

<style scoped>
.approvals {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.approvals__title {
  margin: 0;
  font-size: 20px;
  font-weight: 500;
}
.approvals__error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  padding: 8px 16px;
  border: 1px solid rgb(var(--v-theme-error));
  color: rgb(var(--v-theme-error));
}
.approvals__bulk {
  padding: 8px 0;
}
.approvals__btn {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  cursor: pointer;
}
.approvals__rule {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
}
.approvals__rule-text,
.approvals__hist {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.approvals__hist {
  padding: 8px 16px;
}
.approvals__hist-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
}
.approvals__pattern,
.approvals__cmd {
  overflow-wrap: anywhere;
}
.approvals__secondary {
  font-size: 14px;
  opacity: 0.7;
}
.approvals__time {
  margin-left: auto;
}
.approvals__switch {
  flex: none;
  min-width: 64px;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  cursor: pointer;
}
.approvals__switch[aria-checked='true'] {
  border-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-primary));
}
.approvals__link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 16px;
  color: rgb(var(--v-theme-primary));
}
.approvals__more {
  align-self: stretch;
}
.approvals__btn:focus-visible,
.approvals__switch:focus-visible,
.approvals__link:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}
</style>
