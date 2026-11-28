import type {
  AttentionItem,
  AttentionReason,
  AttentionResolution,
  AttentionResolvedMessage,
  AttentionState,
  AttentionUpsertedMessage,
} from '@chq/shared';
import { basename } from 'node:path';
import type { DAL } from '../dal.js';
import type { NotificationEvent } from '../notifications.js';
import type { AttentionStore } from './store.js';

/** A hook-derived event fed to the attention state machine. */
export type AttentionEvent =
  | { kind: 'stop'; lastAssistantMessage?: string }
  | { kind: 'notification'; notificationType: string; message?: string }
  | { kind: 'pre_tool' }
  | { kind: 'post_tool' }
  | { kind: 'user_prompt' }
  | { kind: 'stop_failure'; error: string; lastAssistantMessage?: string }
  | { kind: 'session_end' }
  /** Agent-view snapshot overlay: Claude's own `state` / `waitingFor` strings. */
  | { kind: 'agent_view'; state?: string; waitingFor?: string | null }
  /** Sweeper verdict: no activity for too long, or the machine went offline. */
  | { kind: 'stalled'; cause: 'inactive' | 'machine_offline' };

/** The item an event wants open for its session, if any. */
export interface AttentionItemSpec {
  reason: AttentionReason;
  summary: string;
  lastAssistantMessage?: string;
  notificationType?: string;
  error?: string;
  waitingFor?: string;
}

/** Pure result of a transition; `apply()` turns it into store writes. */
export interface AttentionTransition {
  /** New session attention state; null leaves it unchanged. */
  state: AttentionState | null;
  /** Item to upsert, if the event opens one. */
  item: AttentionItemSpec | null;
  /** Resolution for the session's open items (see `resolveReasons`); null resolves nothing. */
  resolution: AttentionResolution | null;
  /** Restrict `resolution` to items whose reason is in this list; undefined = all open items. */
  resolveReasons?: readonly AttentionReason[];
  /** Reasons to keep open even when `resolveReasons` is undefined. */
  keepReasons?: readonly AttentionReason[];
  /** True when the underlying session should be marked completed. */
  completeSession: boolean;
}

export type AttentionMessage = AttentionUpsertedMessage | AttentionResolvedMessage;

/** Emitted once when an item is newly created (not on repeat upserts). */
export interface AttentionNotifyEvent {
  item: AttentionItem;
}

export interface AttentionEngineDeps {
  store: AttentionStore;
  dal: Pick<DAL, 'getSession' | 'updateSessionStatus'>;
  /** Sends `attention:upserted` / `attention:resolved` to dashboards. */
  broadcast: (msg: AttentionMessage) => void;
  /** Optional hook for notifications; defaults to a no-op. */
  notify?: (event: AttentionNotifyEvent) => void;
}

export interface AttentionApplyInput {
  sessionId: string;
  event: AttentionEvent;
  /** Epoch seconds; defaults to now. */
  now?: number;
}

export interface AttentionApplyResult {
  transition: AttentionTransition;
  upserted: AttentionItem | null;
  created: boolean;
  resolved: AttentionItem[];
}

export interface AttentionEngine {
  apply(input: AttentionApplyInput): AttentionApplyResult;
  /** Manually resolve one open item and broadcast `attention:resolved`; undefined if missing or already resolved. */
  resolve(id: string, resolution: AttentionResolution, now?: number): AttentionItem | undefined;
}

const AGENT_VIEW_WAIT_REASONS: readonly AttentionReason[] = [
  'waiting_for',
  'agent_needs_input',
  'permission_prompt',
  'stall',
];
/** Reasons that mean "Claude is waiting for a reply"; hook and agent-view reports of one wait share one item. */
const REPLY_REASONS: readonly AttentionReason[] = [
  'stop_question',
  'idle_prompt',
  'waiting_for',
  'agent_needs_input',
];
/** Reasons that only restate a finished turn when a `stop_done` item is already open. */
const ABSORBED_BY_STOP_DONE: readonly AttentionReason[] = ['agent_needs_input', 'idle_prompt'];
const SUMMARY_MAX = 300;
const MESSAGE_MAX = 8000;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** True when the message's final sentence is a question (ignores trailing quotes, brackets, markdown). */
export function endsWithQuestion(message: string | undefined): boolean {
  if (!message) return false;
  return /\?[\s"'`)\]}*_>.]*$/.test(message.trimEnd());
}

function summarize(message: string | undefined, fallback: string, fromEnd: boolean): string {
  const paragraphs = (message ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return fallback;
  const para = fromEnd ? paragraphs[paragraphs.length - 1]! : paragraphs[0]!;
  return truncate(para.replace(/\s+/g, ' '), SUMMARY_MAX);
}

/**
 * Pure state-machine transition for one hook event.
 * @param event - the hook event
 * @returns the state to set, the item to open, and which open items to resolve
 */
export function nextAttentionState(event: AttentionEvent): AttentionTransition {
  switch (event.kind) {
    case 'stop': {
      const message = event.lastAssistantMessage;
      const lastAssistantMessage = message ? truncate(message, MESSAGE_MAX) : undefined;
      if (endsWithQuestion(message)) {
        return {
          state: 'awaiting_reply',
          item: {
            reason: 'stop_question',
            summary: summarize(message, 'Claude asked a question', true),
            lastAssistantMessage,
          },
          resolution: 'superseded',
          resolveReasons: ['stop_done', 'permission_prompt'],
          completeSession: false,
        };
      }
      return {
        state: 'idle_done',
        item: {
          reason: 'stop_done',
          summary: summarize(message, 'Claude finished', false),
          lastAssistantMessage,
        },
        resolution: 'superseded',
        resolveReasons: ['stop_question', 'permission_prompt'],
        completeSession: false,
      };
    }
    case 'notification':
      if (event.notificationType === 'idle_prompt') {
        return {
          state: 'awaiting_reply',
          item: {
            reason: 'idle_prompt',
            summary: summarize(event.message, 'Claude is waiting for input', false),
            notificationType: event.notificationType,
          },
          resolution: null,
          completeSession: false,
        };
      }
      if (event.notificationType === 'permission_prompt') {
        return {
          state: 'awaiting_approval',
          item: {
            reason: 'permission_prompt',
            summary: summarize(event.message, 'Claude needs permission', false),
            notificationType: event.notificationType,
          },
          resolution: null,
          completeSession: false,
        };
      }
      return { state: null, item: null, resolution: null, completeSession: false };
    case 'pre_tool':
      // A permission prompt arrives after PreToolUse, so a pending approval survives it.
      return {
        state: 'working',
        item: null,
        resolution: 'superseded',
        keepReasons: ['permission_prompt'],
        completeSession: false,
      };
    case 'post_tool':
      return { state: 'working', item: null, resolution: 'superseded', completeSession: false };
    case 'user_prompt':
      return { state: 'working', item: null, resolution: 'user_typed', completeSession: false };
    case 'stop_failure':
      return {
        state: 'errored',
        item: {
          reason: 'stop_failure',
          summary: truncate(`Stopped on error: ${event.error}`, SUMMARY_MAX),
          lastAssistantMessage: event.lastAssistantMessage
            ? truncate(event.lastAssistantMessage, MESSAGE_MAX)
            : undefined,
          error: truncate(event.error, SUMMARY_MAX),
        },
        resolution: null,
        completeSession: false,
      };
    case 'session_end':
      return { state: 'ended', item: null, resolution: 'ended', completeSession: true };
    case 'agent_view': {
      const waitingFor = event.waitingFor?.trim();
      if (waitingFor) {
        const approval = /approv|permission/i.test(waitingFor);
        return {
          // Approval waits share the hook reason so both sources upsert the same open item.
          state: approval ? 'awaiting_approval' : 'awaiting_reply',
          item: {
            reason: approval ? 'permission_prompt' : 'waiting_for',
            summary: truncate(`Waiting for: ${waitingFor}`, SUMMARY_MAX),
            waitingFor: truncate(waitingFor, SUMMARY_MAX),
          },
          resolution: null,
          completeSession: false,
        };
      }
      if (event.state === 'blocked') {
        return {
          state: 'awaiting_reply',
          item: { reason: 'agent_needs_input', summary: 'Agent is blocked and needs input' },
          resolution: null,
          completeSession: false,
        };
      }
      return {
        state: event.state === 'working' ? 'working' : null,
        item: null,
        resolution: 'superseded',
        resolveReasons: AGENT_VIEW_WAIT_REASONS,
        completeSession: false,
      };
    }
    case 'stalled':
      return {
        state: 'stalled',
        item: {
          reason: 'stall',
          summary:
            event.cause === 'machine_offline'
              ? 'Machine went offline while the session was working'
              : 'No activity for a while; the session may be stuck',
        },
        resolution: null,
        completeSession: false,
      };
  }
}

/**
 * Create the engine that applies hook events to the attention store.
 * Callers: hook routes now; agent-view sync, stall sweeper, REST resolve/reply later.
 */
export function createAttentionEngine(deps: AttentionEngineDeps): AttentionEngine {
  const { store, dal, broadcast } = deps;
  const notify = deps.notify ?? ((): void => {});

  return {
    resolve(id: string, resolution: AttentionResolution, now?: number): AttentionItem | undefined {
      const r = store.resolve(id, resolution, now);
      if (r) broadcast({ type: 'attention:resolved', id: r.id, resolution: r.resolution });
      return r;
    },
    apply({ sessionId, event, now }: AttentionApplyInput): AttentionApplyResult {
      const transition = nextAttentionState(event);
      const at = now ?? Math.floor(Date.now() / 1000);
      const session = dal.getSession(sessionId);
      const resolved: AttentionItem[] = [];

      // A stall verdict must not look like fresh activity.
      if (event.kind !== 'stalled') store.touchSessionActivity(sessionId, at);

      if (transition.resolution) {
        const { resolution, resolveReasons, keepReasons } = transition;
        for (const open of store.listOpenBySession(sessionId)) {
          if (resolveReasons && !resolveReasons.includes(open.reason)) continue;
          if (keepReasons?.includes(open.reason)) continue;
          const r = store.resolve(open.id, resolution, at);
          if (r) resolved.push(r);
        }
      }

      let upserted: AttentionItem | null = null;
      let created = false;
      // A finished turn (stop_done) is not a question: the follow-up "blocked"/idle report of the same wait is absorbed.
      const absorbed =
        transition.item !== null &&
        ABSORBED_BY_STOP_DONE.includes(transition.item.reason) &&
        store.listOpenBySession(sessionId).some((o) => o.reason === 'stop_done');
      if (transition.item && session && !absorbed) {
        let spec = transition.item;
        // One wait, one item: fold a reply-type report into an already-open item of the same group.
        const twin = REPLY_REASONS.includes(spec.reason)
          ? store
              .listOpenBySession(sessionId)
              .find((o) => o.reason !== spec.reason && REPLY_REASONS.includes(o.reason))
          : undefined;
        if (twin) {
          spec = {
            reason: twin.reason,
            summary: event.kind === 'agent_view' ? twin.summary : spec.summary,
            lastAssistantMessage: spec.lastAssistantMessage ?? twin.lastAssistantMessage,
            notificationType: spec.notificationType ?? twin.notificationType,
            error: spec.error ?? twin.error,
            waitingFor: spec.waitingFor ?? twin.waitingFor ?? undefined,
          };
        }
        const result = store.upsert({
          sessionId,
          machineId: session.machine_id,
          state: transition.state ?? 'working',
          now: at,
          ...spec,
        });
        upserted = result.item;
        created = result.created;
      }

      if (transition.state && !absorbed) store.setSessionAttentionState(sessionId, transition.state);
      if (transition.completeSession) dal.updateSessionStatus(sessionId, 'completed');

      for (const r of resolved) {
        broadcast({ type: 'attention:resolved', id: r.id, resolution: r.resolution });
      }
      if (upserted) {
        broadcast({ type: 'attention:upserted', item: upserted });
        if (created) notify({ item: upserted });
      }

      return { transition, upserted, created, resolved };
    },
  };
}

const NOTIFY_BODY_MAX = 200;

/**
 * Notification event type for an attention item, or null when the item
 * (session simply finished) should not notify.
 * @param item - the newly created attention item
 * @returns one of attention.awaiting_reply | awaiting_approval | errored | stalled, or null
 */
export function attentionNotificationType(item: AttentionItem): string | null {
  switch (item.state) {
    case 'awaiting_reply':
      return 'attention.awaiting_reply';
    case 'awaiting_approval':
      return 'attention.awaiting_approval';
    case 'errored':
      return 'attention.errored';
    case 'stalled':
      return 'attention.stalled';
    default:
      return null;
  }
}

export interface AttentionNotifierDeps {
  dal: Pick<DAL, 'getSession'>;
  dispatch: (event: NotificationEvent) => Promise<void>;
  onError?: (err: unknown) => void;
}

/**
 * Build the engine's `notify` callback: maps a new item to a notification event
 * (short summary only, never the full assistant message) and dispatches it.
 * @param deps - session lookup, dispatcher, optional error sink
 * @returns callback for `createAttentionEngine({ notify })`
 */
export function createAttentionNotifier(
  deps: AttentionNotifierDeps,
): (event: AttentionNotifyEvent) => void {
  return ({ item }: AttentionNotifyEvent): void => {
    const type = attentionNotificationType(item);
    if (!type) return;
    const session = deps.dal.getSession(item.sessionId);
    const name = session?.display_name || (session?.cwd ? basename(session.cwd) : '') || item.sessionId.slice(0, 8);
    deps
      .dispatch({
        type,
        sessionId: item.sessionId,
        machineId: item.machineId,
        data: {
          message: truncate(`${name}: ${item.summary}`, NOTIFY_BODY_MAX),
          sessionName: name,
          reason: item.reason,
          attentionId: item.id,
          clickPath: '/inbox',
        },
      })
      .catch((err: unknown) => deps.onError?.(err));
  };
}
