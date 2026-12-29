import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GitDiff, GitLog, GitStatus, GitWriteResult } from '@acc/contracts';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createContext, handle } from '../src/handlers.js';

let base: string;
let repo: string;
let remote: string;

/** Git as the test itself runs it (not through the agent). */
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function newRepo() {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-agent-git-'));
  repo = path.join(base, 'app');
  remote = path.join(base, 'remote.git');
  await mkdir(path.join(repo, 'src'), { recursive: true });
  git(base, 'init', '-q', '-b', 'main', repo);
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  for (const [k, v] of [
    ['user.name', 'Test Owner'],
    ['user.email', 'owner@example.test'],
    ['commit.gpgsign', 'false'],
  ] as const) {
    git(repo, 'config', k, v);
  }
  await writeFile(path.join(repo, 'README.md'), '# App\n');
  await writeFile(path.join(repo, 'src', 'main.ts'), 'export const a = 1;\n');
  await writeFile(path.join(repo, 'old-name.txt'), 'rename me\n');
  await writeFile(path.join(repo, 'gone.txt'), 'delete me\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'First commit');
}

beforeEach(newRepo);
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

const ctx = (gitWrite = false, root = repo) =>
  createContext([{ name: 'app', path: root, ...(gitWrite ? { gitWrite } : {}) }]);
const target = { root: 'app', path: '' };
const status = async (c = ctx()) => (await handle(c, 'git.status', target)) as GitStatus;

async function makeChanges() {
  await writeFile(path.join(repo, 'README.md'), '# App\n\nNow with docs.\n');
  await writeFile(path.join(repo, 'src', 'new file.ts'), 'export const b = 2;\n');
  await writeFile(path.join(repo, '.env'), 'SECRET=never-shown\n');
  await rm(path.join(repo, 'gone.txt'));
  git(repo, 'mv', 'old-name.txt', 'new-name.txt');
}

describe('git reads', () => {
  it('reports branch, commit and changed files, without excluded files', async () => {
    await makeChanges();
    const s = await status();
    expect(s).toMatchObject({
      name: 'app',
      branch: 'main',
      upstream: null,
      ahead: 0,
      behind: 0,
      branches: ['main'],
      truncated: false,
      writable: false,
    });
    expect(s.head).toBe(git(repo, 'rev-parse', 'HEAD'));
    const byPath = Object.fromEntries(s.files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual([
      'README.md',
      'gone.txt',
      'new-name.txt',
      'src/new file.ts',
    ]);
    expect(byPath['README.md']).toMatchObject({ kind: 'modified', index: '.', worktree: 'M' });
    expect(byPath['gone.txt']).toMatchObject({ kind: 'deleted', blob: null });
    expect(byPath['new-name.txt']).toMatchObject({ kind: 'renamed', origPath: 'old-name.txt' });
    expect(byPath['src/new file.ts']).toMatchObject({ kind: 'untracked', index: '?' });
    expect(byPath['README.md']?.blob).toBe(git(repo, 'hash-object', 'README.md'));
  });

  it('refuses a folder that is only part of a larger repository', async () => {
    await expect(
      handle(ctx(false, path.join(repo, 'src')), 'git.status', target),
    ).rejects.toMatchObject({ code: 'outside_root' });
    await expect(handle(ctx(false, base), 'git.status', target)).rejects.toMatchObject({
      code: 'not_a_repository',
    });
  });

  it('shows history, commits and diffs', async () => {
    await writeFile(path.join(repo, 'README.md'), '# App\n\nSecond.\n');
    git(repo, 'commit', '-q', '-am', 'Second commit');
    const log = (await handle(ctx(), 'git.log', { ...target, limit: 1 })) as GitLog;
    expect(log.more).toBe(true);
    expect(log.commits[0]).toMatchObject({ subject: 'Second commit', author: 'Test Owner' });
    const id = log.commits[0]?.id ?? '';

    const detail = await handle(ctx(), 'git.show', { ...target, commit: id.slice(0, 8) });
    expect(detail).toMatchObject({ id, files: [{ path: 'README.md', status: 'M' }] });

    const first = (await handle(ctx(), 'git.log', { ...target, skip: 1 })) as GitLog;
    const root = await handle(ctx(), 'git.show', { ...target, commit: first.commits[0]?.id });
    expect((root as { files: unknown[] }).files).toHaveLength(4);

    const commitDiff = (await handle(ctx(), 'git.diff', {
      ...target,
      file: 'README.md',
      commit: id,
    })) as GitDiff;
    expect(commitDiff.patch).toContain('+Second.');

    await writeFile(path.join(repo, 'README.md'), '# App\n\nThird.\n');
    const work = (await handle(ctx(), 'git.diff', { ...target, file: 'README.md' })) as GitDiff;
    expect(work.patch).toContain('-Second.');
    expect(work.patch).toContain('+Third.');

    await writeFile(path.join(repo, 'notes.txt'), 'one\ntwo\n');
    const untracked = (await handle(ctx(), 'git.diff', {
      ...target,
      file: 'notes.txt',
    })) as GitDiff;
    expect(untracked.patch).toBe('--- /dev/null\n+++ b/notes.txt\n@@ -0,0 +1,2 @@\n+one\n+two');
  });

  it('never shows excluded files or paths outside the repository', async () => {
    await writeFile(path.join(repo, '.env'), 'SECRET=1\n');
    for (const file of ['.env', 'config/.env.local', 'keys/deploy.pem']) {
      await expect(handle(ctx(), 'git.diff', { ...target, file })).rejects.toMatchObject({
        code: 'excluded',
      });
    }
    await expect(handle(ctx(), 'git.diff', { ...target, file: '../x' })).rejects.toMatchObject({
      code: 'outside_root',
    });
    await expect(
      handle(ctx(), 'git.diff', { ...target, file: '/etc/passwd' }),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('reports an empty repository', async () => {
    const empty = path.join(base, 'empty');
    git(base, 'init', '-q', '-b', 'main', empty);
    const s = (await handle(ctx(false, empty), 'git.status', target)) as GitStatus;
    expect(s).toMatchObject({ head: null, branch: 'main', files: [] });
    expect(await handle(ctx(false, empty), 'git.log', target)).toEqual({
      commits: [],
      more: false,
    });
  });
});

describe('git writes', () => {
  it('are refused unless the folder allows them', async () => {
    const s = await status();
    for (const [method, params] of [
      [
        'git.commit',
        { message: 'x', files: [{ path: 'README.md', blob: null }], expectedHead: s.head },
      ],
      ['git.switch', { branch: 'feature', create: true }],
      ['git.pull', {}],
      ['git.push', { branch: 'main', expectedHead: s.head }],
    ] as const) {
      await expect(handle(ctx(), method, { ...target, ...params })).rejects.toMatchObject({
        code: 'not_allowed',
      });
    }
  });

  it('commits exactly the reviewed files, and nothing else', async () => {
    await makeChanges();
    const s = await status(ctx(true));
    expect(s.writable).toBe(true);
    const pick = (p: string) => s.files.find((f) => f.path === p);
    const files = ['README.md', 'gone.txt', 'src/new file.ts'].map((p) => ({
      path: p,
      blob: pick(p)?.blob ?? null,
    }));
    const result = (await handle(ctx(true), 'git.commit', {
      ...target,
      message: 'Update docs\n\nAnd add a file.',
      files,
      expectedHead: s.head,
    })) as GitWriteResult;
    expect(result.branch).toBe('main');
    expect(result.head).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(git(repo, 'log', '-1', '--format=%s%n%b')).toBe('Update docs\nAnd add a file.');
    expect(git(repo, 'show', '--name-status', '--format=', 'HEAD').split('\n').sort()).toEqual([
      'A\tsrc/new file.ts',
      'D\tgone.txt',
      'M\tREADME.md',
    ]);
    // The staged rename was not selected and stays uncommitted; .env is untouched.
    const after = await status(ctx(true));
    expect(after.files.map((f) => f.path)).toEqual(['new-name.txt']);
    expect(git(repo, 'status', '--porcelain', '--', '.env')).toBe('?? .env');
  });

  it('refuses a commit when files or HEAD changed after review', async () => {
    await makeChanges();
    const s = await status(ctx(true));
    const readme = { path: 'README.md', blob: s.files.find((f) => f.path === 'README.md')?.blob };
    await writeFile(path.join(repo, 'README.md'), 'edited after review\n');
    await expect(
      handle(ctx(true), 'git.commit', {
        ...target,
        message: 'x',
        files: [readme],
        expectedHead: s.head,
      }),
    ).rejects.toMatchObject({ code: 'stale', message: 'README.md changed since you reviewed it' });

    const fresh = await status(ctx(true));
    git(repo, 'commit', '-q', '-m', 'Someone else', '--', 'new-name.txt', 'old-name.txt');
    await expect(
      handle(ctx(true), 'git.commit', {
        ...target,
        message: 'x',
        files: [{ path: 'README.md', blob: fresh.files.find((f) => f.path === 'README.md')?.blob }],
        expectedHead: fresh.head,
      }),
    ).rejects.toMatchObject({ code: 'stale' });
    await expect(
      handle(ctx(true), 'git.commit', {
        ...target,
        message: 'x',
        files: [{ path: '.env', blob: null }],
        expectedHead: fresh.head,
      }),
    ).rejects.toMatchObject({ code: 'excluded' });
  });

  it('does not run the repository hooks', async () => {
    const marker = path.join(base, 'hook-ran');
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
    await chmod(hook, 0o755);
    await writeFile(path.join(repo, 'README.md'), 'changed\n');
    const s = await status(ctx(true));
    await handle(ctx(true), 'git.commit', {
      ...target,
      message: 'Hooks stay off',
      files: [{ path: 'README.md', blob: s.files[0]?.blob }],
      expectedHead: s.head,
    });
    expect(existsSync(marker)).toBe(false);
  });

  it('creates and switches branches, and checks branch names', async () => {
    const created = (await handle(ctx(true), 'git.switch', {
      ...target,
      branch: 'feature/login',
      create: true,
    })) as GitWriteResult;
    expect(created.branch).toBe('feature/login');
    await handle(ctx(true), 'git.switch', { ...target, branch: 'main' });
    expect(git(repo, 'branch', '--show-current')).toBe('main');
    for (const branch of ['-x', 'bad..name', 'a b']) {
      await expect(
        handle(ctx(true), 'git.switch', { ...target, branch, create: true }),
      ).rejects.toMatchObject({ code: 'bad_request' });
    }
    await expect(
      handle(ctx(true), 'git.switch', { ...target, branch: 'missing' }),
    ).rejects.toMatchObject({ code: 'git_failed' });
  });

  it('pushes without force and pulls fast-forward only', async () => {
    git(repo, 'remote', 'add', 'origin', remote);
    const s = await status(ctx(true));
    const pushed = (await handle(ctx(true), 'git.push', {
      ...target,
      branch: 'main',
      expectedHead: s.head,
    })) as GitWriteResult;
    expect(pushed.head).toBe(git(remote, 'rev-parse', 'main'));
    expect((await status(ctx(true))).upstream).toBe('origin/main');

    // Someone else pushes a commit; pull brings it in.
    const other = path.join(base, 'other');
    git(base, 'clone', '-q', remote, other);
    await writeFile(path.join(other, 'other.txt'), 'from elsewhere\n');
    git(other, 'add', 'other.txt');
    git(
      other,
      '-c',
      'user.name=Other',
      '-c',
      'user.email=o@example.test',
      'commit',
      '-q',
      '-m',
      'Other',
    );
    git(other, 'push', '-q');
    expect((await handle(ctx(true), 'git.pull', target)) as GitWriteResult).toMatchObject({
      head: git(other, 'rev-parse', 'HEAD'),
    });

    // A push is refused when HEAD moved after review, and a diverged push is never forced.
    await expect(
      handle(ctx(true), 'git.push', { ...target, branch: 'main', expectedHead: s.head }),
    ).rejects.toMatchObject({ code: 'stale' });
    git(
      other,
      '-c',
      'user.name=O',
      '-c',
      'user.email=o@example.test',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'Ahead',
    );
    git(other, 'push', '-q');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'Local');
    const local = await status(ctx(true));
    await expect(
      handle(ctx(true), 'git.push', { ...target, branch: 'main', expectedHead: local.head }),
    ).rejects.toMatchObject({ code: 'git_failed' });
    expect(git(remote, 'rev-parse', 'main')).toBe(git(other, 'rev-parse', 'HEAD'));
    await expect(handle(ctx(true), 'git.pull', target)).rejects.toMatchObject({
      code: 'git_failed',
    });
  });

  it('keeps file names with spaces and renames intact', async () => {
    await rename(path.join(repo, 'src', 'main.ts'), path.join(repo, 'src', 'main entry.ts'));
    const s = await status(ctx(true));
    const files = s.files.map((f) => ({ path: f.path, blob: f.blob }));
    expect(files.map((f) => f.path).sort()).toEqual(['src/main entry.ts', 'src/main.ts']);
    await handle(ctx(true), 'git.commit', {
      ...target,
      message: 'Rename',
      files,
      expectedHead: s.head,
    });
    expect((await status(ctx(true))).files).toEqual([]);
  });
});
