import type { DriverState, DriverStopReason, ProjectState } from '@chq/shared';

export type DriverEvent =
  | { type: 'start' }
  | { type: 'stop'; reason: DriverStopReason }
  | { type: 'rate_limited'; resumeAt: number }
  | { type: 'resume' };

export type ProjectEvent =
  | { type: 'activate'; sessionId: string }
  | { type: 'hold' }
  | { type: 'release' }
  | { type: 'exhaust' }
  | { type: 'ready' };

export interface IllegalTransition {
  code: 'illegal_transition';
  from: string;
  event: string;
  message: string;
}

export type TransitionResult<S> = { ok: true; state: S } | { ok: false; error: IllegalTransition };

function illegal<S>(from: string, event: string): TransitionResult<S> {
  return {
    ok: false,
    error: {
      code: 'illegal_transition',
      from,
      event,
      message: `Cannot apply '${event}' while ${from}`,
    },
  };
}

/** Driver state machine. Anything not listed here is illegal. */
export function transitionDriver(
  state: DriverState,
  event: DriverEvent,
): TransitionResult<DriverState> {
  switch (event.type) {
    case 'start':
      if (state.state === 'STOPPED') return { ok: true, state: { state: 'RUNNING' } };
      break;
    case 'stop':
      if (state.state === 'RUNNING' || state.state === 'WAITING_RESET') {
        return { ok: true, state: { state: 'STOPPED', reason: event.reason } };
      }
      // An overage must never be masked by an earlier manual or weekly stop.
      if (event.reason === 'overage' && state.reason !== 'overage') {
        return { ok: true, state: { state: 'STOPPED', reason: 'overage' } };
      }
      break;
    case 'rate_limited':
      if (state.state === 'RUNNING' || state.state === 'WAITING_RESET') {
        return { ok: true, state: { state: 'WAITING_RESET', resumeAt: event.resumeAt } };
      }
      break;
    case 'resume':
      if (state.state === 'WAITING_RESET') return { ok: true, state: { state: 'RUNNING' } };
      break;
  }
  return illegal(state.state, event.type);
}

/** Project state machine. Anything not listed here is illegal. */
export function transitionProject(
  state: ProjectState,
  event: ProjectEvent,
): TransitionResult<ProjectState> {
  switch (event.type) {
    case 'activate':
      if (
        state.state === 'IDLE' ||
        (state.state === 'HELD' &&
          (state.sessionId === null || state.sessionId === event.sessionId))
      ) {
        return { ok: true, state: { state: 'ACTIVE', sessionId: event.sessionId } };
      }
      break;
    case 'hold':
      if (state.state === 'ACTIVE') {
        return { ok: true, state: { state: 'HELD', sessionId: state.sessionId } };
      }
      if (state.state === 'IDLE') return { ok: true, state: { state: 'HELD', sessionId: null } };
      if (state.state === 'HELD') return { ok: true, state };
      break;
    case 'release':
      if (state.state === 'ACTIVE' || state.state === 'HELD') {
        return { ok: true, state: { state: 'IDLE' } };
      }
      break;
    case 'exhaust':
      if (state.state === 'IDLE') return { ok: true, state: { state: 'EXHAUSTED' } };
      break;
    case 'ready':
      if (state.state === 'EXHAUSTED') return { ok: true, state: { state: 'IDLE' } };
      break;
  }
  return illegal(state.state, event.type);
}
