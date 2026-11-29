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
});
