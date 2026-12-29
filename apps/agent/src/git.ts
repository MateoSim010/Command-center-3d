import { mkdtemp, open, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type GitCommitDetail,
  gitCommitParamsSchema,
  type GitCommitSummary,
  gitDiffQuerySchema,
  type GitDiff,
  type GitFileChange,
  gitLogQuerySchema,
  type GitLog,
  gitPushParamsSchema,
  type GitStatus,
  gitSwitchParamsSchema,
  gitTargetSchema,
  type GitWriteResult,
  MAX_DIFF_BYTES,
  commitIdSchema,
} from '@acc/contracts';
import { z } from 'zod';
import { AgentError, isInside, resolveInRoot } from './guard.js';
import type { HandlerContext } from './handlers.js';
import { gitEnv, run } from './proc.js';

const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 120_000;
export const MAX_STATUS_FILES = 1000;
const MAX_OUTPUT = 4000;

let noHooksDir: Promise<string> | undefined;

/**
 * Settings forced on every Git command: no hooks (a hook is arbitrary code the approval did not
 * cover), no external diff or text conversion programs, no pager, no colour, no `ext::` remotes.
 */
async function baseArgs(): Promise<string[]> {
  noHooksDir ??= mkdtemp(path.join(os.tmpdir(), 'acc-agent-nohooks-'));
  return [
    '-c',
    `core.hooksPath=${await noHooksDir}`,
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.pager=cat',
    '-c',
    'color.ui=false',
    '-c',
    'core.quotePath=false',
    '-c',
    'protocol.ext.allow=never',
  ];
}

export interface Repo {
  /** Real path of the repository's top level. */
  top: string;
  name: string;
  writable: boolean;
}

export interface GitRun {
  code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export async function git(
  cwd: string,
  args: string[],
  opts: { input?: string; timeoutMs?: number; maxBytes?: number } = {},
): Promise<GitRun> {
  try {
    const r = await run('git', [...(await baseArgs()), ...args], {
      cwd,
      env: gitEnv(),
      ...(opts.input === undefined ? {} : { input: opts.input }),
      timeoutMs: opts.timeoutMs ?? READ_TIMEOUT_MS,
      maxBytes: opts.maxBytes ?? 8 * 1024 * 1024,
    });
    if (r.timedOut) throw new AgentError('git_failed', 'Git took too long and was stopped');
    return { ...r, stdout: r.stdout.toString('utf8') };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AgentError('internal', 'Git is not installed on this computer (or not on PATH)');
    }
    throw err;
  }
}

/** The last meaningful lines of Git's message, for the user. */
export function gitMessage(r: GitRun): string {
  const text = `${r.stderr}\n${r.stdout}`
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('hint:'))
    .join('\n');
  return (text || `Git exited with code ${r.code}`).slice(-500);
}

/** Runs Git and fails with its message unless it succeeded. */
export async function gitOk(cwd: string, args: string[], opts?: Parameters<typeof git>[2]) {
  const r = await git(cwd, args, opts);
  if (r.code !== 0) throw new AgentError('git_failed', gitMessage(r));
  return r;
}

/**
 * Finds the repository at (root, path). Its top level must be inside the allowed folder: a
 * folder that is only part of a larger repository is refused, since Git would act on all of it.
 */
export async function openRepo(ctx: HandlerContext, params: unknown, write = false): Promise<Repo> {
  const parsed = gitTargetSchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { root, path }');
  const { root, path: rel } = parsed.data;
  const dir = await resolveInRoot(ctx.roots, root, rel, ctx.isExcluded);
  const r = await git(dir.absolute, ['rev-parse', '--show-toplevel']);
  if (r.code !== 0) throw new AgentError('not_a_repository', 'This folder is not a Git repository');
  const top = await realpath(r.stdout.trim());
  if (!isInside(dir.rootAbsolute, top)) {
    throw new AgentError(
      'outside_root',
      'This repository is larger than the allowed folder. Allow its top folder instead.',
    );
  }
  const writable = ctx.roots.find((x) => x.name === root)?.gitWrite === true;
  if (write && !writable) {
    throw new AgentError(
      'not_allowed',
      `Git changes are off for "${root}". Turn them on with: acc-agent git-write ${root} on`,
    );
  }
  return { top, name: path.basename(top), writable };
}

/** Checks a repository-relative path from a request; refuses excluded and escaping paths. */
export function checkFile(ctx: HandlerContext, file: string) {
  if (file.includes('\0') || path.isAbsolute(file) || /^[a-zA-Z]:/.test(file)) {
    throw new AgentError('bad_request', 'Invalid path');
  }
  const segments = file.split(/[\\/]+/);
  if (segments.includes('..')) throw new AgentError('outside_root', 'Invalid path');
  if (segments.some(ctx.isExcluded)) throw new AgentError('excluded', 'This path is excluded');
}

const isExcludedPath = (ctx: HandlerContext, file: string) => file.split('/').some(ctx.isExcluded);

export async function headOf(top: string): Promise<string | null> {
  const r = await git(top, ['rev-parse', '--verify', '-q', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function branchOf(top: string): Promise<string | null> {
  const r = await git(top, ['symbolic-ref', '-q', '--short', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** Content hashes of files as they are on disk; null for files that do not exist. */
async function blobsOf(top: string, files: string[]): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const existing: string[] = [];
  for (const f of files) {
    const s = await realpath(path.join(top, f)).catch(() => null);
    if (s === null || f.includes('\n')) result.set(f, null);
    else existing.push(f);
  }
  if (existing.length > 0) {
    const r = await git(top, ['hash-object', '--stdin-paths'], { input: existing.join('\n') });
    const hashes = r.code === 0 ? r.stdout.trim().split('\n') : [];
    existing.forEach((f, i) => result.set(f, hashes[i] ?? null));
  }
  return result;
}

function changeKind(type: string, xy: string): GitFileChange['kind'] {
  if (type === '?') return 'untracked';
  if (type === 'u') return 'conflicted';
  if (type === '2') return 'renamed';
  if (xy.includes('A')) return 'added';
  if (xy.includes('D')) return 'deleted';
  if (/[MT]/.test(xy)) return 'modified';
  return 'other';
}

/** Splits off the first `n` space-separated fields; the rest (a path) may contain spaces. */
function fields(record: string, n: number): string[] {
  const out: string[] = [];
  let rest = record;
  for (let i = 0; i < n; i++) {
    const at = rest.indexOf(' ');
    out.push(rest.slice(0, at));
    rest = rest.slice(at + 1);
  }
  out.push(rest);
  return out;
}

export async function gitStatus(ctx: HandlerContext, params: unknown): Promise<GitStatus> {
  const repo = await openRepo(ctx, params);
  const r = await gitOk(repo.top, [
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '--untracked-files=all',
  ]);
  const records = r.stdout.split('\0');
  let head: string | null = null;
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: Omit<GitFileChange, 'blob'>[] = [];
  let truncated = false;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i] ?? '';
    if (!rec) continue;
    if (rec.startsWith('# ')) {
      const [key, ...rest] = rec.slice(2).split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') head = value === '(initial)' ? null : value;
      else if (key === 'branch.head') branch = value === '(detached)' ? null : value;
      else if (key === 'branch.upstream') upstream = value;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        ahead = Number(m?.[1] ?? 0);
        behind = Number(m?.[2] ?? 0);
      }
      continue;
    }
    const type = rec[0] ?? '';
    let xy = '??';
    let file: string;
    let origPath: string | null = null;
    if (type === '1') [, xy = '..', , , , , , , file = ''] = fields(rec, 8);
    else if (type === '2') {
      [, xy = '..', , , , , , , , file = ''] = fields(rec, 9);
      origPath = records[++i] ?? null;
    } else if (type === 'u') [, xy = '..', , , , , , , , , file = ''] = fields(rec, 10);
    else if (type === '?') file = rec.slice(2);
    else continue;
    if (isExcludedPath(ctx, file) || (origPath !== null && isExcludedPath(ctx, origPath))) {
      continue;
    }
    if (files.length >= MAX_STATUS_FILES) {
      truncated = true;
      continue;
    }
    files.push({
      path: file,
      origPath,
      index: xy[0] ?? '.',
      worktree: xy[1] ?? '.',
      kind: changeKind(type, xy),
    });
  }

  const blobs = await blobsOf(
    repo.top,
    files.map((f) => f.path),
  );
  const refs = await git(repo.top, [
    'for-each-ref',
    '--count=200',
    '--format=%(refname:short)',
    'refs/heads',
  ]);
  return {
    name: repo.name,
    branch,
    head,
    upstream,
    ahead,
    behind,
    branches: refs.stdout.split('\n').filter(Boolean),
    files: files.map((f) => ({ ...f, blob: blobs.get(f.path) ?? null })),
    truncated,
    writable: repo.writable,
  };
}

const LOG_FORMAT = '%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e';

function parseCommits(out: string): GitCommitSummary[] {
  return out
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter(Boolean)
    .map((r) => {
      const [id = '', shortId = '', author = '', date = '', subject = ''] = r.split('\x1f');
      return { id, shortId, author, date, subject };
    });
}

export async function gitLog(ctx: HandlerContext, params: unknown): Promise<GitLog> {
  const repo = await openRepo(ctx, params);
  const parsed = gitLogQuerySchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { skip, limit }');
  const q = parsed.data;
  if ((await headOf(repo.top)) === null) return { commits: [], more: false };
  const r = await gitOk(repo.top, [
    'log',
    `--skip=${q.skip}`,
    `--max-count=${q.limit + 1}`,
    `--format=${LOG_FORMAT}`,
  ]);
  const commits = parseCommits(r.stdout);
  return { commits: commits.slice(0, q.limit), more: commits.length > q.limit };
}

async function resolveCommit(top: string, commit: string): Promise<string> {
  const r = await git(top, ['rev-parse', '--verify', '-q', `${commit}^{commit}`]);
  if (r.code !== 0) throw new AgentError('not_found', 'No such commit');
  return r.stdout.trim();
}

const showSchema = z.object({ commit: commitIdSchema });

export async function gitShow(ctx: HandlerContext, params: unknown): Promise<GitCommitDetail> {
  const repo = await openRepo(ctx, params);
  const parsed = showSchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { commit }');
  const id = await resolveCommit(repo.top, parsed.data.commit);
  const meta = await gitOk(repo.top, [
    'show',
    '-s',
    '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%P%x1f%b',
    id,
  ]);
  const [, shortId = '', author = '', date = '', subject = '', parents = '', ...body] =
    meta.stdout.split('\x1f');
  const parentIds = parents.split(' ').filter(Boolean);
  // Changes against the first parent (or against nothing for the first commit).
  const tree = await gitOk(
    repo.top,
    parentIds[0]
      ? ['diff-tree', '-r', '-z', '-M', '--name-status', parentIds[0], id]
      : ['diff-tree', '-r', '-z', '-M', '--name-status', '--root', '--no-commit-id', id],
  );
  const tokens = tree.stdout.split('\0').filter(Boolean);
  const files: GitCommitDetail['files'] = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++] ?? '';
    const renamed = status.startsWith('R') || status.startsWith('C');
    const origPath = renamed ? (tokens[i++] ?? null) : null;
    const file = tokens[i++] ?? '';
    if (isExcludedPath(ctx, file) || (origPath && isExcludedPath(ctx, origPath))) continue;
    files.push({ path: file, origPath, status: status.slice(0, 4) });
  }
  return {
    id,
    shortId,
    author,
    date,
    subject,
    body: body.join('\x1f').trim(),
    parents: parentIds,
    files,
  };
}

/** A diff for a file Git does not track yet: every line added. */
async function newFileDiff(ctx: HandlerContext, repo: Repo, file: string): Promise<GitDiff> {
  const real = await realpath(path.join(repo.top, file)).catch(() => null);
  if (!real) throw new AgentError('not_found', 'Not found');
  // A link inside the repository may point anywhere: read only what is really inside it.
  if (!isInside(repo.top, real)) {
    throw new AgentError('outside_root', 'This path points outside the repository');
  }
  const handle = await open(real, 'r');
  try {
    const s = await handle.stat();
    if (!s.isFile()) throw new AgentError('not_a_file', 'Not a file');
    const buffer = Buffer.alloc(Math.min(s.size, MAX_DIFF_BYTES));
    await handle.read(buffer, 0, buffer.length, 0);
    if (buffer.subarray(0, 8192).includes(0)) {
      return { file, patch: '', binary: true, truncated: false };
    }
    const text = buffer.toString('utf8');
    const lines = text.length === 0 ? [] : text.replace(/\n$/, '').split('\n');
    const patch = [
      `--- /dev/null`,
      `+++ b/${file}`,
      ...(lines.length ? [`@@ -0,0 +1,${lines.length} @@`] : []),
      ...lines.map((l) => `+${l}`),
    ].join('\n');
    return { file, patch, binary: false, truncated: s.size > MAX_DIFF_BYTES };
  } finally {
    await handle.close();
  }
}

export async function gitDiff(ctx: HandlerContext, params: unknown): Promise<GitDiff> {
  const repo = await openRepo(ctx, params);
  const parsed = gitDiffQuerySchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { file, commit? }');
  const { file, commit } = parsed.data;
  checkFile(ctx, file);
  const opts = ['--no-ext-diff', '--no-textconv', '--no-color', '-M'];

  let args: string[];
  if (commit) {
    const id = await resolveCommit(repo.top, commit);
    const parents = (await gitOk(repo.top, ['show', '-s', '--format=%P', id])).stdout
      .split(' ')
      .map((p) => p.trim())
      .filter(Boolean);
    args = parents[0]
      ? ['diff', ...opts, parents[0], id, '--', file]
      : ['diff-tree', '-p', ...opts, '--root', '--no-commit-id', id, '--', file];
  } else {
    const head = await headOf(repo.top);
    const tracked = head
      ? (await git(repo.top, ['ls-files', '-z', '--', file])).stdout.length > 0
      : false;
    if (!tracked) return newFileDiff(ctx, repo, file);
    args = ['diff', ...opts, 'HEAD', '--', file];
  }
  const r = await gitOk(repo.top, args, { maxBytes: MAX_DIFF_BYTES });
  const binary = /^Binary files .* differ$/m.test(r.stdout) && !r.stdout.includes('\n@@');
  return { file, patch: binary ? '' : r.stdout, binary, truncated: r.truncated };
}

// ── Writes: only where the agent's config allows them; each one approved in the app ───────────

const targetWith = <T extends z.ZodRawShape>(shape: T) => gitTargetSchema.extend(shape);

export async function writeResult(top: string, r: GitRun): Promise<GitWriteResult> {
  return {
    head: await headOf(top),
    branch: await branchOf(top),
    output: `${r.stdout}\n${r.stderr}`.trim().slice(-MAX_OUTPUT),
  };
}

export async function gitCommit(ctx: HandlerContext, params: unknown): Promise<GitWriteResult> {
  const repo = await openRepo(ctx, params, true);
  const parsed = targetWith(gitCommitParamsSchema.shape).safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { message, files, ... }');
  const { message, files, expectedHead } = parsed.data;
  for (const f of files) checkFile(ctx, f.path);

  // Commit exactly what was reviewed: same HEAD, same file contents.
  if ((await headOf(repo.top)) !== expectedHead) {
    throw new AgentError('stale', 'The repository has new commits since you reviewed this');
  }
  const now = await blobsOf(
    repo.top,
    files.map((f) => f.path),
  );
  const changed = files.find((f) => (now.get(f.path) ?? null) !== f.blob);
  if (changed) {
    throw new AgentError('stale', `${changed.path} changed since you reviewed it`);
  }

  const pathspec = `${files.map((f) => f.path).join('\0')}\0`;
  await gitOk(repo.top, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    input: pathspec,
    timeoutMs: WRITE_TIMEOUT_MS,
  });
  const r = await gitOk(
    repo.top,
    [
      'commit',
      '--no-verify',
      '--cleanup=strip',
      '-m',
      message,
      '--pathspec-from-file=-',
      '--pathspec-file-nul',
    ],
    { input: pathspec, timeoutMs: WRITE_TIMEOUT_MS },
  );
  return writeResult(repo.top, r);
}

export async function gitSwitch(ctx: HandlerContext, params: unknown): Promise<GitWriteResult> {
  const repo = await openRepo(ctx, params, true);
  const parsed = targetWith(gitSwitchParamsSchema.shape).safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Invalid branch name');
  const { branch, create } = parsed.data;
  const check = await git(repo.top, ['check-ref-format', '--branch', branch]);
  if (check.code !== 0) throw new AgentError('bad_request', 'Git does not accept this branch name');
  const r = await gitOk(
    repo.top,
    create ? ['switch', '-c', branch] : ['switch', '--no-guess', branch],
    { timeoutMs: WRITE_TIMEOUT_MS },
  );
  return writeResult(repo.top, r);
}

export async function gitPull(ctx: HandlerContext, params: unknown): Promise<GitWriteResult> {
  const repo = await openRepo(ctx, params, true);
  if ((await branchOf(repo.top)) === null) {
    throw new AgentError('git_failed', 'Switch to a branch before pulling');
  }
  // Fast-forward only: a pull never creates a merge commit or rewrites anything.
  const r = await gitOk(repo.top, ['pull', '--ff-only', '--no-rebase'], {
    timeoutMs: NETWORK_TIMEOUT_MS,
  });
  return writeResult(repo.top, r);
}

export async function gitPush(ctx: HandlerContext, params: unknown): Promise<GitWriteResult> {
  const repo = await openRepo(ctx, params, true);
  const parsed = targetWith(gitPushParamsSchema.shape).safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { branch, expectedHead }');
  const { branch, expectedHead } = parsed.data;
  if ((await branchOf(repo.top)) !== branch || (await headOf(repo.top)) !== expectedHead) {
    throw new AgentError('stale', 'The branch changed since you reviewed this push');
  }
  const upstream = await git(repo.top, [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{u}',
  ]);
  let args: string[];
  if (upstream.code === 0) {
    args = ['push'];
  } else {
    const remotes = (await gitOk(repo.top, ['remote'])).stdout.split('\n').filter(Boolean);
    const remote = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : null;
    if (!remote) throw new AgentError('git_failed', 'This repository has no remote to push to');
    args = ['push', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`];
  }
  // Never forced: a push that would overwrite commits on the remote fails.
  const r = await gitOk(repo.top, args, { timeoutMs: NETWORK_TIMEOUT_MS });
  return writeResult(repo.top, r);
}
