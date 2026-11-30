import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readStartFacts, readEndDiff } from '../session-facts.js';

let repo: string;
let outside: string;
let firstSha: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf-8' }).trim();
}

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'chq-facts-repo-'));
  outside = mkdtempSync(path.join(tmpdir(), 'chq-facts-out-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
  writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
  git('add', '.');
  git('commit', '-qm', 'first');
  firstSha = git('rev-parse', 'HEAD');
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('session facts (real git)', () => {
  it('reads branch and head sha', async () => {
    expect(await readStartFacts(repo)).toEqual({ branch: 'main', headSha: firstSha });
  });

  it('returns nulls outside a repo', async () => {
    expect(await readStartFacts(outside)).toEqual({ branch: null, headSha: null });
    expect(await readEndDiff(outside, firstSha)).toBeNull();
  });

  it('returns null diff without a start sha', async () => {
    expect(await readEndDiff(repo, null)).toBeNull();
    expect(await readEndDiff(repo, undefined)).toBeNull();
  });

  it('counts committed and uncommitted changes since the start sha, binary included', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\nthree\n'); // +2 -1
    git('commit', '-qam', 'second');
    writeFileSync(path.join(repo, 'b.txt'), 'new\n');
    git('add', 'b.txt');
    git('commit', '-qm', 'third'); // +1 -0, new file
    writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\nthree\nfour\n'); // uncommitted +1
    writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([9, 9, 9, 9, 9])); // binary change
    expect(await readEndDiff(repo, firstSha)).toEqual({ filesChanged: 3, insertions: 4, deletions: 1 });
    const sub = path.join(repo, 'pkg', 'inner');
    mkdirSync(sub, { recursive: true });
    expect(await readEndDiff(sub, firstSha)).toEqual({ filesChanged: 3, insertions: 4, deletions: 1 });
    git('checkout', '-q', '--', '.');
  });

  it('works when cwd is a subdirectory of the repo', async () => {
    const sub = path.join(repo, 'pkg', 'inner');
    mkdirSync(sub, { recursive: true });
    expect(await readStartFacts(sub)).toEqual({ branch: 'main', headSha: git('rev-parse', 'HEAD') });
  });

  it('detached HEAD gives null branch and a sha', async () => {
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--detach');
    expect(await readStartFacts(repo)).toEqual({ branch: null, headSha: head });
    git('checkout', '-q', 'main');
  });
});
