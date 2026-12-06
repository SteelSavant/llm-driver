import { describe, expect, it } from 'vitest';
import type { AskUserQuestionInput } from '@chq/shared';
import { matchTriageRules } from '../triage-rules.js';

function ask(question: string, labels: string[], header?: string): AskUserQuestionInput {
  return { questions: [{ question, header, options: labels.map((label) => ({ label })) }] };
}
const idOf = (input: AskUserQuestionInput): string | undefined => matchTriageRules(input)?.ruleId;

describe('marker rules', () => {
  it('matches MISSING PREREQUISITE only in uppercase', () => {
    expect(idOf(ask('MISSING PREREQUISITE: x', ['a']))).toBe('missing_prereq_fix.marker');
    expect(idOf(ask('a missing prerequisite', ['a']))).toBeUndefined();
  });

  it('finds a marker in an option description', () => {
    const input: AskUserQuestionInput = {
      questions: [{ question: 'q', options: [{ label: 'a', description: 'STATUS: NEEDS_USER' }] }],
    };
    expect(idOf(input)).toBe('design_question.needs_user');
  });

  it('is case-sensitive for NEEDS_USER', () => {
    expect(idOf(ask('needs_user', ['a']))).toBeUndefined();
  });

  it('puts the missing prerequisite rule before NEEDS_USER', () => {
    expect(idOf(ask('NEEDS_USER MISSING PREREQUISITE', ['a']))).toBe('missing_prereq_fix.marker');
  });
});

describe('lead relay rule', () => {
  it('needs a ticket id in the header or question and a trailing (Recommended)', () => {
    expect(idOf(ask('DRV-006 decision?', ['Go (Recommended) ', 'No']))).toBe(
      'design_question.lead_relay',
    );
    expect(idOf(ask('Decision?', ['Go (Recommended)'], 'ABC-123'))).toBe(
      'design_question.lead_relay',
    );
    expect(idOf(ask('DRV-006 decision?', ['Go', 'No']))).toBeUndefined();
    expect(idOf(ask('Decision?', ['Go (Recommended)', 'No']))).toBeUndefined();
    expect(idOf(ask('DRV-6 decision?', ['Go (Recommended)']))).toBeUndefined();
  });
});

describe('dirty tree rule', () => {
  it('needs two different options with two different words', () => {
    expect(idOf(ask('q', ['Commit', 'Stash']))).toBe('dirty_tree.commit_stash_stop');
    expect(idOf(ask('q', ['commit it', 'STOP']))).toBe('dirty_tree.commit_stash_stop');
    expect(idOf(ask('q', ['Commit and stash', 'Other']))).toBeUndefined();
    expect(idOf(ask('q', ['Commit', 'Commit again']))).toBeUndefined();
  });

  it('uses word boundaries', () => {
    expect(idOf(ask('q', ['Stashing', 'Stopping']))).toBeUndefined();
  });
});

describe('follow-up rule', () => {
  it('needs follow-ups in header or question plus a ticket option or write-tickets', () => {
    expect(idOf(ask('Any follow-ups?', ['Ticket them', 'Skip']))).toBe(
      'followup_ticketing.ticket_followups',
    );
    expect(idOf(ask('Followup items', ['Yes'], 'x'))).toBeUndefined();
    expect(idOf(ask('Follow up', ['Ticket it']))).toBeUndefined();
    const viaSkill: AskUserQuestionInput = {
      questions: [
        { question: 'Follow-ups?', options: [{ label: 'Yes', description: 'run write-tickets' }] },
      ],
    };
    expect(idOf(viaSkill)).toBe('followup_ticketing.ticket_followups');
  });
});

describe('track rules', () => {
  it('offers the next track with a track label and a decline label', () => {
    expect(idOf(ask('q', ['Run track 3', 'Later']))).toBe('next_track_offer.track_or_stop');
    expect(idOf(ask('q', ['Track 2a (Recommended)', 'Not now']))).toBe(
      'next_track_offer.track_or_stop',
    );
  });

  it('does not treat "track" without a key as a track label', () => {
    expect(idOf(ask('q', ['Next track', 'Stop']))).toBeUndefined();
  });

  it('is a track choice with two track labels and no decline', () => {
    expect(idOf(ask('q', ['Track 1', 'Track 2b']))).toBe('other.track_choice');
  });

  it('does not match decline words inside other words', () => {
    expect(idOf(ask('q', ['Track 1', 'Track 2', 'Endless']))).toBe('other.track_choice');
  });
});

describe('rule order', () => {
  it.each([
    [
      'NEEDS_USER beats a next track offer',
      ask('NEEDS_USER: pick', ['Track 2a', 'Stop']),
      'design_question.needs_user',
    ],
    [
      'lead relay beats a next track offer',
      ask('DRV-006 decision?', ['Go (Recommended)', 'Track 1', 'Stop']),
      'design_question.lead_relay',
    ],
    [
      'dirty tree beats follow-up ticketing',
      ask('Any follow-ups?', ['Commit', 'Stop', 'Ticket it']),
      'dirty_tree.commit_stash_stop',
    ],
    [
      'follow-up ticketing beats a next track offer',
      ask('Any follow-ups?', ['Ticket them', 'Track 1', 'Skip']),
      'followup_ticketing.ticket_followups',
    ],
  ])('%s', (_name, input, ruleId) => {
    expect(idOf(input)).toBe(ruleId);
  });
});

describe('multi-question payloads', () => {
  const needsUser = ask('NEEDS_USER: pick', ['a']).questions[0]!;
  const leadRelay = ask('DRV-006 decision?', ['Go (Recommended)']).questions[0]!;

  it('keeps the category and the first question rule when rules differ but categories agree', () => {
    expect(matchTriageRules({ questions: [needsUser, leadRelay] })).toEqual({
      category: 'design_question',
      ruleId: 'design_question.needs_user',
    });
    expect(matchTriageRules({ questions: [leadRelay, needsUser] })).toEqual({
      category: 'design_question',
      ruleId: 'design_question.lead_relay',
    });
  });
});

describe('decline labels', () => {
  it.each(['Stop', 'No', 'Not now', 'Later', 'Done', 'Skip', 'End'])(
    'treats "%s" as a decline label',
    (label) => {
      expect(idOf(ask('q', ['Track 1', label]))).toBe('next_track_offer.track_or_stop');
    },
  );

  it.each(['Nothing', 'Note', 'Endpoint'])('does not treat "%s" as a decline label', (label) => {
    expect(idOf(ask('q', ['Track 1', 'Track 2', label]))).toBe('other.track_choice');
  });
});
