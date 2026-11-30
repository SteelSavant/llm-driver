import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pino from 'pino';
import { getDiffSummary } from './git-ops.js';

const log = pino({ name: 'session-facts' });
const execFileAsync = promisify(execFile);

export interface StartFacts {
  branch: string | null;
  headSha: string | null;
}

export interface EndDiff {
  filesChanged: number;
  insertions: number;
  deletions: number;
}

async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf-8', timeout: 10000 });
    const out = stdout.trim();
    return out === '' ? null : out;
  } catch (err) {
    log.debug({ cwd, args, err }, 'git command failed');
    return null;
  }
}

/** Current branch (null when detached) and HEAD sha (null outside a repo). Never throws. */
async function insideWorkTree(cwd: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])) === 'true';
}

export async function readStartFacts(cwd: string): Promise<StartFacts> {
  if (!(await insideWorkTree(cwd))) return { branch: null, headSha: null };
  const [branch, headSha] = await Promise.all([
    git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']),
    git(cwd, ['rev-parse', 'HEAD']),
  ]);
  return { branch, headSha };
}

/** Committed + uncommitted tracked changes since startSha; null outside a repo or without startSha. Never throws. */
export async function readEndDiff(cwd: string, startSha: string | null | undefined): Promise<EndDiff | null> {
  if (!startSha || !(await insideWorkTree(cwd))) return null;
  try {
    return getDiffSummary(cwd, startSha);
  } catch (err) {
    log.debug({ cwd, err }, 'diff summary failed');
    return null;
  }
}
