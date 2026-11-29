export interface StopTarget {
  id: string;
  source?: string | null;
}

export interface StopMode {
  method: 'POST' | 'DELETE';
  route: string;
  confirm: boolean;
}

/** agent_view sessions can be resumed, so stop on one tap; hub sessions are killed, so confirm. */
export function stopMode(session: StopTarget): StopMode {
  const id = encodeURIComponent(session.id);
  if (session.source === 'agent_view') {
    return { method: 'POST', route: `/api/sessions/${id}/stop`, confirm: false };
  }
  return { method: 'DELETE', route: `/api/sessions/${id}`, confirm: true };
}
