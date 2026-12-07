import { describe, it, expect } from 'vitest';
import {
  driverStateSchema,
  heldItemSchema,
  hubToDashboardSchema,
  projectStateSchema,
} from '../index.js';
import * as browser from '../browser.js';

const held = {
  id: 'h1',
  projectId: 'demo',
  sessionId: 's1',
  reason: 'question',
  detail: { prompt: 'which?' },
  createdAt: 100,
  resolvedAt: null,
  resolution: null,
};

describe('driver dashboard events', () => {
  it('parses driver:state for each driver state', () => {
    for (const driver of [
      { state: 'RUNNING' },
      { state: 'WAITING_RESET', resumeAt: 1700 },
      { state: 'STOPPED', reason: 'overage' },
    ]) {
      const msg = { type: 'driver:state', state: { driver, updatedAt: 5 } };
      expect(hubToDashboardSchema.parse(msg)).toEqual(msg);
    }
  });

  it('parses driver:project for each project state', () => {
    for (const project of [
      { state: 'IDLE' },
      { state: 'ACTIVE', sessionId: 's1' },
      { state: 'HELD', sessionId: null },
      { state: 'EXHAUSTED' },
    ]) {
      const msg = { type: 'driver:project', project: { projectId: 'demo', project, updatedAt: 5 } };
      expect(hubToDashboardSchema.parse(msg)).toEqual(msg);
    }
  });

  it('parses driver:held for open and resolved items', () => {
    const open = { type: 'driver:held', item: held };
    expect(hubToDashboardSchema.parse(open)).toEqual(open);
    const done = {
      type: 'driver:held',
      item: { ...held, resolvedAt: 200, resolution: 'answered' },
    };
    expect(hubToDashboardSchema.parse(done)).toEqual(done);
  });

  it('rejects WAITING_RESET without resumeAt', () => {
    expect(driverStateSchema.safeParse({ state: 'WAITING_RESET' }).success).toBe(false);
    expect(
      hubToDashboardSchema.safeParse({
        type: 'driver:state',
        state: { driver: { state: 'WAITING_RESET' }, updatedAt: 1 },
      }).success,
    ).toBe(false);
  });

  it('rejects STOPPED with an unknown reason', () => {
    expect(driverStateSchema.safeParse({ state: 'STOPPED', reason: 'weekly_80' }).success).toBe(
      false,
    );
  });

  it('rejects a held item with an unknown reason', () => {
    expect(heldItemSchema.safeParse({ ...held, reason: 'bored' }).success).toBe(false);
    expect(
      hubToDashboardSchema.safeParse({ type: 'driver:held', item: { ...held, reason: 'bored' } })
        .success,
    ).toBe(false);
  });

  it('rejects an ACTIVE project without a session and a bad project id', () => {
    expect(projectStateSchema.safeParse({ state: 'ACTIVE' }).success).toBe(false);
    expect(
      hubToDashboardSchema.safeParse({
        type: 'driver:project',
        project: { projectId: 'Bad Id', project: { state: 'IDLE' }, updatedAt: 1 },
      }).success,
    ).toBe(false);
  });

  it('exports the schemas from the browser entry', () => {
    expect(browser.driverStateMessageSchema).toBeDefined();
    expect(browser.driverProjectMessageSchema).toBeDefined();
    expect(browser.driverHeldMessageSchema).toBeDefined();
    expect(browser.heldItemSchema).toBeDefined();
  });
});
