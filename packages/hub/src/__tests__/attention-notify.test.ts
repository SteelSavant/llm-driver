import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { hookRoutes } from '../routes/hooks.js';
import { notificationRoutes } from '../routes/notifications.js';
import { NotificationEngine } from '../notifications.js';
import { createAttentionStore } from '../attention/store.js';
import { createAttentionEngine, createAttentionNotifier } from '../attention/engine.js';

const SID = '33333333-3333-4333-8333-333333333333';
const TOKEN = 'notify-test-token';

interface Received {
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

describe('attention -> ntfy notifications', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let receiver: Server;
  let received: Received[];
  let ntfyUrl: string;

  async function build(allowHosts: string[]): Promise<void> {
    const dal = createDAL(db);
    const notifications = new NotificationEngine(db, app.log, { allowHosts });
    const engine = createAttentionEngine({
      store: createAttentionStore(db),
      dal,
      broadcast: () => {},
      notify: createAttentionNotifier({ dal, dispatch: (e) => notifications.dispatch(e) }),
    });
    await hookRoutes(app, dal, engine);
    await notificationRoutes(app, db);
    await app.ready();
  }

  const put = (events: string[]) =>
    app.inject({
      method: 'PUT',
      url: '/api/notifications/config',
      payload: {
        webhooks: [{ url: ntfyUrl, format: 'ntfy', clickBaseUrl: 'https://hub.example/' }],
        events,
        enabled: true,
      },
    });

  const post = (path: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/hooks/${path}`,
      headers: { 'x-hook-token': TOKEN, 'x-chq-machine': 'devbox' },
      payload: { session_id: SID, cwd: '/work/my-project', ...payload },
    });

  const settle = () => new Promise((r) => setTimeout(r, 100));

  beforeEach(async () => {
    vi.stubEnv('CHQ_HOOK_TOKEN', TOKEN);
    db = initDatabase(':memory:');
    received = [];
    receiver = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.end('ok');
      });
    });
    await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
    ntfyUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/chq`;
    app = Fastify();
  });

  afterEach(async () => {
    await app.close();
    await new Promise((r) => receiver.close(r));
    vi.unstubAllEnvs();
  });

  it('PUT config with ntfy takes effect without restart; one notification per item, short body, /inbox click', async () => {
    await build(['127.0.0.1']);
    const res = await put(['attention.awaiting_reply']);
    expect(res.statusCode).toBe(200);

    const long = `${'Background text. '.repeat(100)}\n\nWhich option do you prefer?`;
    await post('stop', { last_assistant_message: long });
    await settle();
    // Same wait reported again: no second notification while open.
    await post('stop', { last_assistant_message: long });
    await settle();

    expect(received).toHaveLength(1);
    const r = received[0]!;
    expect(r.headers.click).toBe('https://hub.example/inbox');
    expect(r.headers.title).toContain('attention awaiting reply');
    expect(r.body.length).toBeLessThanOrEqual(200);
    expect(r.body).toContain('my-project');
    expect(r.body).toContain('Which option do you prefer?');
    expect(r.body).not.toContain('Background text');
  });

  it('finished (idle_done) items do not notify', async () => {
    await build(['127.0.0.1']);
    await put(['attention.awaiting_reply', 'attention.errored', 'attention.stalled']);
    await post('stop', { last_assistant_message: 'All changes made.' });
    await settle();
    expect(received).toHaveLength(0);
  });

  it('errored items notify as attention.errored', async () => {
    await build(['127.0.0.1']);
    await put(['attention.errored']);
    await post('stop-failure', { error: 'rate_limit' });
    await settle();
    expect(received).toHaveLength(1);
    expect(received[0]!.headers.title).toContain('attention errored');
    expect(received[0]!.headers.priority).toBe('5');
  });

  it('SSRF guard still blocks loopback ntfy when host is not allowlisted', async () => {
    await build([]);
    await put(['attention.awaiting_reply']);
    await post('stop', { last_assistant_message: 'Proceed?' });
    await settle();
    expect(received).toHaveLength(0);
  });

  it('default config GET lists the attention events', async () => {
    await build(['127.0.0.1']);
    const res = await app.inject({ method: 'GET', url: '/api/notifications/config' });
    const events = JSON.parse((res.json() as { events: string }).events) as string[];
    expect(events).toEqual(expect.arrayContaining(['attention.awaiting_reply', 'attention.stalled']));
  });

  it('legacy saved config without attention types still notifies', async () => {
    await build(['127.0.0.1']);
    await put(['session_completed', 'session_failed']);
    await post('stop', { last_assistant_message: 'Proceed?' });
    await settle();
    expect(received).toHaveLength(1);
  });

  it('attention.off opts out; explicit attention list is honoured exactly', async () => {
    await build(['127.0.0.1']);
    await put(['session_failed', 'attention.off']);
    await post('stop', { last_assistant_message: 'Proceed?' });
    await settle();
    expect(received).toHaveLength(0);
    await put(['attention.errored']);
    await post('stop', { last_assistant_message: 'Another question?' });
    await settle();
    expect(received).toHaveLength(0);
  });

  it('falls back to CHQ_PUBLIC_URL for the Click header', async () => {
    vi.stubEnv('CHQ_PUBLIC_URL', 'https://public.example/');
    await build(['127.0.0.1']);
    await app.inject({
      method: 'PUT',
      url: '/api/notifications/config',
      payload: { webhooks: [{ url: ntfyUrl, format: 'ntfy' }], events: ['attention.awaiting_reply'], enabled: true },
    });
    await post('stop', { last_assistant_message: 'Proceed?' });
    await settle();
    expect(received[0]!.headers.click).toBe('https://public.example/inbox');
  });
});
