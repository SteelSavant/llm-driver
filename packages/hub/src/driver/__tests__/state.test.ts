import { describe, it, expect } from 'vitest';
import type { DriverState, ProjectState } from '@chq/shared';
import {
  transitionDriver,
  transitionProject,
  type DriverEvent,
  type ProjectEvent,
} from '../state.js';

const ILLEGAL = 'illegal';

const driverStates: Record<string, DriverState> = {
  RUNNING: { state: 'RUNNING' },
  WAITING_RESET: { state: 'WAITING_RESET', resumeAt: 1000 },
  'STOPPED(manual)': { state: 'STOPPED', reason: 'manual' },
  'STOPPED(weekly_limit)': { state: 'STOPPED', reason: 'weekly_limit' },
  'STOPPED(overage)': { state: 'STOPPED', reason: 'overage' },
};

const driverEvents: Record<string, DriverEvent> = {
  start: { type: 'start' },
  'stop(manual)': { type: 'stop', reason: 'manual' },
  'stop(weekly_limit)': { type: 'stop', reason: 'weekly_limit' },
  'stop(overage)': { type: 'stop', reason: 'overage' },
  rate_limited: { type: 'rate_limited', resumeAt: 2000 },
  resume: { type: 'resume' },
};

const RUN: DriverState = { state: 'RUNNING' };
const stopped = (reason: 'manual' | 'weekly_limit' | 'overage'): DriverState => ({
  state: 'STOPPED',
  reason,
});
const WAIT2: DriverState = { state: 'WAITING_RESET', resumeAt: 2000 };

// expected[from][event] = resulting state, or ILLEGAL. Every cell is listed.
const driverExpected: Record<string, Record<string, DriverState | typeof ILLEGAL>> = {
  RUNNING: {
    start: ILLEGAL,
    'stop(manual)': stopped('manual'),
    'stop(weekly_limit)': stopped('weekly_limit'),
    'stop(overage)': stopped('overage'),
    rate_limited: WAIT2,
    resume: ILLEGAL,
  },
  WAITING_RESET: {
    start: ILLEGAL,
    'stop(manual)': stopped('manual'),
    'stop(weekly_limit)': stopped('weekly_limit'),
    'stop(overage)': stopped('overage'),
    rate_limited: WAIT2,
    resume: RUN,
  },
  'STOPPED(manual)': {
    start: RUN,
    'stop(manual)': ILLEGAL,
    'stop(weekly_limit)': ILLEGAL,
    'stop(overage)': stopped('overage'),
    rate_limited: ILLEGAL,
    resume: ILLEGAL,
  },
  'STOPPED(weekly_limit)': {
    start: RUN,
    'stop(manual)': ILLEGAL,
    'stop(weekly_limit)': ILLEGAL,
    'stop(overage)': stopped('overage'),
    rate_limited: ILLEGAL,
    resume: ILLEGAL,
  },
  'STOPPED(overage)': {
    start: RUN,
    'stop(manual)': ILLEGAL,
    'stop(weekly_limit)': ILLEGAL,
    'stop(overage)': ILLEGAL,
    rate_limited: ILLEGAL,
    resume: ILLEGAL,
  },
};

describe('transitionDriver', () => {
  it('has an expectation for every state and event', () => {
    expect(Object.keys(driverExpected).sort()).toEqual(Object.keys(driverStates).sort());
    for (const row of Object.values(driverExpected)) {
      expect(Object.keys(row).sort()).toEqual(Object.keys(driverEvents).sort());
    }
  });

  for (const [from, row] of Object.entries(driverExpected)) {
    for (const [event, expected] of Object.entries(row)) {
      it(`${from} + ${event} -> ${expected === ILLEGAL ? 'illegal' : JSON.stringify(expected)}`, () => {
        const result = transitionDriver(driverStates[from]!, driverEvents[event]!);
        if (expected === ILLEGAL) {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe('illegal_transition');
            expect(result.error.from).toBe(driverStates[from]!.state);
            expect(result.error.event).toBe(driverEvents[event]!.type);
            expect(result.error.message.length).toBeGreaterThan(0);
          }
        } else {
          expect(result).toEqual({ ok: true, state: expected });
        }
      });
    }
  }
});

const S = 's1';
const projectStates: Record<string, ProjectState> = {
  IDLE: { state: 'IDLE' },
  'ACTIVE(s1)': { state: 'ACTIVE', sessionId: S },
  'HELD(null)': { state: 'HELD', sessionId: null },
  'HELD(s1)': { state: 'HELD', sessionId: S },
  EXHAUSTED: { state: 'EXHAUSTED' },
};

const projectEvents: Record<string, ProjectEvent> = {
  'activate(s1)': { type: 'activate', sessionId: S },
  'activate(s2)': { type: 'activate', sessionId: 's2' },
  hold: { type: 'hold' },
  release: { type: 'release' },
  exhaust: { type: 'exhaust' },
  ready: { type: 'ready' },
};

const IDLE: ProjectState = { state: 'IDLE' };
const ACTIVE = (id: string): ProjectState => ({ state: 'ACTIVE', sessionId: id });
const HELD = (id: string | null): ProjectState => ({ state: 'HELD', sessionId: id });
const EXH: ProjectState = { state: 'EXHAUSTED' };

const projectExpected: Record<string, Record<string, ProjectState | typeof ILLEGAL>> = {
  IDLE: {
    'activate(s1)': ACTIVE('s1'),
    'activate(s2)': ACTIVE('s2'),
    hold: HELD(null),
    release: ILLEGAL,
    exhaust: EXH,
    ready: ILLEGAL,
  },
  'ACTIVE(s1)': {
    'activate(s1)': ILLEGAL,
    'activate(s2)': ILLEGAL,
    hold: HELD('s1'),
    release: IDLE,
    exhaust: ILLEGAL,
    ready: ILLEGAL,
  },
  'HELD(null)': {
    'activate(s1)': ACTIVE('s1'),
    'activate(s2)': ACTIVE('s2'),
    hold: HELD(null),
    release: IDLE,
    exhaust: ILLEGAL,
    ready: ILLEGAL,
  },
  'HELD(s1)': {
    'activate(s1)': ACTIVE('s1'),
    'activate(s2)': ILLEGAL,
    hold: HELD('s1'),
    release: IDLE,
    exhaust: ILLEGAL,
    ready: ILLEGAL,
  },
  EXHAUSTED: {
    'activate(s1)': ILLEGAL,
    'activate(s2)': ILLEGAL,
    hold: ILLEGAL,
    release: ILLEGAL,
    exhaust: ILLEGAL,
    ready: IDLE,
  },
};

describe('transitionProject', () => {
  it('has an expectation for every state and event', () => {
    expect(Object.keys(projectExpected).sort()).toEqual(Object.keys(projectStates).sort());
    for (const row of Object.values(projectExpected)) {
      expect(Object.keys(row).sort()).toEqual(Object.keys(projectEvents).sort());
    }
  });

  for (const [from, row] of Object.entries(projectExpected)) {
    for (const [event, expected] of Object.entries(row)) {
      it(`${from} + ${event} -> ${expected === ILLEGAL ? 'illegal' : JSON.stringify(expected)}`, () => {
        const result = transitionProject(projectStates[from]!, projectEvents[event]!);
        if (expected === ILLEGAL) {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe('illegal_transition');
            expect(result.error.from).toBe(projectStates[from]!.state);
            expect(result.error.event).toBe(projectEvents[event]!.type);
          }
        } else {
          expect(result).toEqual({ ok: true, state: expected });
        }
      });
    }
  }
});
