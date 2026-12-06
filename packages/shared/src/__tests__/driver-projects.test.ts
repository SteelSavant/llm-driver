import { describe, it, expect } from 'vitest';
import {
  projectConfigSchema,
  projectsFileSchema,
  projectPatchSchema,
  steeringFilterSchema,
} from '../driver-projects.js';

const base = { id: 'proj-a', machine: 'sandbox1', path: '/home/u/a', priority: 3 };

describe('projectConfigSchema', () => {
  it('applies defaults for enabled, requires and steering', () => {
    expect(projectConfigSchema.parse(base)).toEqual({
      ...base,
      enabled: true,
      requires: [],
      steering: [],
    });
  });

  it('rejects a bad slug', () => {
    expect(projectConfigSchema.safeParse({ ...base, id: 'Proj A' }).success).toBe(false);
    expect(projectConfigSchema.safeParse({ ...base, id: '-a' }).success).toBe(false);
  });

  it('rejects a relative path', () => {
    expect(projectConfigSchema.safeParse({ ...base, path: 'a/b' }).success).toBe(false);
  });

  it('rejects unknown keys', () => {
    expect(projectConfigSchema.safeParse({ ...base, priorty: 1 }).success).toBe(false);
  });

  it('rejects a non-integer priority', () => {
    expect(projectConfigSchema.safeParse({ ...base, priority: 1.5 }).success).toBe(false);
  });
});

describe('steeringFilterSchema', () => {
  it.each(['--include', '--exclude'] as const)('accepts %s with a token value', (flag) => {
    expect(steeringFilterSchema.safeParse({ flag, value: 'PLEX-' }).success).toBe(true);
  });

  it('accepts --by with each allowed value', () => {
    for (const value of ['number', 'fewest', 'most']) {
      expect(steeringFilterSchema.safeParse({ flag: '--by', value }).success).toBe(true);
    }
  });

  it('rejects an unknown flag', () => {
    expect(steeringFilterSchema.safeParse({ flag: '--only', value: 'x' }).success).toBe(false);
  });

  it('rejects a bad --by value', () => {
    expect(steeringFilterSchema.safeParse({ flag: '--by', value: 'random' }).success).toBe(false);
  });

  it('rejects include values with a space or shell characters', () => {
    expect(steeringFilterSchema.safeParse({ flag: '--include', value: 'a b' }).success).toBe(false);
    expect(steeringFilterSchema.safeParse({ flag: '--exclude', value: 'a;b' }).success).toBe(false);
  });
});

describe('projectsFileSchema', () => {
  it('defaults to no projects and rejects unknown top-level keys', () => {
    expect(projectsFileSchema.parse({})).toEqual({ projects: [] });
    expect(projectsFileSchema.safeParse({ projectz: [] }).success).toBe(false);
  });
});

describe('projectPatchSchema', () => {
  it('accepts priority, enabled, or both', () => {
    expect(projectPatchSchema.safeParse({ priority: 2 }).success).toBe(true);
    expect(projectPatchSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(projectPatchSchema.safeParse({ priority: 2, enabled: true }).success).toBe(true);
  });

  it('rejects empty, other fields and non-integer priority', () => {
    expect(projectPatchSchema.safeParse({}).success).toBe(false);
    expect(projectPatchSchema.safeParse({ path: '/x' }).success).toBe(false);
    expect(projectPatchSchema.safeParse({ priority: 1, id: 'x' }).success).toBe(false);
    expect(projectPatchSchema.safeParse({ priority: 1.5 }).success).toBe(false);
  });
});
