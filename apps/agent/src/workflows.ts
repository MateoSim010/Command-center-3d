import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  gitTargetSchema,
  MAX_WORKFLOW_BYTES,
  type TaskResult,
  WORKFLOW_FILE_PATTERN,
  WORKFLOWS_DIR,
  type WorkflowFile,
  type WorkflowLanguage,
  workflowLanguage,
  type WorkflowListResult,
  workflowReadParamsSchema,
  workflowRunParamsSchema,
  type WorkflowSource,
  workflowWriteParamsSchema,
} from '@acc/contracts';
import { AgentError, resolveInRoot } from './guard.js';
import type { HandlerContext } from './handlers.js';
import { startTask } from './tasks.js';

/**
 * Workflows (Phase 4 · M16): scripts in `workflows/` of an allowed folder where the owner turned
 * workflows on (`acc-agent workflows <name> on`). The server can only name a file and the exact
 * version to run; the code itself is whatever is on this computer.
 */

function enabled(ctx: HandlerContext, root: string) {
  return ctx.roots.find((r) => r.name === root)?.workflows === true;
}

function requireEnabled(ctx: HandlerContext, root: string) {
  if (!enabled(ctx, root)) {
    throw new AgentError(
      'not_allowed',
      `Workflows are off for "${root}". Turn them on with: acc-agent workflows ${root} on`,
    );
  }
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** The first comment line: `// …`, `# …` or the first line of a block comment or docstring. */
export function describe(content: string): string | null {
  for (const raw of content.split(/\r?\n/).slice(0, 20)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#!')) continue;
    const m = /^(?:\/\/+|#+|\/\*+|\*+|"""|''')\s*(.*?)\s*(?:\*\/|"""|''')?$/.exec(line);
    if (m?.[1]) return m[1].slice(0, 200);
    if (!m) return null;
  }
  return null;
}

async function workflowsDir(ctx: HandlerContext, root: string, rel: string) {
  const repo = await resolveInRoot(ctx.roots, root, rel, ctx.isExcluded);
  try {
    return await resolveInRoot(
      ctx.roots,
      root,
      [repo.relative, WORKFLOWS_DIR].filter(Boolean).join('/'),
      ctx.isExcluded,
    );
  } catch (err) {
    if (err instanceof AgentError && err.code === 'not_found') return null;
    throw err;
  }
}

async function load(
  ctx: HandlerContext,
  root: string,
  rel: string,
  file: string,
): Promise<{ meta: WorkflowFile; content: Buffer; dir: string }> {
  if (!WORKFLOW_FILE_PATTERN.test(file)) throw new AgentError('bad_request', 'Invalid file name');
  const language = workflowLanguage(file);
  if (!language) throw new AgentError('bad_request', 'Not a workflow file');
  const dir = await workflowsDir(ctx, root, rel);
  if (!dir) throw new AgentError('not_found', 'This repository has no workflows folder');
  const full = await resolveInRoot(ctx.roots, root, `${dir.relative}/${file}`, ctx.isExcluded);
  const info = await stat(full.absolute);
  if (!info.isFile()) throw new AgentError('not_a_file', 'Not a file');
  if (info.size > MAX_WORKFLOW_BYTES)
    throw new AgentError('too_large', 'This workflow is too large');
  const content = await readFile(full.absolute);
  return {
    meta: {
      file,
      language,
      hash: sha256(content),
      size: content.length,
      description: describe(content.toString('utf8')),
    },
    content,
    dir: dir.absolute,
  };
}

export async function workflowList(
  ctx: HandlerContext,
  params: unknown,
): Promise<WorkflowListResult> {
  const parsed = gitTargetSchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { root, path }');
  const { root, path: rel } = parsed.data;
  if (!enabled(ctx, root)) return { enabled: false, workflows: [] };
  const dir = await workflowsDir(ctx, root, rel);
  if (!dir) return { enabled: true, workflows: [] };
  const names = (await readdir(dir.absolute, { withFileTypes: true }))
    .filter((e) => e.isFile() && WORKFLOW_FILE_PATTERN.test(e.name) && workflowLanguage(e.name))
    .filter((e) => !ctx.isExcluded(e.name))
    .map((e) => e.name)
    .sort()
    .slice(0, 200);
  const workflows: WorkflowFile[] = [];
  for (const name of names) {
    try {
      workflows.push((await load(ctx, root, rel, name)).meta);
    } catch {
      // Too large, unreadable or a link leading out: not offered.
    }
  }
  return { enabled: true, workflows };
}

export async function workflowRead(ctx: HandlerContext, params: unknown): Promise<WorkflowSource> {
  const parsed = workflowReadParamsSchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { root, path, file }');
  const { root, path: rel, file } = parsed.data;
  requireEnabled(ctx, root);
  const { meta, content } = await load(ctx, root, rel, file);
  return { ...meta, content: content.toString('utf8') };
}

/**
 * Saves one workflow file from the Studio (M18). Only inside `workflows/` (created if missing),
 * only where workflows are on, never through a link, and never over a file that changed since
 * the edit began. Saving does not approve: the new version still waits for the owner before it
 * runs.
 */
export async function workflowWrite(ctx: HandlerContext, params: unknown): Promise<WorkflowFile> {
  const parsed = workflowWriteParamsSchema.safeParse(params);
  if (!parsed.success) {
    throw new AgentError('bad_request', 'Expected { root, path, file, content, baseHash }');
  }
  const { root, path: rel, file, content, baseHash } = parsed.data;
  requireEnabled(ctx, root);
  if (!workflowLanguage(file)) throw new AgentError('bad_request', 'Not a workflow file');
  if (ctx.isExcluded(file)) throw new AgentError('excluded', 'This file name is not allowed');
  let dir = await workflowsDir(ctx, root, rel);
  if (!dir) {
    const repo = await resolveInRoot(ctx.roots, root, rel, ctx.isExcluded);
    await mkdir(path.join(repo.absolute, WORKFLOWS_DIR));
    dir = await workflowsDir(ctx, root, rel);
    if (!dir) throw new AgentError('not_found', 'Could not create the workflows folder');
  }
  const target = path.join(dir.absolute, file);
  const existing = await lstat(target).catch(() => null);
  if (existing?.isSymbolicLink()) throw new AgentError('bad_request', 'Links are not changed');
  if (existing && !existing.isFile()) throw new AgentError('not_a_file', 'This is a folder');
  if (baseHash === null && existing) {
    throw new AgentError('conflict', `${file} already exists`);
  }
  if (baseHash !== null) {
    if (!existing) throw new AgentError('stale', `${file} no longer exists`);
    if (sha256(await readFile(target)) !== baseHash) {
      throw new AgentError('stale', `${file} changed on the computer since you opened it`);
    }
  }
  // Write next to it, then rename: a reader never sees half a file.
  const temp = path.join(dir.absolute, `.${file}.${process.pid}.tmp`);
  await writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
  await rename(temp, target);
  return (await load(ctx, root, rel, file)).meta;
}

/** How each language is started: always this agent's own Node, or Python from PATH. */
export function runtimeFor(language: WorkflowLanguage, file: string, platform = process.platform) {
  if (language === 'python') {
    return { command: platform === 'win32' ? 'python' : 'python3', args: ['-u', file] };
  }
  return { command: process.execPath, args: [file] };
}

export async function workflowRun(ctx: HandlerContext, params: unknown): Promise<TaskResult> {
  const parsed = workflowRunParamsSchema.safeParse(params);
  if (!parsed.success) {
    throw new AgentError('bad_request', 'Expected { root, path, file, hash, runId, input }');
  }
  const p = parsed.data;
  requireEnabled(ctx, p.root);
  const { meta, dir } = await load(ctx, p.root, p.path, p.file);
  if (meta.hash !== p.hash) {
    throw new AgentError('stale', 'The workflow changed since this version was approved');
  }
  const { command, args } = runtimeFor(meta.language, path.join(dir, p.file));
  // Runs from the repository's top folder, like a task: no shell, a clean environment.
  return startTask(
    ctx,
    p.runId,
    {
      name: `workflow:${p.file}`,
      root: p.root,
      cwd: p.path,
      command,
      args,
      timeoutSec: p.timeoutSec,
    },
    async () => (await resolveInRoot(ctx.roots, p.root, p.path, ctx.isExcluded)).absolute,
    {
      ACC_WORKFLOW_INPUT: p.input,
      ACC_WORKFLOW_FILE: p.file,
      ACC_WORKFLOW_RUN_ID: p.runId,
    },
  );
}
