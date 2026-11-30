import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import FactsPanel from '../FactsPanel.vue';
import Lanes from '../Lanes.vue';

const baseSession = { cwd: '/work/app' };

describe('FactsPanel', () => {
  it('shows all facts', () => {
    const w = mount(FactsPanel, {
      props: {
        session: {
          ...baseSession,
          branch: 'feat/x',
          head_sha: 'abcdef1234',
          diff_files: 3,
          diff_insertions: 10,
          diff_deletions: 4,
          outcome_summary: 'Did the thing',
          pr_url: 'https://github.com/o/r/pull/1',
        },
      },
    });
    expect(w.get('[data-fact="branch"]').text()).toBe('feat/x');
    expect(w.get('[data-fact="diff"]').text()).toContain('3 files');
    expect(w.get('.facts__add').text()).toBe('+10');
    expect(w.get('.facts__del').text()).toBe('−4');
    expect(w.get('[data-fact="outcome"]').text()).toContain('Did the thing');
    const a = w.get('a');
    expect(a.attributes('href')).toBe('https://github.com/o/r/pull/1');
    expect(a.attributes('target')).toBe('_blank');
    expect(a.attributes('rel')).toBe('noopener noreferrer');
  });

  it('shows dashes for missing facts', () => {
    const w = mount(FactsPanel, { props: { session: baseSession } });
    for (const key of ['branch', 'diff', 'outcome', 'pr']) {
      expect(w.get(`[data-fact="${key}"]`).text()).toBe('—');
    }
    expect(w.find('a').exists()).toBe(false);
    expect(w.find('button').exists()).toBe(false);
  });

  it('shows a detached head with the short sha', () => {
    const w = mount(FactsPanel, { props: { session: { ...baseSession, head_sha: 'abcdef1234567' } } });
    expect(w.get('[data-fact="branch"]').text()).toBe('detached abcdef1');
  });

  it('does not link a non-https pr_url', () => {
    const w = mount(FactsPanel, {
      props: { session: { ...baseSession, pr_url: 'javascript:alert(1)' } },
    });
    expect(w.find('a').exists()).toBe(false);
    expect(w.get('[data-fact="pr"]').text()).toBe('—');
  });

  it('toggles the outcome clamp', async () => {
    const w = mount(FactsPanel, {
      props: { session: { ...baseSession, outcome_summary: 'long\ntext' } },
    });
    expect(w.find('.facts__outcome--clamped').exists()).toBe(true);
    const btn = w.get('button');
    expect(btn.text()).toBe('Show all');
    await btn.trigger('click');
    expect(w.find('.facts__outcome--clamped').exists()).toBe(false);
    expect(btn.text()).toBe('Show less');
  });
});

describe('Lanes', () => {
  const lanes = [
    {
      sessionId: 's1',
      machineId: 'm1',
      label: 'alpha',
      segments: [
        { from: 1000, to: 1600, state: 'running' as const },
        { from: 1600, to: 2200, state: 'waiting' as const },
        { from: 2200, to: 2200, state: 'done' as const },
      ],
    },
    {
      sessionId: 's2',
      machineId: 'm1',
      label: 'beta',
      segments: [{ from: 3400, to: 3400, state: 'failed' as const }],
    },
  ];
  const props = { from: 1000, to: 4600, lanes, now: 4600 };

  it('positions segments as percentages of the window', () => {
    const w = mount(Lanes, { props });
    const segs = w.findAll('[data-session="s1"] .lanes__seg');
    expect(segs[0]!.attributes('style')).toContain('left: 0%');
    expect(segs[0]!.attributes('style')).toContain('width: 16.66');
    expect(segs[1]!.attributes('style')).toContain('left: 16.66');
  });

  it('renders marker ticks for done and failed', () => {
    const w = mount(Lanes, { props });
    const done = w.get('.lanes__seg--done');
    const failed = w.get('.lanes__seg--failed');
    expect(done.classes()).toContain('lanes__seg--marker');
    expect(failed.classes()).toContain('lanes__seg--marker');
    expect(done.attributes('style')).not.toContain('width');
  });

  it('shows the now line and axis labels', () => {
    const w = mount(Lanes, { props });
    expect(w.find('.lanes__now').exists()).toBe(true);
    const ticks = w.findAll('.lanes__tick').map((t) => t.text());
    expect(ticks[0]).toBe('−60m');
    expect(ticks[ticks.length - 1]).toBe('now');
  });

  it('hides the now line outside the window', () => {
    const w = mount(Lanes, { props: { ...props, now: 9999 } });
    expect(w.find('.lanes__now').exists()).toBe(false);
  });

  it('shows the empty state', () => {
    const w = mount(Lanes, { props: { from: 0, to: 3600, lanes: [] } });
    expect(w.text()).toBe('No activity in the last 60 minutes.');
  });

  it('emits select on click', async () => {
    const w = mount(Lanes, { props });
    await w.get('[data-session="s2"]').trigger('click');
    expect(w.emitted('select')).toEqual([['s2']]);
  });

  it('exposes aria text on segments', () => {
    const w = mount(Lanes, { props });
    const segs = w.findAll('[data-session="s1"] .lanes__seg');
    expect(segs[1]!.attributes('aria-label')).toBe('waiting 10m');
    expect(segs[1]!.attributes('title')).toBe('waiting 10m');
  });
});
