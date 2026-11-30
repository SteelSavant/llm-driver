import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import type { SessionRecord } from '@chq/shared/browser';
import SessionRow from '../SessionRow.vue';

function make(over: Partial<SessionRecord>): SessionRecord {
  return {
    id: 'abcdef1234567890',
    machine_id: 'm1',
    prompt: 'fix the build',
    cwd: '/srv/app',
    status: 'running',
    created_at: 1000,
    started_at: 1000,
    ...over,
  } as SessionRecord;
}

describe('SessionRow', () => {
  it('renders title, machine name, directory, state and elapsed', () => {
    const wrapper = mount(SessionRow, {
      props: { session: make({}), machineName: 'Studio', now: 1000 + 125 },
    });

    expect(wrapper.text()).toContain('fix the build');
    expect(wrapper.text()).toContain('Studio / /srv/app');
    expect(wrapper.text()).toContain('Running');
    expect(wrapper.text()).toContain('2m');
  });

  it('prefers display_name and shows an amber attention word when waiting', () => {
    const wrapper = mount(SessionRow, {
      props: { session: make({ display_name: 'Nightly', attention_state: 'awaiting_approval' }), now: 1010 },
    });

    expect(wrapper.text()).toContain('Nightly');
    expect(wrapper.text()).toContain('Approval');
    expect(wrapper.find('[data-tone="amber"]').exists()).toBe(true);
  });

  it('maps finished statuses to words and tones, freezing elapsed at ended_at', () => {
    const failed = mount(SessionRow, {
      props: { session: make({ status: 'failed', ended_at: 1030 }), now: 99999 },
    });
    const done = mount(SessionRow, { props: { session: make({ status: 'completed' }), now: 1010 } });

    expect(failed.text()).toContain('Failed');
    expect(failed.text()).toContain('30s');
    expect(failed.find('[data-tone="fault"]').exists()).toBe(true);
    expect(done.text()).toContain('Done');
    expect(done.find('[data-tone="mid"]').exists()).toBe(true);
  });

  it('emits open and replay with the session id instead of navigating', async () => {
    const wrapper = mount(SessionRow, { props: { session: make({}), now: 1010 } });

    await wrapper.find('.session-row__main').trigger('click');
    await wrapper.find('.session-row__replay').trigger('click');

    expect(wrapper.emitted('open')).toEqual([['abcdef1234567890']]);
    expect(wrapper.emitted('replay')).toEqual([['abcdef1234567890']]);
  });

  it('shows the branch instead of the directory', () => {
    const wrapper = mount(SessionRow, {
      props: { session: make({ branch: 'feat/x' }), machineName: 'Studio', now: 1010 },
    });

    expect(wrapper.find('.session-row__where').text()).toBe('Studio / feat/x');
  });

  it('shows a short sha when detached', () => {
    const wrapper = mount(SessionRow, {
      props: { session: make({ head_sha: 'abcdef1234567' }), machineName: 'Studio', now: 1010 },
    });

    expect(wrapper.find('.session-row__where').text()).toBe('Studio / detached abcdef1');
  });

  it('falls back to the directory without git info', () => {
    const wrapper = mount(SessionRow, {
      props: { session: make({}), machineName: 'Studio', now: 1010 },
    });

    expect(wrapper.find('.session-row__where').text()).toBe('Studio / /srv/app');
  });

  it('shows diff counts for finished sessions with both counts only', () => {
    const done = mount(SessionRow, {
      props: {
        session: make({ status: 'completed', ended_at: 1030, diff_insertions: 12, diff_deletions: 3 }),
        now: 1030,
      },
    });
    const running = mount(SessionRow, {
      props: { session: make({ diff_insertions: 12, diff_deletions: 3 }), now: 1010 },
    });
    const partial = mount(SessionRow, {
      props: { session: make({ status: 'completed', ended_at: 1030, diff_insertions: 12 }), now: 1030 },
    });
    const absent = mount(SessionRow, {
      props: { session: make({ status: 'completed', ended_at: 1030 }), now: 1030 },
    });

    expect(done.find('.session-row__diff-add').text()).toBe('+12');
    expect(done.find('.session-row__diff-del').text()).toBe('\u22123');
    expect(running.find('.session-row__diff-add').exists()).toBe(false);
    expect(partial.find('.session-row__diff-add').exists()).toBe(false);
    expect(absent.find('.session-row__diff-add').exists()).toBe(false);
  });
});
