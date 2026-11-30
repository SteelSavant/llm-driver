import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import StatusStrip from '../StatusStrip.vue';

const NuxtLink = { props: ['to'], template: '<a :href="to"><slot /></a>' };

function mountStrip(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  return mount(StatusStrip, {
    props: { waiting: 0, running: 2, machinesOnline: 1, machinesTotal: 3, connection: 'connected', ...props },
    slots,
    global: { stubs: { NuxtLink } },
  });
}

describe('StatusStrip', () => {
  it('renders the counts', () => {
    const wrapper = mountStrip({ waiting: 4 });
    expect(wrapper.find('[data-item="waiting"]').text()).toBe('Waiting 4');
    expect(wrapper.find('[data-item="running"]').text()).toBe('Running 2');
    expect(wrapper.find('[data-item="machines"]').text()).toBe('Machines 1/3');
  });

  it('uses the amber tone for waiting only when above zero', () => {
    expect(mountStrip({ waiting: 1 }).find('[data-item="waiting"]').attributes('data-tone')).toBe('amber');
    expect(mountStrip({ waiting: 0 }).find('[data-item="waiting"]').attributes('data-tone')).toBe('mid');
  });

  it('links to inbox, sessions and machines', () => {
    const hrefs = mountStrip()
      .findAll('a')
      .map((a) => a.attributes('href'));
    expect(hrefs).toEqual(['/inbox', '/sessions', '/machines']);
  });

  it('shows the connection word with a tone', () => {
    const ok = mountStrip({ connection: 'connected' });
    expect(ok.find('[data-item="connection"]').text()).toBe('connected');
    expect(ok.find('.status-word').attributes('data-tone')).toBe('accent');
    const re = mountStrip({ connection: 'reconnecting' });
    expect(re.find('.status-word').attributes('data-tone')).toBe('amber');
    const down = mountStrip({ connection: 'disconnected' });
    expect(down.find('.status-word').attributes('data-tone')).toBe('fault');
  });

  it('renders slot content at the end', () => {
    const wrapper = mountStrip({}, { default: '<button class="extra">Keys: on</button>' });
    expect(wrapper.find('.status-strip__end .extra').text()).toBe('Keys: on');
  });
});
