import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentTask,
  GitWriteResult,
  TaskResult,
  WorkspaceChanges,
  WorkspaceCreated,
} from '@acc/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentError } from '../src/guard.js';
import { createContext, handle, type HandlerContext } from '../src/handlers.js';

let base: string;
let repo: string;
let worktrees: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-agent-ws-'));
  repo = path.join(base, 'app');
  worktrees = path.join(base, 'agent-data', 'worktrees');
  await mkdir(path.join(repo, 'src'), { recursive: true });
  git(base, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'Test Owner');
  git(repo, 'config', 'user.email', 'owner@example.test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  await writeFile(path.join(repo, 'README.md'), '# App\n');
  await writeFile(path.join(repo, 'src', 'main.ts'), 'export const a = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'First commit');
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const testTask: AgentTask = {
  name: 'check',
  root: 'app',
  cwd: '',
  command: process.execPath,
  args: ['-e', "process.stdout.write(require('fs').readFileSync('README.md','utf8'))"],
  timeoutSec: 30,
};
const ctx = (gitWrite = true): HandlerContext =>
  createContext(
    [{ name: 'app', path: repo, ...(gitWrite ? { gitWrite } : {}) }],
    [],
    [testTask],
    worktrees,
  );

async function create(c = ctx()) {
  const id = randomUUID();
  const created = (await handle(c, 'workspace.create', {
    root: 'app',
    path: '',
    id,
  })) as WorkspaceCreated;
  return { id, created, t: { root: 'app', path: '', id } };
}

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AgentError);
  expect((err as AgentError).code).toBe(code);
}

describe('agent workspaces', () => {
  it('works in a worktree outside the repository and leaves the working copy alone', async () => {
    const c = ctx();
    const { id, created, t } = await create(c);
    expect(created.branch).toMatch(/^acc\/[0-9a-f]{12}$/);
    expect(created.targetBranch).toBe('main');
    expect(created.base).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(existsSync(path.join(worktrees, id, 'README.md'))).toBe(true);

    await handle(c, 'workspace.write', {
      ...t,
      file: 'src/new.ts',
      content: 'export const b = 2;\n',
    });
    await handle(c, 'workspace.edit', {
      ...t,
      file: 'README.md',
      oldText: '# App',
      newText: '# App\n\nBetter docs.',
    });
    await handle(c, 'workspace.delete', { ...t, file: 'src/main.ts' });

    // The owner's working copy and branch did not change.
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('# App\n');

    const read = (await handle(c, 'workspace.read', { ...t, file: 'README.md' })) as {
      content: string;
    };
    expect(read.content).toContain('Better docs.');
    const diff = (await handle(c, 'workspace.diff', t)) as WorkspaceChanges;
    expect(diff.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual([
      'A src/new.ts',
      'D src/main.ts',
      'M README.md',
    ]);
    expect(diff.files.find((f) => f.path === 'README.md')).toMatchObject({ additions: 2 });
    expect(diff.patch).toContain('+Better docs.');
    expect(diff.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses paths outside the worktree, excluded names and links leading out', async () => {
    const c = ctx();
    const { t, id } = await create(c);
    await rejects(
      handle(c, 'workspace.write', { ...t, file: '../x', content: '' }),
      'outside_root',
    );
    await rejects(
      handle(c, 'workspace.write', { ...t, file: '/etc/x', content: '' }),
      'bad_request',
    );
    await rejects(handle(c, 'workspace.write', { ...t, file: '.env', content: '' }), 'excluded');
    await rejects(
      handle(c, 'workspace.write', { ...t, file: '.git/config', content: '' }),
      'excluded',
    );
    await symlink(base, path.join(worktrees, id, 'out'));
    await rejects(
      handle(c, 'workspace.write', { ...t, file: 'out/escape.txt', content: 'x' }),
      'outside_root',
    );
    await rejects(handle(c, 'workspace.read', { ...t, file: 'out/app/README.md' }), 'outside_root');
    expect(existsSync(path.join(base, 'escape.txt'))).toBe(false);
  });

  it('needs Git writes allowed, and a worktree of this repository', async () => {
    await rejects(
      handle(ctx(false), 'workspace.create', { root: 'app', path: '', id: randomUUID() }),
      'not_allowed',
    );
    await rejects(
      handle(ctx(), 'workspace.read', { root: 'app', path: '', id: randomUUID(), file: 'x' }),
      'not_found',
    );
  });

  it('edits need text that occurs exactly once', async () => {
    const c = ctx();
    const { t } = await create(c);
    await handle(c, 'workspace.write', { ...t, file: 'a.txt', content: 'x x' });
    await rejects(
      handle(c, 'workspace.edit', { ...t, file: 'a.txt', oldText: 'x', newText: 'y' }),
      'bad_request',
    );
    await rejects(
      handle(c, 'workspace.edit', { ...t, file: 'a.txt', oldText: 'z', newText: 'y' }),
      'not_found',
    );
  });

  it('runs a configured task inside the worktree', async () => {
    const c = ctx();
    const { t } = await create(c);
    await handle(c, 'workspace.write', { ...t, file: 'README.md', content: 'changed in worktree' });
    const result = (await handle(c, 'workspace.task', {
      ...t,
      runId: 'r1',
      name: 'check',
    })) as TaskResult;
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe('changed in worktree');
  });

  it('merges exactly the reviewed changes as a fast-forward, then removes the worktree', async () => {
    const c = ctx();
    const { id, created, t } = await create(c);
    await handle(c, 'workspace.write', { ...t, file: 'NOTES.md', content: 'from the agent\n' });
    const diff = (await handle(c, 'workspace.diff', t)) as WorkspaceChanges;

    // Changed after review: refused.
    await handle(c, 'workspace.write', { ...t, file: 'extra.md', content: 'sneaky\n' });
    await rejects(
      handle(c, 'workspace.merge', {
        ...t,
        message: 'Agent',
        hash: diff.hash,
        targetBranch: 'main',
      }),
      'stale',
    );
    await handle(c, 'workspace.delete', { ...t, file: 'extra.md' });

    // The owner committed meanwhile: the run's commit goes on top of it.
    await writeFile(path.join(repo, 'OWNER.md'), 'owner\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Owner commit');

    const result = (await handle(c, 'workspace.merge', {
      ...t,
      message: 'Agent: add notes',
      hash: diff.hash,
      targetBranch: 'main',
    })) as GitWriteResult;
    expect(result.branch).toBe('main');
    expect(git(repo, 'log', '--format=%s', '-2')).toBe('Agent: add notes\nOwner commit');
    expect(git(repo, 'log', '-1', '--format=%an')).toBe('Test Owner');
    // The commit holds exactly the reviewed bytes. The working copy shows them with the line
    // endings the owner's Git settings ask for (core.autocrlf turns \n into \r\n on Windows).
    expect(execFileSync('git', ['show', 'HEAD:NOTES.md'], { cwd: repo, encoding: 'utf8' })).toBe(
      'from the agent\n',
    );
    expect((await readFile(path.join(repo, 'NOTES.md'), 'utf8')).replace(/\r\n/g, '\n')).toBe(
      'from the agent\n',
    );
    expect(existsSync(path.join(worktrees, id))).toBe(false);
    expect(git(repo, 'branch', '--list', created.branch)).toBe('');
  });

  it('a conflicting merge changes nothing and can be discarded', async () => {
    const c = ctx();
    const { id, t } = await create(c);
    await handle(c, 'workspace.write', { ...t, file: 'README.md', content: '# Agent\n' });
    const diff = (await handle(c, 'workspace.diff', t)) as WorkspaceChanges;
    await writeFile(path.join(repo, 'README.md'), '# Owner\n');
    git(repo, 'commit', '-qam', 'Owner edit');
    const head = git(repo, 'rev-parse', 'HEAD');

    await rejects(
      handle(c, 'workspace.merge', {
        ...t,
        message: 'Agent',
        hash: diff.hash,
        targetBranch: 'main',
      }),
      'conflict',
    );
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    // The worktree is back as it was: same reviewed changes.
    expect(((await handle(c, 'workspace.diff', t)) as WorkspaceChanges).hash).toBe(diff.hash);

    await handle(c, 'workspace.remove', t);
    expect(existsSync(path.join(worktrees, id))).toBe(false);
    await handle(c, 'workspace.remove', t); // again: no error
  });
});
