import { open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgentMethod,
  type AgentRoot,
  type AgentTask,
  type FileChunkResult,
  fileChunkQuerySchema,
  fileQuerySchema,
  MAX_BINARY_BYTES,
  type FileEntry,
  type ListFilesResult,
  type ReadFileResult,
  walkQuerySchema,
  type WalkResult,
} from '@acc/contracts';
import {
  gitCommit,
  gitDiff,
  gitLog,
  gitPull,
  gitPush,
  gitShow,
  gitStatus,
  gitSwitch,
} from './git.js';
import { AgentError, compileExcludes, DEFAULT_EXCLUDES, isInside, resolveInRoot } from './guard.js';
import { defaultWorkspacesDir } from './config.js';
import {
  desktopAct,
  type DesktopContext,
  desktopDriver,
  desktopScreenshot,
  desktopStatus,
} from './desktop.js';
import { type PcContext, pcAct, pcDriver } from './pc.js';
import { createMcpHost, type LocalMcpServer, type McpHost } from './mcp.js';
import { cancelTask, type RunningTask, runTask } from './tasks.js';
import {
  workspaceCreate,
  workspaceDelete,
  workspaceDiff,
  workspaceEdit,
  workspaceList,
  workspaceMerge,
  workspaceRead,
  workspaceRemove,
  workspaceTask,
  workspaceWrite,
} from './workspaces.js';
import { notesCreate } from './notes.js';
import { workflowList, workflowRead, workflowRun, workflowWrite } from './workflows.js';

export const MAX_READ_BYTES = 1024 * 1024;
export const MAX_ENTRIES = 2000;

export interface HandlerContext {
  roots: readonly AgentRoot[];
  tasks: readonly AgentTask[];
  isExcluded: (name: string) => boolean;
  /** Tasks running now, by run id. */
  running: Map<string, RunningTask>;
  /** Where agent-run worktrees are made: the agent's own data folder, never an allowed folder. */
  workspacesDir: string;
  /** Desktop control (M26): on or off in the config, and the driver for this computer. */
  desktop: DesktopContext;
  /** MCP servers on this computer (M36). */
  mcp: McpHost;
  /** Quick actions (M51): on or off in the config, and the driver for this computer. */
  pc: PcContext;
}

export function createContext(
  roots: readonly AgentRoot[],
  exclude: readonly string[] = [],
  tasks: readonly AgentTask[] = [],
  workspacesDir: string = defaultWorkspacesDir(),
  desktop: DesktopContext = { enabled: false, driver: desktopDriver() },
  mcpServers: readonly LocalMcpServer[] = [],
  pc: Omit<PcContext, 'roots'> = { enabled: false, driver: pcDriver() },
): HandlerContext {
  return {
    desktop,
    pc: { ...pc, roots },
    mcp: createMcpHost(mcpServers),
    roots,
    tasks,
    isExcluded: compileExcludes([...DEFAULT_EXCLUDES, ...exclude]),
    running: new Map(),
    workspacesDir,
  };
}

function parseQuery(params: unknown) {
  const parsed = fileQuerySchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { root, path }');
  return parsed.data;
}

async function listFiles(ctx: HandlerContext, params: unknown): Promise<ListFilesResult> {
  const q = parseQuery(params);
  const dir = await resolveInRoot(ctx.roots, q.root, q.path, ctx.isExcluded);
  if (!(await stat(dir.absolute)).isDirectory()) {
    throw new AgentError('not_a_directory', 'Not a folder');
  }
  const entries: FileEntry[] = [];
  for (const dirent of await readdir(dir.absolute, { withFileTypes: true })) {
    if (ctx.isExcluded(dirent.name)) continue;
    try {
      const full = path.join(dir.absolute, dirent.name);
      // Links and junctions are listed only when they lead somewhere inside the root.
      if (dirent.isSymbolicLink() && !isInside(dir.rootAbsolute, await realpath(full))) continue;
      const s = await stat(full);
      if (!s.isFile() && !s.isDirectory()) continue;
      entries.push({
        name: dirent.name,
        kind: s.isDirectory() ? 'directory' : 'file',
        size: s.isDirectory() ? 0 : s.size,
        modifiedAt: s.mtime.toISOString(),
      });
    } catch {
      // Broken link or no permission: leave it out.
    }
    if (entries.length >= MAX_ENTRIES) break;
  }
  entries.sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1,
  );
  return { path: dir.relative, entries };
}

async function readFile(ctx: HandlerContext, params: unknown): Promise<ReadFileResult> {
  const q = parseQuery(params);
  const file = await resolveInRoot(ctx.roots, q.root, q.path, ctx.isExcluded);
  const handle = await open(file.absolute, 'r');
  try {
    const s = await handle.stat();
    if (!s.isFile()) throw new AgentError('not_a_file', 'Not a file');
    if (s.size > MAX_READ_BYTES) {
      throw new AgentError(
        'too_large',
        `Files over ${MAX_READ_BYTES / 1024 / 1024} MB are not read`,
      );
    }
    const buffer = await handle.readFile();
    if (buffer.subarray(0, 8192).includes(0)) {
      throw new AgentError('binary_file', 'This is not a text file');
    }
    return {
      path: file.relative,
      content: buffer.toString('utf8'),
      size: s.size,
      modifiedAt: s.mtime.toISOString(),
    };
  } finally {
    await handle.close();
  }
}

/**
 * Lists files under a folder, depth first. Linked folders are not followed (no loops, no
 * escapes); excluded names and the request's `ignore` names are skipped at every level.
 */
async function walkFiles(ctx: HandlerContext, params: unknown): Promise<WalkResult> {
  const parsed = walkQuerySchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { root, path, ... }');
  const q = parsed.data;
  const start = await resolveInRoot(ctx.roots, q.root, q.path, ctx.isExcluded);
  if (!(await stat(start.absolute)).isDirectory()) {
    throw new AgentError('not_a_directory', 'Not a folder');
  }
  const ignored = compileExcludes(q.ignore);
  const extensions = q.extensions && new Set(q.extensions);
  const files: WalkResult['files'] = [];
  let truncated = false;

  const visit = async (absolute: string, relative: string): Promise<void> => {
    let dirents;
    try {
      dirents = await readdir(absolute, { withFileTypes: true });
    } catch {
      return; // No permission: skip this folder.
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (truncated) return;
      if (ctx.isExcluded(d.name) || ignored(d.name) || d.isSymbolicLink()) continue;
      const childAbs = path.join(absolute, d.name);
      const childRel = relative ? `${relative}/${d.name}` : d.name;
      if (d.isDirectory()) {
        await visit(childAbs, childRel);
      } else if (d.isFile()) {
        if (extensions && !extensions.has(path.extname(d.name).toLowerCase())) continue;
        if (files.length >= q.maxFiles) {
          truncated = true;
          return;
        }
        try {
          const s = await stat(childAbs);
          files.push({ path: childRel, size: s.size, modifiedAt: s.mtime.toISOString() });
        } catch {
          // Removed while walking: leave it out.
        }
      }
    }
  };
  await visit(start.absolute, start.relative);
  return { files, truncated };
}

/** A piece of any file (M44), for 3D models and other non-text files; up to 32 MB in all. */
async function readChunk(ctx: HandlerContext, params: unknown): Promise<FileChunkResult> {
  const parsed = fileChunkQuerySchema.safeParse(params);
  if (!parsed.success)
    throw new AgentError('bad_request', 'Expected { root, path, offset, length }');
  const q = parsed.data;
  const file = await resolveInRoot(ctx.roots, q.root, q.path, ctx.isExcluded);
  const handle = await open(file.absolute, 'r');
  try {
    const s = await handle.stat();
    if (!s.isFile()) throw new AgentError('not_a_file', 'Not a file');
    if (s.size > MAX_BINARY_BYTES) {
      throw new AgentError(
        'too_large',
        `Files over ${MAX_BINARY_BYTES / 1024 / 1024} MB are not sent`,
      );
    }
    const length = Math.max(0, Math.min(q.length, s.size - q.offset));
    const buffer = Buffer.alloc(length);
    const { bytesRead } = length
      ? await handle.read(buffer, 0, length, q.offset)
      : { bytesRead: 0 };
    return {
      path: file.relative,
      size: s.size,
      modifiedAt: s.mtime.toISOString(),
      offset: q.offset,
      data: buffer.subarray(0, bytesRead).toString('base64'),
    };
  } finally {
    await handle.close();
  }
}

const handlers: Record<AgentMethod, (ctx: HandlerContext, params: unknown) => Promise<unknown>> = {
  'fs.list': listFiles,
  'fs.read': readFile,
  'fs.walk': walkFiles,
  'fs.chunk': readChunk,
  'git.status': gitStatus,
  'git.log': gitLog,
  'git.show': gitShow,
  'git.diff': gitDiff,
  'git.commit': gitCommit,
  'git.switch': gitSwitch,
  'git.pull': gitPull,
  'git.push': gitPush,
  'task.run': runTask,
  'task.cancel': cancelTask,
  'workspace.create': workspaceCreate,
  'workspace.list': workspaceList,
  'workspace.read': workspaceRead,
  'workspace.write': workspaceWrite,
  'workspace.edit': workspaceEdit,
  'workspace.delete': workspaceDelete,
  'workspace.diff': workspaceDiff,
  'workspace.task': workspaceTask,
  'workspace.merge': workspaceMerge,
  'workspace.remove': workspaceRemove,
  'workflow.list': workflowList,
  'workflow.read': workflowRead,
  'workflow.run': workflowRun,
  'workflow.write': workflowWrite,
  'notes.create': notesCreate,
  'desktop.status': (ctx) => desktopStatus(ctx.desktop),
  'desktop.screenshot': (ctx, params) => desktopScreenshot(ctx.desktop, params),
  'desktop.act': (ctx, params) => desktopAct(ctx.desktop, params),
  'pc.act': (ctx, params) => pcAct(ctx.pc, params),
  'mcp.tools': (ctx, params) => ctx.mcp.tools(params),
  'mcp.call': (ctx, params) => ctx.mcp.call(params),
};

export function handle(ctx: HandlerContext, method: AgentMethod, params: unknown) {
  // Errors thrown before a handler's first await still end up as a rejected promise.
  return Promise.resolve().then(() => handlers[method](ctx, params));
}
