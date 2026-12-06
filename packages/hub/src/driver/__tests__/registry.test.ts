import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_PROJECTS_PATH,
  ProjectsConfigError,
  createProjectRegistry,
  loadProjects,
  parseProjects,
  resolveProjectsPath,
} from '../registry.js';

const VALID = `# top comment
projects:
  - id: alpha
    machine: m1
    path: /srv/alpha
    priority: 5 # keep me
  - id: beta
    machine: m1
    path: /srv/beta
    priority: 1
    enabled: false
    requires: [gpu]
    steering:
      - flag: --by
        value: fewest
`;

describe('registry', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'chq-registry-'));
    file = join(dir, 'projects.yaml');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe('resolveProjectsPath', () => {
    it('uses CHQ_DRIVER_PROJECTS when set', () => {
      expect(resolveProjectsPath({ CHQ_DRIVER_PROJECTS: '/x/p.yaml' })).toBe('/x/p.yaml');
    });
    it('falls back to the default resolved against cwd', () => {
      expect(resolveProjectsPath({})).toBe(resolve(DEFAULT_PROJECTS_PATH));
      expect(resolveProjectsPath({ CHQ_DRIVER_PROJECTS: '' })).toBe(resolve(DEFAULT_PROJECTS_PATH));
    });
  });

  describe('loadProjects', () => {
    it('loads a valid file with defaults applied', () => {
      writeFileSync(file, VALID);
      const projects = loadProjects(file);
      expect(projects).toHaveLength(2);
      expect(projects[0]).toEqual({
        id: 'alpha',
        machine: 'm1',
        path: '/srv/alpha',
        priority: 5,
        enabled: true,
        requires: [],
        steering: [],
      });
      expect(projects[1]?.steering).toEqual([{ flag: '--by', value: 'fewest' }]);
    });

    it('returns no projects for a missing file', () => {
      expect(loadProjects(join(dir, 'nope.yaml'))).toEqual([]);
    });

    it('returns no projects for an empty file or an empty list', () => {
      writeFileSync(file, '');
      expect(loadProjects(file)).toEqual([]);
      writeFileSync(file, 'projects:\n');
      expect(loadProjects(file)).toEqual([]);
    });

    it('rejects duplicate ids naming the id', () => {
      writeFileSync(
        file,
        'projects:\n  - {id: a, machine: m, path: /x, priority: 1}\n  - {id: a, machine: m, path: /y, priority: 1}\n',
      );
      expect(() => loadProjects(file)).toThrow(/duplicate.*"a"/i);
    });

    it('rejects duplicate machine+path including a trailing slash variant', () => {
      writeFileSync(
        file,
        'projects:\n  - {id: a, machine: m, path: /x/y, priority: 1}\n  - {id: b, machine: m, path: /x/y/, priority: 1}\n',
      );
      const err = (() => {
        try {
          loadProjects(file);
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(ProjectsConfigError);
      expect((err as Error).message).toMatch(/"a".*"b"|"b".*"a"/);
      expect((err as Error).message).toContain('m');
      expect((err as Error).message).toContain('/x/y');
    });

    it('allows the same path on different machines', () => {
      writeFileSync(
        file,
        'projects:\n  - {id: a, machine: m1, path: /x, priority: 1}\n  - {id: b, machine: m2, path: /x, priority: 1}\n',
      );
      expect(loadProjects(file)).toHaveLength(2);
    });

    it('rejects a relative path, naming the file and the field', () => {
      writeFileSync(file, 'projects:\n  - {id: a, machine: m, path: rel/x, priority: 1}\n');
      expect(() => loadProjects(file)).toThrow(/projects\.json|projects\.yaml/);
      expect(() => loadProjects(file)).toThrow(/projects\[0\]\.path/);
    });

    it('rejects a bad steering flag with its path', () => {
      writeFileSync(
        file,
        'projects:\n  - id: a\n    machine: m\n    path: /x\n    priority: 1\n    steering:\n      - {flag: --only, value: x}\n',
      );
      expect(() => loadProjects(file)).toThrow(/projects\[0\]\.steering\[0\]/);
    });

    it('rejects invalid YAML syntax', () => {
      writeFileSync(file, 'projects: [\n  - a: : :\n');
      expect(() => loadProjects(file)).toThrow(ProjectsConfigError);
    });

    it('rejects a misspelled key', () => {
      writeFileSync(file, 'projects:\n  - {id: a, machine: m, path: /x, priorty: 1}\n');
      expect(() => loadProjects(file)).toThrow(ProjectsConfigError);
    });

    it('wraps other read errors', () => {
      // a directory cannot be read as a file (EISDIR)
      expect(() => loadProjects(dir)).toThrow(ProjectsConfigError);
    });
  });

  describe('parseProjects', () => {
    it('is pure and names the source in errors', () => {
      expect(() => parseProjects('projects: 3', 'src.yaml')).toThrow(/src\.yaml/);
    });
  });

  it('loads config/projects.example.yaml', () => {
    const example = resolve(__dirname, '../../../../../config/projects.example.yaml');
    const projects = loadProjects(example);
    expect(projects.length).toBeGreaterThanOrEqual(2);
  });

  describe('createProjectRegistry', () => {
    it('lists and gets projects', () => {
      writeFileSync(file, VALID);
      const reg = createProjectRegistry(file);
      expect(reg.list().map((p) => p.id)).toEqual(['alpha', 'beta']);
      expect(reg.get('beta')?.enabled).toBe(false);
      expect(reg.get('zzz')).toBeUndefined();
    });

    it('throws at creation on an invalid file', () => {
      writeFileSync(file, 'projects: nope');
      expect(() => createProjectRegistry(file)).toThrow(ProjectsConfigError);
    });

    it('update changes priority, keeps comments, leaves no temp file', () => {
      writeFileSync(file, VALID);
      const reg = createProjectRegistry(file);
      const res = reg.update('alpha', { priority: 9 });
      expect(res).toEqual({
        ok: true,
        project: expect.objectContaining({ id: 'alpha', priority: 9 }),
      });
      expect(reg.get('alpha')?.priority).toBe(9);
      const text = readFileSync(file, 'utf8');
      expect(text).toContain('# top comment');
      expect(text).toContain('# keep me');
      expect(loadProjects(file)[0]?.priority).toBe(9);
      expect(readdirSync(dir)).toEqual(['projects.yaml']);
    });

    it('update adds enabled when absent and only touches patched keys', () => {
      writeFileSync(file, VALID);
      const reg = createProjectRegistry(file);
      reg.update('alpha', { enabled: false });
      const alpha = loadProjects(file)[0];
      expect(alpha?.enabled).toBe(false);
      expect(alpha?.priority).toBe(5);
      expect(loadProjects(file)[1]).toEqual(reg.get('beta'));
    });

    it('update returns not_found for an unknown id and writes nothing', () => {
      writeFileSync(file, VALID);
      const reg = createProjectRegistry(file);
      expect(reg.update('zzz', { priority: 1 })).toEqual({ ok: false, error: 'not_found' });
      expect(readFileSync(file, 'utf8')).toBe(VALID);
    });

    it('update picks up a hand edit made since startup', () => {
      writeFileSync(file, VALID);
      const reg = createProjectRegistry(file);
      writeFileSync(file, VALID.replace('# top comment', '# edited by hand'));
      reg.update('alpha', { priority: 2 });
      expect(readFileSync(file, 'utf8')).toContain('# edited by hand');
    });

    it('update throws and leaves the file unchanged when the file became invalid', () => {
      writeFileSync(file, VALID);
      const reg = createProjectRegistry(file);
      const broken = VALID.replace('path: /srv/beta', 'path: relative');
      writeFileSync(file, broken);
      expect(() => reg.update('alpha', { priority: 2 })).toThrow(ProjectsConfigError);
      expect(readFileSync(file, 'utf8')).toBe(broken);
      expect(reg.get('alpha')?.priority).toBe(5);
    });

    it('update cleans up the temp file when the write fails', () => {
      writeFileSync(file, VALID);
      const reg = createProjectRegistry(file);
      chmodSync(dir, 0o500);
      try {
        expect(() => reg.update('alpha', { priority: 2 })).toThrow();
      } finally {
        chmodSync(dir, 0o700);
      }
      expect(readdirSync(dir)).toEqual(['projects.yaml']);
      expect(readFileSync(file, 'utf8')).toBe(VALID);
    });
  });
});
