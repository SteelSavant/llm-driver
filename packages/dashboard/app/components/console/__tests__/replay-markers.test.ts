import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ReplayMarkers from '../ReplayMarkers.vue';

const markers = [
  { id: 1, offsetMs: 0, kind: 'prompt', label: 'Prompt' },
  { id: 2, offsetMs: 25000, kind: 'tool_use', label: 'Edit file' },
  { id: 3, offsetMs: 65000, kind: 'stop', label: 'Stop' },
  { id: 4, offsetMs: 100000, kind: 'tool_failure', label: 'Bash failed' },
  { id: 5, offsetMs: 50000, kind: 'notification', label: 'Note' },
];

describe('ReplayMarkers', () => {
  it('positions markers by percentage of duration', () => {
    const w = mount(ReplayMarkers, { props: { markers, durationMs: 100000 } });
    const btns = w.findAll('button');
    expect(btns).toHaveLength(5);
    expect(btns[0]!.attributes('style')).toContain('left: 0%');
    expect(btns[1]!.attributes('style')).toContain('left: 25%');
    expect(btns[3]!.attributes('style')).toContain('left: 100%');
  });

  it('assigns a colour family per kind', () => {
    const w = mount(ReplayMarkers, { props: { markers, durationMs: 100000 } });
    const kinds = w.findAll('button').map((b) => b.attributes('data-kind'));
    expect(kinds).toEqual(['prompt', 'tool', 'stop', 'failure', 'other']);
  });

  it('emits seek with the marker offset on click', async () => {
    const w = mount(ReplayMarkers, { props: { markers, durationMs: 100000 } });
    await w.findAll('button')[2]!.trigger('click');
    expect(w.emitted('seek')).toEqual([[65000]]);
  });

  it('labels each marker with "<label> at m:ss"', () => {
    const w = mount(ReplayMarkers, { props: { markers, durationMs: 100000 } });
    expect(w.findAll('button')[1]!.attributes('aria-label')).toBe('Edit file at 0:25');
    expect(w.findAll('button')[2]!.attributes('aria-label')).toBe('Stop at 1:05');
  });

  it('highlights only the current marker', () => {
    const w = mount(ReplayMarkers, { props: { markers, durationMs: 100000, currentIndex: 1 } });
    const current = w.findAll('button').filter((b) => b.attributes('data-current') === 'true');
    expect(current).toHaveLength(1);
    expect(current[0]!.attributes('aria-label')).toBe('Edit file at 0:25');
  });

  it('renders nothing for duration 0', () => {
    const w = mount(ReplayMarkers, { props: { markers, durationMs: 0 } });
    expect(w.find('button').exists()).toBe(false);
    expect(w.find('[data-testid="markers"]').exists()).toBe(false);
  });
});
