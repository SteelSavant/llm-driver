import { describe, expect, it } from 'vitest';
import { stopMode } from '../stopMode';

describe('stopMode', () => {
  it('stops agent_view sessions with POST and no confirmation', () => {
    expect(stopMode({ id: 'a1', source: 'agent_view' })).toEqual({
      method: 'POST',
      route: '/api/sessions/a1/stop',
      confirm: false,
    });
  });

  it('kills hub sessions with DELETE and confirmation', () => {
    expect(stopMode({ id: 'h1', source: 'hub' })).toEqual({
      method: 'DELETE',
      route: '/api/sessions/h1',
      confirm: true,
    });
  });

  it('treats a missing source as a hub session', () => {
    expect(stopMode({ id: 'x' }).confirm).toBe(true);
  });
});
