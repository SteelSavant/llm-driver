import {
  askUserQuestionInputSchema,
  type AskUserQuestion,
  type PreToolUseHookPayload,
  type StopFailureHookPayload,
  type StopHookPayload,
} from '@chq/shared';
import { SKILL_MARKERS } from './markers.js';

export type PreflightKind = 'dirty_tree' | 'gate_failed' | 'graph_invalid';

export type MergeFailedKind = 'conflict' | 'gate_failed';

export type StopOutcome =
  | { kind: 'still_working' }
  | { kind: 'track_complete'; key: string; followUps: string[] }
  | { kind: 'no_ready_tracks' }
  | { kind: 'preflight_failed'; preflightKind: PreflightKind; reason: string | null }
  | { kind: 'track_merged'; key: string; sha: string }
  | { kind: 'merge_failed'; key: string; mergeKind: MergeFailedKind; reason: string | null }
  | { kind: 'blocked'; reason: string }
  | { kind: 'unclassified' };

export type StopFailureOutcome =
  | { kind: 'rate_limited' }
  | { kind: 'billing' }
  | { kind: 'auth'; error: string }
  | { kind: 'error'; error: string };

export type PreToolUseOutcome =
  | { kind: 'question'; questions: AskUserQuestion[] }
  | { kind: 'tool'; name: string; input: unknown }
  | { kind: 'unclassified' };

const FINISHED_TASK_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'killed',
  'stopped',
  'cancelled',
]);

const BLOCKED_REASON_MAX = 4000;
const UNCLASSIFIED: StopOutcome = { kind: 'unclassified' };

function hasPendingTask(payload: StopHookPayload): boolean {
  return (payload.background_tasks ?? []).some(
    (task) => task.status === undefined || !FINISHED_TASK_STATUSES.has(task.status),
  );
}

/**
 * Walk back from the line before the TRACK line to the FOLLOW-UPS heading.
 * Returns null when the block is malformed.
 */
function parseFollowUps(lines: string[], trackIndex: number): string[] | null {
  const items: string[] = [];
  for (let i = trackIndex - 1; i >= 0; i--) {
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    const heading = SKILL_MARKERS.FOLLOW_UPS.exec(line);
    if (heading) {
      if (heading[1] === 'none' && items.length > 0) return null;
      return items.reverse();
    }
    const item = SKILL_MARKERS.FOLLOW_UP_ITEM.exec(line);
    if (!item) return null;
    items.push(item[1] ?? '');
  }
  return null;
}

function classifyTrackLine(lines: string[], trackIndex: number): StopOutcome {
  const line = lines[trackIndex] ?? '';

  const complete = SKILL_MARKERS.TRACK_COMPLETE.exec(line);
  if (complete) {
    const followUps = parseFollowUps(lines, trackIndex);
    if (followUps === null) return UNCLASSIFIED;
    return { kind: 'track_complete', key: complete[1] ?? '', followUps };
  }
  if (SKILL_MARKERS.TRACK_NONE.test(line)) return { kind: 'no_ready_tracks' };

  const preflight = SKILL_MARKERS.TRACK_PREFLIGHT.exec(line);
  if (preflight) {
    return {
      kind: 'preflight_failed',
      preflightKind: preflight[1] as PreflightKind,
      reason: preflight[2] ?? null,
    };
  }

  const merged = SKILL_MARKERS.TRACK_MERGED.exec(line);
  if (merged) return { kind: 'track_merged', key: merged[1] ?? '', sha: merged[2] ?? '' };

  const mergeFailed = SKILL_MARKERS.TRACK_MERGE_FAILED.exec(line);
  if (mergeFailed) {
    return {
      kind: 'merge_failed',
      key: mergeFailed[1] ?? '',
      mergeKind: mergeFailed[2] as MergeFailedKind,
      reason: mergeFailed[3] ?? null,
    };
  }
  return UNCLASSIFIED;
}

export function classifyStop(payload: StopHookPayload): StopOutcome {
  if (hasPendingTask(payload)) return { kind: 'still_working' };

  const message = payload.last_assistant_message;
  if (message === undefined || message.trim() === '') return UNCLASSIFIED;

  const lines = message.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && (lines[lines.length - 1] ?? '').trim() === '') lines.pop();
  const lastIndex = lines.length - 1;

  if ((lines[lastIndex] ?? '').startsWith('TRACK:')) return classifyTrackLine(lines, lastIndex);

  const blockedIndex = lines.findIndex(
    (line) =>
      SKILL_MARKERS.STATUS_BLOCKED.test(line) || SKILL_MARKERS.MISSING_PREREQUISITE.test(line),
  );
  if (blockedIndex >= 0) {
    const reason = lines.slice(blockedIndex).join('\n').trim().slice(0, BLOCKED_REASON_MAX);
    return { kind: 'blocked', reason };
  }
  return UNCLASSIFIED;
}

export function classifyStopFailure(payload: StopFailureHookPayload): StopFailureOutcome {
  switch (payload.error) {
    case 'rate_limit':
      return { kind: 'rate_limited' };
    case 'billing_error':
      return { kind: 'billing' };
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
      return { kind: 'auth', error: payload.error };
    default:
      return { kind: 'error', error: payload.error };
  }
}

export function classifyPreToolUse(payload: PreToolUseHookPayload): PreToolUseOutcome {
  if (payload.tool_name !== 'AskUserQuestion') {
    return { kind: 'tool', name: payload.tool_name, input: payload.tool_input };
  }
  const parsed = askUserQuestionInputSchema.safeParse(payload.tool_input);
  if (!parsed.success) return { kind: 'unclassified' };
  return { kind: 'question', questions: parsed.data.questions };
}
