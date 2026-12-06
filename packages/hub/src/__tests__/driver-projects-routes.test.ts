import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerAuth, signSession } from '../auth.js';
import { driverProjectRoutes } from '../routes/driver-projects.js';
import { createProjectRegistry, loadProjects } from '../driver/registry.js';

const SECRET = 'test-secret';
const YAML_TEXT = `# my projects
projects:
  - id: alpha
    machine: m1
    path: /srv/alpha
    priority: 5 # important
  - id: beta
    machine: m1
    path: /srv/beta
    priority: 1
`;

describe('driver project routes', () => {
  let app: FastifyInstance;
  let dir: string;
  let file: string;
  let cookie: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'chq-routes-'));
    file = join(dir, 'projects.yaml');
    writeFileSync(file, YAML_TEXT);
    app = Fastify();
    await registerAuth(app, { dashboardToken: 'tok', sessionSecret: SECRET });
    await driverProjectRoutes(app, createProjectRegistry(file));
    await app.ready();
    cookie = `chq_session=${signSession(SECRET, Date.now() + 100000)}`;
  });

  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const patch = (id: string, body: unknown, withCookie = true) =>
    app.inject({
      method: 'PATCH',
      url: `/api/driver/projects/${id}`,
      payload: body as object,
      headers: withCookie ? { cookie } : {},
    });

  it('GET lists projects with defaults applied', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/driver/projects',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().projects).toEqual([
      {
        id: 'alpha',
        machine: 'm1',
        path: '/srv/alpha',
        priority: 5,
        enabled: true,
        requires: [],
        steering: [],
      },
      {
        id: 'beta',
        machine: 'm1',
        path: '/srv/beta',
        priority: 1,
        enabled: true,
        requires: [],
        steering: [],
      },
    ]);
  });

  it('PATCH priority persists to disk and keeps comments', async () => {
    const res = await patch('alpha', { priority: 42 });
    expect(res.statusCode).toBe(200);
    expect(res.json().project).toMatchObject({ id: 'alpha', priority: 42 });
    expect(loadProjects(file)[0]?.priority).toBe(42);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# my projects');
    expect(text).toContain('# important');
    const list = await app.inject({
      method: 'GET',
      url: '/api/driver/projects',
      headers: { cookie },
    });
    expect(list.json().projects[0].priority).toBe(42);
  });

  it('PATCH enabled persists', async () => {
    const res = await patch('beta', { enabled: false });
    expect(res.statusCode).toBe(200);
    expect(loadProjects(file)[1]?.enabled).toBe(false);
  });

  it.each([
    ['path', { path: '/etc' }],
    ['machine', { machine: 'x' }],
    ['id', { id: 'zed' }],
    ['requires', { requires: ['gpu'] }],
    ['steering', { steering: [] }],
    ['priority plus another field', { priority: 1, path: '/etc' }],
  ])('PATCH with %s is 400 and leaves the file unchanged', async (_name, body) => {
    const res = await patch('alpha', body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toEqual(expect.any(String));
    expect(readFileSync(file, 'utf8')).toBe(YAML_TEXT);
  });

  it('PATCH with an empty body is 400', async () => {
    expect((await patch('alpha', {})).statusCode).toBe(400);
    expect(readFileSync(file, 'utf8')).toBe(YAML_TEXT);
  });

  it('PATCH unknown id is 404', async () => {
    expect((await patch('nope', { priority: 1 })).statusCode).toBe(404);
  });

  it('PATCH is 500 and writes nothing when the file became invalid', async () => {
    const broken = YAML_TEXT.replace('/srv/beta', 'relative');
    writeFileSync(file, broken);
    const res = await patch('alpha', { priority: 2 });
    expect(res.statusCode).toBe(500);
    expect(readFileSync(file, 'utf8')).toBe(broken);
  });

  it('401 without a session cookie', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/driver/projects' })).statusCode).toBe(401);
    expect((await patch('alpha', { priority: 1 }, false)).statusCode).toBe(401);
  });
});
