import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hubConfigSchema, loadConfig, type HubConfig } from '@chq/shared';
import { createServer, resolveFeatures } from '../server.js';

describe('feature flag config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults all features to true', () => {
    const cfg = loadConfig(hubConfigSchema, undefined, 'CHQ_HUB_');
    expect(resolveFeatures(cfg)).toEqual({
      containers: true,
      github: true,
      jobs: true,
      scheduler: true,
    });
  });

  it('flattens CHQ_HUB_FEATURES_* env vars', () => {
    vi.stubEnv('CHQ_HUB_FEATURES_CONTAINERS', 'false');
    vi.stubEnv('CHQ_HUB_FEATURES_SCHEDULER', 'false');
    const cfg = loadConfig(hubConfigSchema, undefined, 'CHQ_HUB_');
    expect(cfg.featuresContainers).toBe(false);
    expect(cfg.featuresScheduler).toBe(false);
    expect(cfg.featuresGithub).toBe(true);
    expect(cfg.featuresJobs).toBe(true);
  });

  it('treats jobs as requiring github', () => {
    const cfg = hubConfigSchema.parse({ featuresGithub: false });
    expect(resolveFeatures(cfg)).toMatchObject({ github: false, jobs: false });
  });
});

describe('server feature gating', () => {
  let dir = '';
  afterEach(() => {
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function build(overrides: Partial<HubConfig>): ReturnType<typeof createServer> {
    vi.stubEnv('CHQ_INSECURE_DEV', '1');
    vi.stubEnv('CHQ_DASHBOARD_TOKEN', '');
    dir = mkdtempSync(path.join(tmpdir(), 'chq-features-'));
    const cfg = hubConfigSchema.parse({
      databasePath: path.join(dir, 'db', 'chq.db'),
      recordingsPath: path.join(dir, 'rec'),
      logLevel: 'fatal',
      ...overrides,
    });
    return createServer(cfg);
  }

  it('containers=false: /api/agents 404, /api/features reports false', async () => {
    const app = await build({ featuresContainers: false });
    const features = await app.inject({ method: 'GET', url: '/api/features' });
    expect(features.statusCode).toBe(200);
    expect(features.json()).toEqual({ containers: false, github: true, jobs: true, scheduler: true });
    const agents = await app.inject({ method: 'GET', url: '/api/agents' });
    expect(agents.statusCode).toBe(404);
    await app.close();
  });
});
