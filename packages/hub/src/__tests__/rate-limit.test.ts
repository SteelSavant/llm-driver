import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hubConfigSchema } from '@chq/shared';
import { createServer, parseHookRateLimit, parseTrustProxy } from '../server.js';

describe('parseTrustProxy', () => {
  it('defaults to loopback + private ranges', () => {
    expect(parseTrustProxy(undefined)).toBe('loopback,linklocal,uniquelocal');
  });
  it('parses booleans, hop counts and lists', () => {
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('10.0.0.0/8')).toBe('10.0.0.0/8');
  });
});

describe('parseHookRateLimit', () => {
  it('defaults to 6000 and accepts a positive integer override', () => {
    expect(parseHookRateLimit(undefined)).toBe(6000);
    expect(parseHookRateLimit('250')).toBe(250);
  });
  it('ignores invalid overrides', () => {
    for (const raw of ['', '0', '-5', '1.5', 'lots']) expect(parseHookRateLimit(raw)).toBe(6000);
  });
});

describe('rate limiting', () => {
  let dir = '';
  afterEach(() => {
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function build(): ReturnType<typeof createServer> {
    vi.stubEnv('CHQ_DASHBOARD_TOKEN', 'dash-token');
    vi.stubEnv('CHQ_SESSION_SECRET', 'secret');
    vi.stubEnv('CHQ_AGENT_TOKEN', 'agent-token');
    vi.stubEnv('CHQ_HOOK_TOKEN', 'hook-token');
    dir = mkdtempSync(path.join(tmpdir(), 'chq-ratelimit-'));
    const staticDir = path.join(dir, 'static');
    mkdirSync(staticDir);
    writeFileSync(path.join(staticDir, 'index.html'), '<html></html>');
    writeFileSync(path.join(staticDir, 'app.js'), 'x');
    const cfg = hubConfigSchema.parse({
      databasePath: path.join(dir, 'db', 'chq.db'),
      recordingsPath: path.join(dir, 'rec'),
      dashboardStaticPath: staticDir,
      logLevel: 'fatal',
      featuresContainers: false,
      featuresGithub: false,
      featuresScheduler: false,
    });
    return createServer(cfg);
  }

  const login = (app: Awaited<ReturnType<typeof createServer>>, ip: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: ip,
      payload: { token: 'dash-token' },
    });

  it('limits login to 10/min per client, other clients unaffected', async () => {
    const app = await build();
    for (let i = 0; i < 10; i++) expect((await login(app, '127.0.0.1')).statusCode).toBe(200);
    expect((await login(app, '127.0.0.1')).statusCode).toBe(429);
    expect((await login(app, '127.0.0.2')).statusCode).toBe(200);
    await app.close();
  });

  it('limits login reached through a percent-encoded path', async () => {
    const app = await build();
    const hit = () =>
      app.inject({ method: 'POST', url: '/%61pi/auth/login', remoteAddress: '127.0.0.9', payload: { token: 'wrong' } });
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await hit()).statusCode);
    expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(2);
    await app.close();
  }, 20000);

  it('refuses a percent-encoded API path without a cookie on the real server', async () => {
    const app = await build();
    expect((await app.inject({ method: 'GET', url: '/api/sessions' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/%61pi/sessions' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/%61pi/machines' })).statusCode).toBe(401);
    await app.close();
  });

  it('does not count static assets', async () => {
    const app = await build();
    for (let i = 0; i < 120; i++) {
      const res = await app.inject({ method: 'GET', url: '/app.js', remoteAddress: '127.0.0.1' });
      expect(res.statusCode).toBe(200);
    }
    await app.close();
  });

  async function cookieFor(app: Awaited<ReturnType<typeof createServer>>): Promise<string> {
    const res = await login(app, '198.51.100.9');
    const raw = res.headers['set-cookie'];
    const header = Array.isArray(raw) ? raw[0] : raw;
    return (header ?? '').split(';')[0] ?? '';
  }

  it('keys per client IP via X-Forwarded-For from a trusted proxy', async () => {
    const app = await build();
    const cookie = await cookieFor(app);
    const hit = (xff: string) =>
      app.inject({
        method: 'GET',
        url: '/api/features',
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': xff, cookie },
      });
    for (let i = 0; i < 100; i++) expect((await hit('203.0.113.1')).statusCode).toBe(200);
    expect((await hit('203.0.113.1')).statusCode).toBe(429);
    expect((await hit('203.0.113.2')).statusCode).toBe(200);
    await app.close();
  });

  it('keys hooks separately from dashboard API', async () => {
    const app = await build();
    const cookie = await cookieFor(app);
    const api = () =>
      app.inject({ method: 'GET', url: '/api/features', remoteAddress: '127.0.0.1', headers: { cookie } });
    for (let i = 0; i < 100; i++) await api();
    expect((await api()).statusCode).toBe(429);
    const hook = await app.inject({ method: 'POST', url: '/hooks/pre-tool-use', remoteAddress: '127.0.0.1', payload: {} });
    expect(hook.statusCode).not.toBe(429);
    await app.close();
  });

  const hookHit = (app: Awaited<ReturnType<typeof createServer>>, token?: string) =>
    app.inject({
      method: 'POST',
      url: '/hooks/pre-tool-use',
      remoteAddress: '127.0.0.5',
      headers: token ? { 'x-hook-token': token } : {},
      payload: {},
    });

  it('gives authenticated hook calls their own larger bucket', async () => {
    vi.stubEnv('CHQ_HOOK_RATE_LIMIT', '150');
    const app = await build();
    for (let i = 0; i < 150; i++) expect((await hookHit(app, 'hook-token')).statusCode).not.toBe(429);
    expect((await hookHit(app, 'hook-token')).statusCode).toBe(429);
    await app.close();
  }, 20000);

  it('keeps hook calls without a valid token at 100/min, apart from authenticated ones', async () => {
    const app = await build();
    for (let i = 0; i < 100; i++) expect((await hookHit(app, 'wrong')).statusCode).not.toBe(429);
    expect((await hookHit(app, 'wrong')).statusCode).toBe(429);
    expect((await hookHit(app)).statusCode).toBe(429);
    expect((await hookHit(app, 'hook-token')).statusCode).not.toBe(429);
    await app.close();
  }, 20000);
});
