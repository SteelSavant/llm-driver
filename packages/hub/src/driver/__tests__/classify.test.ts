import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  preToolUseHookSchema,
  stopFailureHookSchema,
  stopHookSchema,
  type StopHookPayload,
} from '@chq/shared';
import { classifyPreToolUse, classifyStop, classifyStopFailure } from '../classify.js';

function fixture(name: string): unknown {
  const url = new URL(`./fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
}
const stopFixture = (name: string): StopHookPayload => stopHookSchema.parse(fixture(name));

function stopMsg(
  message: string | undefined,
  extra: Record<string, unknown> = {},
): StopHookPayload {
  return stopHookSchema.parse({
    session_id: '11111111-1111-4111-8111-111111111111',
    last_assistant_message: message,
    ...extra,
  });
}

describe('classifyStop fixtures', () => {
  it('track_complete with follow-ups', () => {
    expect(classifyStop(stopFixture('stop-track-complete'))).toEqual({
      kind: 'track_complete',
      key: '1b',
      followUps: ['Document the registry format', 'Add a retry to the loader'],
    });
  });

  it('track_complete with FOLLOW-UPS: none', () => {
    expect(classifyStop(stopFixture('stop-track-complete-no-followups'))).toEqual({
      kind: 'track_complete',
      key: '1b',
      followUps: [],
    });
  });

  it('no_ready_tracks', () => {
    expect(classifyStop(stopFixture('stop-no-ready-tracks'))).toEqual({ kind: 'no_ready_tracks' });
  });

  it.each([
    [
      'stop-preflight-dirty-tree',
      'dirty_tree',
      '3 uncommitted files: src/a.ts, src/b.ts, README.md',
    ],
    ['stop-preflight-gate-failed', 'gate_failed', 'type-check, 2 tests'],
    [
      'stop-preflight-graph-invalid',
      'graph_invalid',
      'ABC-004 lists a missing prerequisite ABC-009',
    ],
  ])('preflight_failed from %s', (name, preflightKind, reason) => {
    expect(classifyStop(stopFixture(name))).toEqual({
      kind: 'preflight_failed',
      preflightKind,
      reason,
    });
  });

  it('preflight_failed with no reason has reason null', () => {
    expect(classifyStop(stopMsg('TRACK: PREFLIGHT dirty_tree'))).toEqual({
      kind: 'preflight_failed',
      preflightKind: 'dirty_tree',
      reason: null,
    });
  });

  it('blocked on a quoted lead STATUS: BLOCKED', () => {
    expect(classifyStop(stopFixture('stop-blocked'))).toEqual({
      kind: 'blocked',
      reason:
        'STATUS: BLOCKED\nThe commit gate fails on code this ticket did not touch: 3 lint errors in src/old.ts.',
    });
  });

  it('blocked on MISSING PREREQUISITE', () => {
    const out = classifyStop(stopFixture('stop-missing-prerequisite'));
    expect(out).toEqual({
      kind: 'blocked',
      reason:
        'STATUS: BLOCKED\nMISSING PREREQUISITE ABC-007 is open. ABC-005 needs its schema (requirement 2).\nABC-007: widget schema',
    });
  });

  it('still_working with a pending task even though the message ends TRACK: COMPLETE 1b', () => {
    const payload = stopFixture('stop-still-working');
    expect(payload.last_assistant_message).toMatch(/^TRACK: COMPLETE 1b$/m);
    expect(classifyStop(payload)).toEqual({ kind: 'still_working' });
  });

  it('unclassified for a NEEDS_USER relay', () => {
    expect(classifyStop(stopFixture('stop-unclassified-needs-user'))).toEqual({
      kind: 'unclassified',
    });
  });

  it('unclassified for an interactive Finish without markers', () => {
    expect(classifyStop(stopFixture('stop-unclassified-interactive-finish'))).toEqual({
      kind: 'unclassified',
    });
  });
});

describe('classifyStop background tasks', () => {
  const complete = 'FOLLOW-UPS: none\nTRACK: COMPLETE 1b';

  it('a task with no status is pending', () => {
    expect(classifyStop(stopMsg(complete, { background_tasks: [{ id: 'x' }] }))).toEqual({
      kind: 'still_working',
    });
  });

  it('an unknown status is pending', () => {
    expect(classifyStop(stopMsg(complete, { background_tasks: [{ status: 'weird' }] }))).toEqual({
      kind: 'still_working',
    });
  });

  it('one pending task among finished ones is still_working', () => {
    const tasks = [{ status: 'completed' }, { status: 'running' }];
    expect(classifyStop(stopMsg(complete, { background_tasks: tasks }))).toEqual({
      kind: 'still_working',
    });
  });

  it.each(['completed', 'failed', 'killed', 'stopped', 'cancelled'])(
    'a %s task is finished and falls through to markers',
    (status) => {
      expect(classifyStop(stopMsg(complete, { background_tasks: [{ status }] }))).toEqual({
        kind: 'track_complete',
        key: '1b',
        followUps: [],
      });
    },
  );

  it('an empty array falls through to markers', () => {
    expect(classifyStop(stopMsg('TRACK: NONE', { background_tasks: [] }))).toEqual({
      kind: 'no_ready_tracks',
    });
  });
});

describe('classifyStop marker placement', () => {
  it.each([
    ['mid-line quote', 'the line TRACK: COMPLETE 2 means the track is done'],
    ['quoted with > ', 'FOLLOW-UPS: none\n> TRACK: COMPLETE 1b'],
    ['indented', 'FOLLOW-UPS: none\n TRACK: COMPLETE 1b'],
    ['indented STATUS: BLOCKED', '  STATUS: BLOCKED'],
    ['quoted STATUS: BLOCKED', '> STATUS: BLOCKED'],
    ['bare STATUS: DONE', 'STATUS: DONE ABC-001 a1b2c3d'],
  ])('%s is unclassified', (_name, message) => {
    expect(classifyStop(stopMsg(message))).toEqual({ kind: 'unclassified' });
  });

  it('a TRACK line followed by more text is not track_complete', () => {
    const out = classifyStop(stopMsg('FOLLOW-UPS: none\nTRACK: COMPLETE 1b\nanything else'));
    expect(out).toEqual({ kind: 'unclassified' });
  });

  it('a quoted TRACK: NONE followed by text is not no_ready_tracks', () => {
    expect(classifyStop(stopMsg('TRACK: NONE\nbut wait'))).toEqual({ kind: 'unclassified' });
  });

  it('trailing blank lines do not hide the TRACK line', () => {
    expect(classifyStop(stopMsg('TRACK: NONE\n\n  \n'))).toEqual({ kind: 'no_ready_tracks' });
  });

  it.each([undefined, '', '  \n \n'])('absent or blank message %j is unclassified', (m) => {
    expect(classifyStop(stopMsg(m))).toEqual({ kind: 'unclassified' });
  });

  it.each([
    ['no key', 'FOLLOW-UPS: none\nTRACK: COMPLETE'],
    ['unknown preflight kind', 'TRACK: PREFLIGHT bogus x'],
    ['unknown TRACK word', 'TRACK: DONE'],
  ])('malformed TRACK line (%s) is unclassified', (_name, message) => {
    expect(classifyStop(stopMsg(message))).toEqual({ kind: 'unclassified' });
  });

  it('a valid TRACK: COMPLETE last line wins over an earlier STATUS: BLOCKED line', () => {
    const msg = 'STATUS: BLOCKED\nretried and fixed\nFOLLOW-UPS: none\nTRACK: COMPLETE 1b';
    expect(classifyStop(stopMsg(msg))).toEqual({
      kind: 'track_complete',
      key: '1b',
      followUps: [],
    });
  });

  it('a malformed TRACK last line is not rescued by an earlier blocked marker', () => {
    expect(classifyStop(stopMsg('STATUS: BLOCKED\nTRACK: COMPLETE'))).toEqual({
      kind: 'unclassified',
    });
  });
});

describe('classifyStop follow-ups', () => {
  it('keeps items in order and skips blank lines', () => {
    const msg = 'summary\n\nFOLLOW-UPS:\n- one\n\n- two\n- three\n\nTRACK: COMPLETE 2';
    expect(classifyStop(stopMsg(msg))).toEqual({
      kind: 'track_complete',
      key: '2',
      followUps: ['one', 'two', 'three'],
    });
  });

  it('a bare heading with no items gives []', () => {
    expect(classifyStop(stopMsg('FOLLOW-UPS:\nTRACK: COMPLETE 1b'))).toEqual({
      kind: 'track_complete',
      key: '1b',
      followUps: [],
    });
  });

  it('none with items after it is unclassified', () => {
    expect(classifyStop(stopMsg('FOLLOW-UPS: none\n- sneaky\nTRACK: COMPLETE 1b'))).toEqual({
      kind: 'unclassified',
    });
  });

  it('a missing heading is unclassified', () => {
    expect(classifyStop(stopMsg('table\nTRACK: COMPLETE 1b'))).toEqual({ kind: 'unclassified' });
  });

  it('items without a heading are unclassified', () => {
    expect(classifyStop(stopMsg('- one\nTRACK: COMPLETE 1b'))).toEqual({ kind: 'unclassified' });
  });

  it('stray prose between the heading and the TRACK line is unclassified', () => {
    const msg = 'FOLLOW-UPS:\n- one\nsome prose\nTRACK: COMPLETE 1b';
    expect(classifyStop(stopMsg(msg))).toEqual({ kind: 'unclassified' });
  });

  it('a CRLF message classifies the same as LF', () => {
    const lf = 'table\nFOLLOW-UPS:\n- one\n- two\nTRACK: COMPLETE 1b';
    expect(classifyStop(stopMsg(lf.replace(/\n/g, '\r\n')))).toEqual(classifyStop(stopMsg(lf)));
    expect(classifyStop(stopMsg(lf.replace(/\n/g, '\r\n')))).toEqual({
      kind: 'track_complete',
      key: '1b',
      followUps: ['one', 'two'],
    });
  });
});

describe('classifyStop blocked reason', () => {
  it('starts at the first marker line', () => {
    const msg = 'before\nSTATUS: BLOCKED\nmore\nMISSING PREREQUISITE X\n';
    expect(classifyStop(stopMsg(msg))).toEqual({
      kind: 'blocked',
      reason: 'STATUS: BLOCKED\nmore\nMISSING PREREQUISITE X',
    });
  });

  it('is capped at 4000 characters', () => {
    const out = classifyStop(stopMsg(`STATUS: BLOCKED\n${'x'.repeat(5000)}`));
    expect(out.kind).toBe('blocked');
    if (out.kind === 'blocked') {
      expect(out.reason).toHaveLength(4000);
      expect(out.reason.startsWith('STATUS: BLOCKED\nxxx')).toBe(true);
    }
  });
});

describe('classifyStopFailure', () => {
  const failure = (error: string): ReturnType<typeof stopFailureHookSchema.parse> =>
    stopFailureHookSchema.parse({ session_id: '11111111-1111-4111-8111-111111111111', error });

  it('rate_limit fixture is rate_limited', () => {
    const p = stopFailureHookSchema.parse(fixture('stop-failure-rate-limit'));
    expect(classifyStopFailure(p)).toEqual({ kind: 'rate_limited' });
  });

  it('billing_error fixture is billing', () => {
    const p = stopFailureHookSchema.parse(fixture('stop-failure-billing'));
    expect(classifyStopFailure(p)).toEqual({ kind: 'billing' });
  });

  it('authentication_failed fixture is auth', () => {
    const p = stopFailureHookSchema.parse(fixture('stop-failure-auth'));
    expect(classifyStopFailure(p)).toEqual({ kind: 'auth', error: 'authentication_failed' });
  });

  it('server_error fixture is error', () => {
    const p = stopFailureHookSchema.parse(fixture('stop-failure-server-error'));
    expect(classifyStopFailure(p)).toEqual({ kind: 'error', error: 'server_error' });
  });

  it('oauth_org_not_allowed is auth', () => {
    expect(classifyStopFailure(failure('oauth_org_not_allowed'))).toEqual({
      kind: 'auth',
      error: 'oauth_org_not_allowed',
    });
  });

  it.each(['account_on_hold', 'unknown', 'brand_new_error', 'Rate_Limit'])(
    '%s is error (exact match, no case folding)',
    (error) => {
      expect(classifyStopFailure(failure(error))).toEqual({ kind: 'error', error });
    },
  );
});

describe('classifyPreToolUse', () => {
  it('AskUserQuestion fixture is a question with parsed options', () => {
    const p = preToolUseHookSchema.parse(fixture('pre-tool-use-ask-user-question'));
    const out = classifyPreToolUse(p);
    expect(out.kind).toBe('question');
    if (out.kind === 'question') {
      expect(out.questions).toHaveLength(1);
      expect(out.questions[0]?.question).toBe('Which track should run next?');
      expect(out.questions[0]?.options.map((o) => o.label)).toEqual([
        'Track 2a (Recommended)',
        'Stop here',
      ]);
    }
  });

  it.each([
    ['questions missing', {}],
    ['questions empty', { questions: [] }],
    ['tool_input absent', undefined],
  ])('AskUserQuestion with invalid input (%s) is unclassified', (_n, tool_input) => {
    const p = preToolUseHookSchema.parse({
      session_id: '11111111-1111-4111-8111-111111111111',
      tool_name: 'AskUserQuestion',
      tool_input,
    });
    expect(classifyPreToolUse(p)).toEqual({ kind: 'unclassified' });
  });

  it('Bash fixture is a tool with its input passed through', () => {
    const p = preToolUseHookSchema.parse(fixture('pre-tool-use-bash'));
    expect(classifyPreToolUse(p)).toEqual({
      kind: 'tool',
      name: 'Bash',
      input: { command: 'pnpm type-check', description: 'Type-check' },
    });
  });
});

describe('classifyStop merge markers', () => {
  const sha = 'a'.repeat(40);

  it('track_merged from TRACK: MERGED with key and sha', () => {
    expect(classifyStop(stopMsg(`merged\nTRACK: MERGED 2a ${sha}`))).toEqual({
      kind: 'track_merged',
      key: '2a',
      sha,
    });
  });

  it.each([
    ['conflict', 'conflict', 'src/a.ts and src/b.ts'],
    ['gate_failed', 'gate_failed', 'type-check, 2 tests'],
  ])('merge_failed of kind %s carries key, kind and reason', (kind, mergeKind, reason) => {
    expect(classifyStop(stopMsg(`TRACK: MERGE_FAILED 2a ${kind} ${reason}`))).toEqual({
      kind: 'merge_failed',
      key: '2a',
      mergeKind,
      reason,
    });
  });

  it('merge_failed with no reason has reason null', () => {
    expect(classifyStop(stopMsg('TRACK: MERGE_FAILED 3 conflict'))).toEqual({
      kind: 'merge_failed',
      key: '3',
      mergeKind: 'conflict',
      reason: null,
    });
  });

  it.each([
    ['short sha', `TRACK: MERGED 2a ${'a'.repeat(39)}`],
    ['long sha', `TRACK: MERGED 2a ${'a'.repeat(41)}`],
    ['uppercase sha', `TRACK: MERGED 2a ${'A'.repeat(40)}`],
    ['missing sha', 'TRACK: MERGED 2a'],
    ['bad key on MERGED', `TRACK: MERGED 2A ${sha}`],
    ['bad merge kind', 'TRACK: MERGE_FAILED 2a bogus x'],
    ['missing merge kind', 'TRACK: MERGE_FAILED 2a'],
    ['bad key on MERGE_FAILED', 'TRACK: MERGE_FAILED x conflict y'],
    ['MERGED followed by text', `TRACK: MERGED 2a ${sha}\nanything else`],
    ['MERGE_FAILED followed by text', 'TRACK: MERGE_FAILED 2a conflict x\nanything else'],
    ['indented MERGED', `  TRACK: MERGED 2a ${sha}`],
    ['quoted MERGED', `> TRACK: MERGED 2a ${sha}`],
    ['MERGED mid-line', `done. TRACK: MERGED 2a ${sha}`],
  ])('unclassified for %s', (_name, message) => {
    expect(classifyStop(stopMsg(message))).toEqual({ kind: 'unclassified' });
  });

  it('a pending background task wins over a MERGED last line', () => {
    expect(
      classifyStop(stopMsg(`TRACK: MERGED 2a ${sha}`, { background_tasks: [{ id: 'x' }] })),
    ).toEqual({ kind: 'still_working' });
  });
});
