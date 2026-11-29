import { ref, computed } from 'vue';
import { defineStore } from 'pinia';
import type { ApprovalRequest, ApprovalStatus } from '@chq/shared/browser';

export interface PolicyRuleView {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  action: string;
  pattern: string;
}

export type ApprovalActor = 'you' | 'rule' | 'timeout' | string;

export interface HistoryEntry extends ApprovalRequest {
  actor: ApprovalActor;
}

function parseToolNames(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string');
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    return [raw];
  }
  return [raw];
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function toRuleView(row: Record<string, unknown>): PolicyRuleView {
  const tools = parseToolNames(row.match_tool_name);
  const bash = str(row.match_bash_command_pattern);
  const file = str(row.match_file_path_pattern);
  const name = String(row.name ?? '');
  let pattern = name;
  const tool = tools[0];
  if (tool) {
    if (tool === 'Bash' && bash) pattern = `Bash(${bash})`;
    else if (file) pattern = `${tool}(${file})`;
    else pattern = tools.join(', ');
  } else if (bash) {
    pattern = `Bash(${bash})`;
  }
  const description = str(row.description);
  return {
    id: String(row.id),
    name,
    ...(description !== undefined ? { description } : {}),
    enabled: row.enabled === true || row.enabled === 1,
    action: String(row.action ?? ''),
    pattern,
  };
}

function actorOf(resolvedBy: string | null | undefined): ApprovalActor {
  if (resolvedBy === 'user') return 'you';
  if (resolvedBy === 'policy') return 'rule';
  if (resolvedBy === 'timeout') return 'timeout';
  return resolvedBy ?? '';
}

export const useApprovalsStore = defineStore('approvals', () => {
  const approvals = ref<ApprovalRequest[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);

  const pending = computed(() => approvals.value.filter((a) => a.status === 'pending'));
  const pendingCount = computed(() => pending.value.length);

  const rules = ref<PolicyRuleView[]>([]);
  const rulesLoading = ref(false);
  const rulesError = ref<string | null>(null);

  const history = computed<HistoryEntry[]>(() =>
    approvals.value
      .filter((a) => a.status !== 'pending')
      .slice()
      .sort((a, b) => (b.resolved_at ?? b.created_at) - (a.resolved_at ?? a.created_at))
      .map((a) => ({ ...a, actor: actorOf(a.resolved_by) })),
  );

  const lowRiskPending = computed(() => pending.value.filter((a) => a.risk_level === 'low'));

  async function fetchRules(): Promise<void> {
    rulesLoading.value = true;
    rulesError.value = null;
    try {
      const res = await fetch('/api/approval-policies');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = (await res.json()) as Record<string, unknown>[];
      rules.value = rows.map(toRuleView);
    } catch (e) {
      rulesError.value = e instanceof Error ? e.message : 'Failed to fetch rules';
    } finally {
      rulesLoading.value = false;
    }
  }

  async function toggleRule(id: string, enabled: boolean): Promise<void> {
    const idx = rules.value.findIndex((r) => r.id === id);
    if (idx < 0) return;
    const previous = rules.value[idx]!.enabled;
    rulesError.value = null;
    rules.value[idx] = { ...rules.value[idx]!, enabled };
    try {
      const res = await fetch(`/api/approval-policies/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      const at = rules.value.findIndex((r) => r.id === id);
      if (at >= 0) rules.value[at] = { ...rules.value[at]!, enabled: previous };
      rulesError.value = e instanceof Error ? e.message : 'Failed to update rule';
    }
  }

  async function approveLowRisk(): Promise<void> {
    const ids = lowRiskPending.value.map((a) => a.id);
    if (ids.length === 0) return;
    await bulkRespond(ids, 'approve');
  }

  async function fetchList(url: string): Promise<ApprovalRequest[]> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as ApprovalRequest[];
  }

  async function fetchApprovals(status?: string): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      if (status) {
        approvals.value = await fetchList(`/api/approvals?status=${status}`);
        return;
      }
      // The unfiltered list is capped at the newest rows, so pending requests
      // can be crowded out by policy history; always load them explicitly.
      const [pendingRes, allRes] = await Promise.allSettled([
        fetchList('/api/approvals?status=pending'),
        fetchList('/api/approvals'),
      ]);
      const failed = [pendingRes, allRes].find((r) => r.status === 'rejected');
      if (failed && failed.status === 'rejected') {
        error.value = failed.reason instanceof Error ? failed.reason.message : 'Failed to fetch approvals';
      }
      if (pendingRes.status === 'rejected' && allRes.status === 'rejected') return;
      const pendingRows = pendingRes.status === 'fulfilled' ? pendingRes.value : [];
      const allRows = allRes.status === 'fulfilled' ? allRes.value : [];
      const seen = new Set(pendingRows.map((a) => a.id));
      const merged = [...pendingRows];
      const rest = allRows.filter((a) => !seen.has(a.id));
      merged.push(...rest.filter((a) => a.status === 'pending'));
      merged.push(...rest.filter((a) => a.status !== 'pending'));
      approvals.value = merged;
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to fetch approvals';
    } finally {
      loading.value = false;
    }
  }

  async function respond(
    approvalId: string,
    decision: 'approve' | 'deny',
    responseText?: string,
    rememberAsRule?: boolean,
    editedInput?: string,
  ): Promise<void> {
    const res = await fetch(`/api/approvals/${approvalId}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, responseText, rememberAsRule, editedInput }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    // Update local state
    const idx = approvals.value.findIndex((a) => a.id === approvalId);
    if (idx >= 0) {
      approvals.value[idx] = {
        ...approvals.value[idx]!,
        status: decision === 'approve' ? 'approved' : 'denied',
        resolved_by: 'user',
        resolved_at: Math.floor(Date.now() / 1000),
      };
    }
  }

  async function bulkRespond(approvalIds: string[], decision: 'approve' | 'deny'): Promise<void> {
    // ME-21: check response status so failed bulk operations are not silently
    // treated as successful.
    const res = await fetch('/api/approvals/bulk/respond', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalIds, decision }),
    });
    if (!res.ok) {
      error.value = `Bulk respond failed: HTTP ${res.status}`;
      return;
    }
    await fetchApprovals();
  }

  function handleRequested(approval: ApprovalRequest): void {
    if (approvals.value.some((a) => a.id === approval.id)) return;
    approvals.value.unshift(approval);
  }

  function handleResolved(approvalId: string, status: ApprovalStatus, resolvedBy?: string): void {
    const idx = approvals.value.findIndex((a) => a.id === approvalId);
    if (idx < 0) return;
    approvals.value[idx] = {
      ...approvals.value[idx]!,
      status,
      resolved_by: resolvedBy ?? approvals.value[idx]!.resolved_by,
      resolved_at: Math.floor(Date.now() / 1000),
    };
  }

  return {
    approvals,
    loading,
    error,
    pending,
    pendingCount,
    fetchApprovals,
    respond,
    bulkRespond,
    handleRequested,
    handleResolved,
    rules,
    rulesLoading,
    rulesError,
    history,
    lowRiskPending,
    fetchRules,
    toggleRule,
    approveLowRisk,
  };
});
