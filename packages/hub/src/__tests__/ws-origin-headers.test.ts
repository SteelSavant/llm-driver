import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hubConfigSchema } from '@chq/shared';
import { createServer, isOriginAllowed, parseAllowedOrigins } from '../server.js';

describe('isOriginAllowed', () => {
  it('allows missing origin, same host, and allowlisted origins only', () => {
    expect(isOriginAllowed(undefined, 'hub:7700', [])).toBe(true);
    expect(isOriginAllowed('http://hub:7700', 'hub:7700', [])).toBe(true);
    expect(isOriginAllowed('https://evil.example', 'hub:7700', [])).toBe(false);
    expect(isOriginAllowed('https://ok.example', 'hub:7700', ['https://ok.example'])).toBe(true);
    expect(isOriginAllowed('not a url', 'hub:7700', [])).toBe(false);
  });
  it('parses the allowlist', () => {
    expect(parseAllowedOrigins(' https://a.example/ , ,https://b.example')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });
});

describe('/ws/dashboard origin check and security headers', () => {
  let dir = '';
  afterEach(() => {
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function build(): ReturnType<typeof createServer> {
    vi.stubEnv('CHQ_INSECURE_DEV', '1');
    vi.stubEnv('CHQ_DASHBOARD_TOKEN', '');
    vi.stubEnv('CHQ_AGENT_TOKEN', '');
    vi.stubEnv('CHQ_ALLOWED_ORIGINS', 'https://allowed.example');
    dir = mkdtempSync(path.join(tmpdir(), 'chq-wsorigin-'));
    const staticDir = path.join(dir, 'static');
    mkdirSync(staticDir);
    writeFileSync(path.join(staticDir, 'index.html'), '<html></html>');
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

  async function connect(
    app: Awaited<ReturnType<typeof createServer>>,
    headers: Record<string, string>,
  ): Promise<{ ws: WebSocket; code: Promise<number> }> {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/dashboard`, { headers } as unknown as string[]);
    const code = new Promise<number>((resolve) => ws.addEventListener('close', (e) => resolve(e.code), { once: true }));
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('ws error')), { once: true });
    });
    return { ws, code };
  }

  it('closes 4403 for a foreign Origin', async () => {
    const app = await build();
    const { code } = await connect(app, { origin: 'https://evil.example' });
    expect(await code).toBe(4403);
    await app.close();
  });

  it.each([
    ['same-host origin', (port: string) => ({ origin: `http://127.0.0.1:${port}` })],
    ['allowlisted origin', () => ({ origin: 'https://allowed.example' })],
    ['missing origin', () => ({})],
  ])('accepts %s', async (_name, mk) => {
    const app = await build();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? String(addr.port) : '0';
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/dashboard`, { headers: mk(port) } as unknown as string[]);
    const closed = vi.fn();
    ws.addEventListener('close', closed);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('ws error')), { once: true });
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(closed).not.toHaveBeenCalled();
    ws.close();
    await app.close();
  });

  it('sets security headers', async () => {
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(String(res.headers['content-security-policy'])).toContain("default-src 'self'");
    expect(String(res.headers['content-security-policy'])).toContain("style-src 'self' 'unsafe-inline'");
    await app.close();
  });
});
