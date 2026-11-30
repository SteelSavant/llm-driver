import { describe, expect, it } from 'vitest';
import { agentBgAttachedSchema } from '@chq/shared';
import { resolveAttachState, type TmuxAttachState } from '../daemon.js';

const ID = 'babd7721-4829-4908-a473-477d40bfd81f';
const control: TmuxAttachState = { readonly: false, socket: 's', paneId: '%1', sharedSize: false };
const readonlyState: TmuxAttachState = { readonly: true, socket: 's', paneId: '%1', sharedSize: true };

describe('second attach keeps the live attach mode', () => {
  it('control then readonly: stays control, reply mode control with existing sharedSize', () => {
    const r = resolveAttachState(true, control, readonlyState);
    expect(r.state).toBe(control);
    expect(r.state?.readonly).toBe(false);
    expect(r.mode).toBe('control');
    expect(r.sharedSize).toBe(false);
  });

  it('readonly then control: stays readonly, reply mode readonly with existing sharedSize', () => {
    const r = resolveAttachState(true, readonlyState, control);
    expect(r.state).toBe(readonlyState);
    expect(r.mode).toBe('readonly');
    expect(r.sharedSize).toBe(true);
  });

  it('first attach uses the planned state', () => {
    const r = resolveAttachState(false, undefined, readonlyState);
    expect(r.state).toBe(readonlyState);
    expect(r.mode).toBe('readonly');
  });

  it('non-tmux attach reports control and no sharedSize', () => {
    const r = resolveAttachState(true, undefined, undefined);
    expect(r.state).toBeUndefined();
    expect(r.mode).toBe('control');
    expect(r.sharedSize).toBeUndefined();
  });

  it('agent:bg:attached accepts mode and stays back-compat without it', () => {
    expect(agentBgAttachedSchema.parse({ type: 'agent:bg:attached', sessionId: ID, mode: 'readonly' }).mode).toBe('readonly');
    expect(agentBgAttachedSchema.safeParse({ type: 'agent:bg:attached', sessionId: ID }).success).toBe(true);
    expect(agentBgAttachedSchema.safeParse({ type: 'agent:bg:attached', sessionId: ID, mode: 'x' }).success).toBe(false);
  });
});
