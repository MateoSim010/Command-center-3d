import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  type ChangedFile,
  MAX_DIFF_BYTES,
  type TaskResult,
  type WorkspaceChanges,
  type WorkspaceCreated,
  workspaceEditParamsSchema,
  workspaceFileParamsSchema,
  workspaceMergeParamsSchema,
  workspaceTargetSchema,
  workspaceTaskParamsSchema,
  workspaceWriteParamsSchema,
  type GitWriteResult,
} from '@acc/contracts';
import type { z } from 'zod';
import {
  branchOf,
  checkFile,
  git,
  gitMessage,
  gitOk,
  headOf,
  openRepo,
  type Repo,
  writeResult,
} from './git.js';
import { AgentError, isInside, resolveInRoot } from './guard.js';
import { type HandlerContext, MAX_READ_BYTES } from './handlers.js';
import { startTask } from './tasks.js';

/**
 * Agent-run workspaces (Phase 3 · M13). Each run that may change files gets a Git worktree of
 * one repository, in the agent's own data folder and on its own branch. Agents read and write
 * only there; the owner's working copy and branch are untouched until they approve a merge,
 * which goes in as a fast-forward of exactly the reviewed changes.
 *
 * Every request names the repository and the workspace. The repository's folder must allow Git
 * writes (`acc-agent git-write <name> on`), and the worktree must belong to that repository.
 */

const WRITE_TIMEOUT_MS = 60_000;
/** Read whole diffs up to this size to hash them; only MAX_DIFF_BYTES is returned. */
const MAX_HASHED_DIFF_BYTES = 32 * 1024 * 1024;

interface Workspace {
  repo: Repo;
  /** Real path of the worktree. */
  dir: string;
  branch: string;
}

/** The run's branch: short enough to read, unique enough per repository. */
export const workspaceBranch = (id: string) => `acc/${id.replace(/-/g, '').slice(0, 12)}`;

const samePath = (a: string, b: string) =>
  process.platform === 'win32'
    ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
    : path.resolve(a) === path.resolve(b);

function parse<T>(schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Invalid workspace request');
  return parsed.data;
}

/** Worktrees Git knows for this repository (real paths). */
async function worktreesOf(top: string): Promise<string[]> {
  const r = await gitOk(top, ['worktree', 'list', '--porcelain', '-z']);
  const dirs = r.stdout
    .split('\0')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length));
  return Promise.all(dirs.map((d) => realpath(d).catch(() => d)));
}

/** Opens a run's worktree, checking that it belongs to the named repository. */
async function openWorkspace(ctx: HandlerContext, params: unknown): Promise<Workspace> {
  const { id } = parse(workspaceTargetSchema, params);
  const repo = await openRepo(ctx, params, true);
  const dir = await realpath(path.join(ctx.workspacesDir, id)).catch(() => null);
  if (!dir) throw new AgentError('not_found', 'This run’s worktree no longer exists');
  if (!(await worktreesOf(repo.top)).some((w) => samePath(w, dir))) {
    throw new AgentError('not_found', 'This worktree does not belong to the repository');
  }
  return { repo, dir, branch: workspaceBranch(id) };
}

/**
 * A path inside the worktree from the model. Relative, no "..", no excluded names (".git",
 * ".env", keys…), and whatever part already exists must really be inside the worktree: a link
 * cannot lead a read or write outside it.
 */
async function inWorkspace(
  ctx: HandlerContext,
  ws: Workspace,
  file: string,
): Promise<{ absolute: string; relative: string }> {
  checkFile(ctx, file);
  const relative = file
    .split(/[\\/]+/)
    .filter((s) => s && s !== '.')
    .join('/');
  const absolute = path.join(ws.dir, relative);
  for (let probe = absolute; ; probe = path.dirname(probe)) {
    const real = await realpath(probe).catch(() => null);
    if (real !== null) {
      if (!isInside(ws.dir, real)) {
        throw new AgentError('outside_root', 'This path points outside the worktree');
      }
      break;
    }
    if (path.dirname(probe) === probe) throw new AgentError('outside_root', 'Invalid path');
  }
  return { absolute, relative };
}

/** Refuses to replace a link: writing through it could change a file elsewhere. */
async function notALink(absolute: string) {
  const s = await lstat(absolute).catch(() => null);
  if (s?.isSymbolicLink()) throw new AgentError('bad_request', 'Links are not changed');
  if (s?.isDirectory()) throw new AgentError('not_a_file', 'This is a folder');
}

async function identity(top: string): Promise<string[]> {
  // The owner's own Git identity when they have one; otherwise a clear stand-in.
  const email = await git(top, ['config', 'user.email']);
  return email.code === 0 && email.stdout.trim()
    ? []
    : ['-c', 'user.name=AI Command Center agent', '-c', 'user.email=agent@acc.invalid'];
}

/** Stages everything in the worktree and describes it against the worktree's HEAD. */
async function changes(ws: Workspace): Promise<WorkspaceChanges> {
  await gitOk(ws.dir, ['add', '-A'], { timeoutMs: WRITE_TIMEOUT_MS });
  const base = await headOf(ws.dir);
  if (!base) throw new AgentError('internal', 'The worktree has no commit');
  const opts = ['--cached', '--no-ext-diff', '--no-textconv', '--no-color', '-M'];

  const names = (await gitOk(ws.dir, ['diff', ...opts, '--name-status', '-z', base])).stdout
    .split('\0')
    .filter(Boolean);
  const files: ChangedFile[] = [];
  for (let i = 0; i < names.length;) {
    const status = names[i++] ?? '';
    if (/^[RC]/.test(status)) i++; // the old path
    files.push({
      path: names[i++] ?? '',
      status: status[0] ?? '?',
      additions: null,
      deletions: null,
    });
  }
  const counts = (await gitOk(ws.dir, ['diff', ...opts, '--numstat', '-z', base])).stdout.split(
    '\0',
  );
  for (let i = 0; i < counts.length;) {
    const [add = '', del = '', file = ''] = (counts[i++] ?? '').split('\t');
    let target = file;
    if (add && !file) {
      i++; // old path of a rename
      target = counts[i++] ?? '';
    }
    const entry = files.find((f) => f.path === target);
    if (entry && add !== '-') {
      entry.additions = Number(add);
      entry.deletions = Number(del);
    }
  }

  const diff = await git(ws.dir, ['diff', ...opts, base], { maxBytes: MAX_HASHED_DIFF_BYTES });
  if (diff.code !== 0) throw new AgentError('git_failed', gitMessage(diff));
  const hash = createHash('sha256').update(diff.stdout).digest('hex');
  const truncated = diff.truncated || Buffer.byteLength(diff.stdout) > MAX_DIFF_BYTES;
  const patch = truncated
    ? Buffer.from(diff.stdout).subarray(0, MAX_DIFF_BYTES).toString('utf8')
    : diff.stdout;
  return { base, files, patch, truncated, hash };
}

async function removeWorktree(top: string, dir: string, branch: string) {
  await git(top, ['worktree', 'remove', '--force', dir], { timeoutMs: WRITE_TIMEOUT_MS });
  await git(top, ['worktree', 'prune']);
  await git(top, ['branch', '-D', branch]);
}

// ── Handlers ──────────────────────────────────────────────────────────────────────────────

export async function workspaceCreate(
  ctx: HandlerContext,
  params: unknown,
): Promise<WorkspaceCreated> {
  const { id } = parse(workspaceTargetSchema, params);
  const repo = await openRepo(ctx, params, true);
  const head = await headOf(repo.top);
  if (!head) throw new AgentError('bad_request', 'This repository has no commits yet');
  await mkdir(ctx.workspacesDir, { recursive: true, mode: 0o700 });
  const base = await realpath(ctx.workspacesDir);
  if (isInside(repo.top, base)) {
    throw new AgentError('bad_request', 'The worktree folder cannot be inside the repository');
  }
  const dir = path.join(base, id);
  if (await stat(dir).catch(() => null)) throw new AgentError('busy', 'This worktree exists');
  const branch = workspaceBranch(id);
  await gitOk(repo.top, ['worktree', 'add', '-q', '-b', branch, dir, head], {
    timeoutMs: WRITE_TIMEOUT_MS,
  });
  return { id, branch, base: head, targetBranch: await branchOf(repo.top) };
}

export async function workspaceList(ctx: HandlerContext, params: unknown) {
  const { file } = parse(workspaceFileParamsSchema, params);
  const ws = await openWorkspace(ctx, params);
  const dir = file ? (await inWorkspace(ctx, ws, file)).absolute : ws.dir;
  if (!(await stat(dir).catch(() => null))?.isDirectory()) {
    throw new AgentError('not_a_directory', 'Not a folder');
  }
  const entries: { name: string; kind: 'file' | 'directory' }[] = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    if (ctx.isExcluded(d.name) || d.isSymbolicLink()) continue;
    if (d.isFile() || d.isDirectory()) {
      entries.push({ name: d.name, kind: d.isDirectory() ? 'directory' : 'file' });
    }
  }
  entries.sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1,
  );
  return { entries };
}

export async function workspaceRead(ctx: HandlerContext, params: unknown) {
  const { file } = parse(workspaceFileParamsSchema, params);
  const ws = await openWorkspace(ctx, params);
  const target = await inWorkspace(ctx, ws, file);
  const handle = await open(target.absolute, 'r').catch(() => {
    throw new AgentError('not_found', `${target.relative} does not exist`);
  });
  try {
    const s = await handle.stat();
    if (!s.isFile()) throw new AgentError('not_a_file', 'Not a file');
    if (s.size > MAX_READ_BYTES) throw new AgentError('too_large', 'Files over 1 MB are not read');
    const buffer = await handle.readFile();
    if (buffer.subarray(0, 8192).includes(0)) {
      throw new AgentError('binary_file', 'This is not a text file');
    }
    return { file: target.relative, content: buffer.toString('utf8') };
  } finally {
    await handle.close();
  }
}

export async function workspaceWrite(ctx: HandlerContext, params: unknown) {
  const { file, content } = parse(workspaceWriteParamsSchema, params);
  const ws = await openWorkspace(ctx, params);
  const target = await inWorkspace(ctx, ws, file);
  await notALink(target.absolute);
  await mkdir(path.dirname(target.absolute), { recursive: true });
  // The folders just made are inside the worktree; check once more before writing.
  await inWorkspace(ctx, ws, file);
  await writeFile(target.absolute, content, 'utf8');
  return { file: target.relative, bytes: Buffer.byteLength(content) };
}

export async function workspaceEdit(ctx: HandlerContext, params: unknown) {
  const { file, oldText, newText } = parse(workspaceEditParamsSchema, params);
  const { content } = await workspaceRead(ctx, params);
  const ws = await openWorkspace(ctx, params);
  const target = await inWorkspace(ctx, ws, file);
  await notALink(target.absolute);
  const first = content.indexOf(oldText);
  if (first === -1) throw new AgentError('not_found', 'The text to replace was not found');
  if (content.indexOf(oldText, first + 1) !== -1) {
    throw new AgentError(
      'bad_request',
      'The text to replace appears more than once; include more of the surrounding text',
    );
  }
  const next = content.slice(0, first) + newText + content.slice(first + oldText.length);
  await writeFile(target.absolute, next, 'utf8');
  return { file: target.relative, bytes: Buffer.byteLength(next) };
}

export async function workspaceDelete(ctx: HandlerContext, params: unknown) {
  const { file } = parse(workspaceFileParamsSchema, params);
  const ws = await openWorkspace(ctx, params);
  const target = await inWorkspace(ctx, ws, file);
  const s = await lstat(target.absolute).catch(() => null);
  if (!s) throw new AgentError('not_found', `${target.relative} does not exist`);
  if (!s.isFile()) throw new AgentError('not_a_file', 'Only files can be deleted');
  await unlink(target.absolute);
  return { file: target.relative, bytes: 0 };
}

export async function workspaceDiff(ctx: HandlerContext, params: unknown) {
  return changes(await openWorkspace(ctx, params));
}

/**
 * Runs a configured task (tests, a linter) in the worktree: the task's folder, at the same place
 * inside the worktree. Same limits as any task; the worktree has no installed dependencies unless
 * the task installs them.
 */
export async function workspaceTask(ctx: HandlerContext, params: unknown): Promise<TaskResult> {
  const { root, runId, name } = parse(workspaceTaskParamsSchema, params);
  const ws = await openWorkspace(ctx, params);
  const task = ctx.tasks.find((t) => t.name === name && t.root === root);
  if (!task) throw new AgentError('unknown_task', `No task named "${name}" for this folder`);
  return startTask(ctx, runId, task, async () => {
    const own = await resolveInRoot(ctx.roots, task.root, task.cwd, ctx.isExcluded);
    if (!isInside(ws.repo.top, own.absolute)) {
      throw new AgentError('outside_root', 'This task runs outside the repository');
    }
    return path.join(ws.dir, path.relative(ws.repo.top, own.absolute));
  });
}

/**
 * Merges an approved run: commits the worktree's changes (only if they are exactly the reviewed
 * ones), replays that commit on the owner's current HEAD inside the worktree, then fast-forwards
 * the owner's branch. A conflict, a moved branch or local changes in the way stop it with
 * nothing changed in the owner's working copy.
 */
export async function workspaceMerge(
  ctx: HandlerContext,
  params: unknown,
): Promise<GitWriteResult> {
  const { message, hash, targetBranch } = parse(workspaceMergeParamsSchema, params);
  const ws = await openWorkspace(ctx, params);
  const top = ws.repo.top;
  if ((await branchOf(top)) !== targetBranch) {
    throw new AgentError(
      'stale',
      `The repository is no longer on ${targetBranch}. Switch back to it and approve again.`,
    );
  }
  const current = await changes(ws);
  if (current.hash !== hash) {
    throw new AgentError('stale', 'The worktree changed since you reviewed it');
  }
  if (current.files.length === 0) throw new AgentError('bad_request', 'There is nothing to merge');

  const ident = await identity(top);
  await gitOk(ws.dir, [...ident, 'commit', '--no-verify', '--cleanup=strip', '-q', '-m', message], {
    timeoutMs: WRITE_TIMEOUT_MS,
  });
  const committed = await headOf(ws.dir);
  // Any failure from here puts the worktree back as it was: changes staged, nothing committed.
  const restore = async () => {
    await git(ws.dir, ['reset', '-q', '--hard', committed ?? 'HEAD']);
    await git(ws.dir, ['reset', '-q', '--soft', current.base]);
  };
  try {
    const targetHead = await headOf(top);
    if (targetHead && targetHead !== current.base) {
      const rebased = await git(ws.dir, [...ident, 'rebase', '-q', targetHead], {
        timeoutMs: WRITE_TIMEOUT_MS,
      });
      if (rebased.code !== 0) {
        await git(ws.dir, ['rebase', '--abort']);
        throw new AgentError(
          'conflict',
          `The changes conflict with newer commits on ${targetBranch}. Nothing was merged.`,
        );
      }
    }
    // Fast-forward only. Git refuses if uncommitted changes in the working copy are in the way.
    const merged = await git(top, ['merge', '--ff-only', '-q', ws.branch], {
      timeoutMs: WRITE_TIMEOUT_MS,
    });
    if (merged.code !== 0) throw new AgentError('conflict', gitMessage(merged));
    const result = await writeResult(top, merged);
    await removeWorktree(top, ws.dir, ws.branch);
    return result;
  } catch (err) {
    await restore();
    throw err;
  }
}

/** Removes a run's worktree and branch (discarded, or nothing to merge). Safe to repeat. */
export async function workspaceRemove(ctx: HandlerContext, params: unknown) {
  const { id } = parse(workspaceTargetSchema, params);
  const repo = await openRepo(ctx, params, true);
  const dir = path.join(ctx.workspacesDir, id);
  const real = await realpath(dir).catch(() => null);
  const branch = workspaceBranch(id);
  if (real && (await worktreesOf(repo.top)).some((w) => samePath(w, real))) {
    await removeWorktree(repo.top, real, branch);
  } else {
    await git(repo.top, ['worktree', 'prune']);
    await git(repo.top, ['branch', '-D', branch]);
  }
  // A folder left behind by an interrupted "worktree add" is ours to clean up.
  if (await stat(dir).catch(() => null)) await rm(dir, { recursive: true, force: true });
  return { removed: true };
}
