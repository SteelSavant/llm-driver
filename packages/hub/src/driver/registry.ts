import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isMap, isSeq, parseDocument, parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { projectsFileSchema, type ProjectConfig, type ProjectPatch } from '@chq/shared';

export const DEFAULT_PROJECTS_PATH = 'config/projects.yaml';

/** `CHQ_DRIVER_PROJECTS` when set, else `config/projects.yaml`, resolved against cwd. */
export function resolveProjectsPath(env: NodeJS.ProcessEnv): string {
  const fromEnv = env.CHQ_DRIVER_PROJECTS;
  return resolve(fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_PROJECTS_PATH);
}

export class ProjectsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectsConfigError';
  }
}

function stripTrailingSlashes(p: string): string {
  const stripped = p.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.reduce<string>(
        (acc, seg) =>
          typeof seg === 'number' ? `${acc}[${seg}]` : acc ? `${acc}.${String(seg)}` : String(seg),
        '',
      );
      return `${path || '(root)'}: ${issue.message}`;
    })
    .join('; ');
}

/** Parse and validate YAML text. Pure: no filesystem access. */
export function parseProjects(text: string, source: string): ProjectConfig[] {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new ProjectsConfigError(
      `${source}: invalid YAML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  // An empty file parses to null and a bare `projects:` to { projects: null }: no projects.
  if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).projects === null) {
    raw = { ...raw, projects: [] };
  }
  const result = projectsFileSchema.safeParse(raw ?? {});
  if (!result.success) {
    throw new ProjectsConfigError(`${source}: ${formatIssues(result.error)}`);
  }
  const projects = result.data.projects;

  const ids = new Set<string>();
  const places = new Map<string, string>();
  for (const p of projects) {
    if (ids.has(p.id)) {
      throw new ProjectsConfigError(`${source}: duplicate project id "${p.id}"`);
    }
    ids.add(p.id);
    const key = `${p.machine}\0${stripTrailingSlashes(p.path)}`;
    const other = places.get(key);
    if (other !== undefined) {
      throw new ProjectsConfigError(
        `${source}: projects "${other}" and "${p.id}" share machine "${p.machine}" and path "${stripTrailingSlashes(p.path)}"`,
      );
    }
    places.set(key, p.id);
  }
  return projects;
}

/** Read the file. A missing file means no projects; other read errors and invalid content throw. */
export function loadProjects(filePath: string): ProjectConfig[] {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new ProjectsConfigError(
      `${filePath}: cannot read file: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return parseProjects(text, filePath);
}

export type UpdateProjectResult =
  | { ok: true; project: ProjectConfig }
  | { ok: false; error: 'not_found' };

export interface ProjectRegistry {
  list(): ProjectConfig[];
  get(id: string): ProjectConfig | undefined;
  /** Throws ProjectsConfigError if the on-disk file is now invalid; nothing is written then. */
  update(id: string, patch: ProjectPatch): UpdateProjectResult;
}

export function createProjectRegistry(filePath: string): ProjectRegistry {
  let projects = loadProjects(filePath);

  function update(id: string, patch: ProjectPatch): UpdateProjectResult {
    let text: string;
    try {
      text = readFileSync(filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT')
        return { ok: false, error: 'not_found' };
      throw new ProjectsConfigError(
        `${filePath}: cannot read file: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const doc = parseDocument(text);
    if (doc.errors.length > 0) {
      throw new ProjectsConfigError(
        `${filePath}: invalid YAML: ${doc.errors[0]?.message ?? 'parse error'}`,
      );
    }
    const items = doc.get('projects');
    let node: unknown;
    if (isSeq(items)) {
      node = items.items.find((item) => isMap(item) && item.get('id') === id);
    }
    if (!isMap(node)) return { ok: false, error: 'not_found' };
    if (patch.priority !== undefined) node.set('priority', patch.priority);
    if (patch.enabled !== undefined) node.set('enabled', patch.enabled);

    const out = String(doc);
    const validated = parseProjects(out, filePath);

    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(tmp, out);
      renameSync(tmp, filePath);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        // temp file was never created
      }
      throw err;
    }
    projects = validated;
    const project = validated.find((p) => p.id === id);
    if (!project) return { ok: false, error: 'not_found' };
    return { ok: true, project };
  }

  return {
    list: () => projects.map((p) => ({ ...p })),
    get: (id) => projects.find((p) => p.id === id),
    update,
  };
}
