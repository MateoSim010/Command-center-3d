import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { type AgentTask, MAX_TASK_OUTPUT_BYTES, type TaskResult } from '@acc/contracts';
import { z } from 'zod';
import { AgentError, resolveInRoot } from './guard.js';
import type { HandlerContext } from './handlers.js';
import { killTree, taskEnv } from './proc.js';

/** At most this many tasks run at once on a computer. */
export const MAX_CONCURRENT_TASKS = 2;

export interface RunningTask {
  name: string;
  child: ChildProcess | null;
  stop: (reason: 'timeout' | 'canceled') => void;
}

const runSchema = z.object({ runId: z.string().min(1).max(64), name: z.string().min(1).max(48) });
const cancelSchema = z.object({ runId: z.string().min(1).max(64) });

/** Windows can only start .cmd/.bat files through cmd.exe, i.e. a shell; those are refused. */
export function needsShell(command: string): boolean {
  return /\.(cmd|bat)$/i.test(command);
}

/**
 * Runs a task from the agent's own config. The server names the task; the command line, folder
 * and time limit come only from the config. No shell, a scrubbed environment, output capped
 * (the end is kept), and the whole process tree is stopped on timeout or cancel.
 */
export async function runTask(ctx: HandlerContext, params: unknown): Promise<TaskResult> {
  const parsed = runSchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { runId, name }');
  const { runId, name } = parsed.data;
  const task = ctx.tasks.find((t) => t.name === name);
  if (!task) throw new AgentError('unknown_task', `No task named "${name}" on this computer`);
  return startTask(ctx, runId, task, async () => {
    const dir = await resolveInRoot(ctx.roots, task.root, task.cwd, ctx.isExcluded);
    return dir.absolute;
  });
}

/**
 * Runs a configured task. `folder` gives the folder to run in: the task's own folder, or the
 * same folder inside an agent run's worktree (workspaces.ts).
 */
export async function startTask(
  ctx: HandlerContext,
  runId: string,
  task: AgentTask,
  folder: () => Promise<string>,
  /** Extra environment variables (workflow input); never secrets from the agent's own env. */
  extraEnv: Record<string, string> = {},
): Promise<TaskResult> {
  const { name } = task;
  if (needsShell(task.command)) {
    throw new AgentError('bad_request', 'Tasks cannot run .cmd or .bat files (that needs a shell)');
  }
  if ([...ctx.running.values()].some((r) => r.name === name)) {
    throw new AgentError('busy', `"${name}" is already running`);
  }
  if (ctx.running.size >= MAX_CONCURRENT_TASKS) {
    throw new AgentError('busy', 'Too many tasks are running; wait for one to finish');
  }
  if (ctx.running.has(runId)) throw new AgentError('busy', 'This run already started');
  // Reserve the slot before the first await, so two requests cannot both pass the checks.
  let canceledEarly = false;
  ctx.running.set(runId, { name, child: null, stop: () => (canceledEarly = true) });
  let cwd: string;
  try {
    cwd = await folder();
    if (!(await stat(cwd)).isDirectory()) {
      throw new AgentError('not_a_directory', 'The task folder is not a folder');
    }
  } catch (err) {
    ctx.running.delete(runId);
    throw err;
  }

  const started = Date.now();
  return new Promise<TaskResult>((resolve, reject) => {
    const child = spawn(task.command, task.args, {
      cwd,
      env: { ...taskEnv(), ...extraEnv },
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let stopped: TaskResult['stopped'] = null;

    // Keep the most recent output: the end of a log is where failures are.
    const collect = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      while (size > MAX_TASK_OUTPUT_BYTES && chunks.length > 0) {
        const first = chunks[0] as Buffer;
        const excess = size - MAX_TASK_OUTPUT_BYTES;
        truncated = true;
        if (first.length <= excess) {
          chunks.shift();
          size -= first.length;
        } else {
          chunks[0] = first.subarray(excess);
          size -= excess;
        }
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const stop = (reason: 'timeout' | 'canceled') => {
      if (stopped) return;
      stopped = reason;
      killTree(child);
    };
    const timer = setTimeout(() => stop('timeout'), task.timeoutSec * 1000);
    ctx.running.set(runId, { name, child, stop });
    if (canceledEarly) stop('canceled');

    child.on('error', (err) => {
      clearTimeout(timer);
      ctx.running.delete(runId);
      reject(
        (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? new AgentError('not_found', `Command not found: ${task.command}`)
          : err,
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      ctx.running.delete(runId);
      resolve({
        exitCode: code,
        stopped,
        output: Buffer.concat(chunks).toString('utf8'),
        truncated,
        durationMs: Date.now() - started,
      });
    });
  });
}

export function cancelTask(ctx: HandlerContext, params: unknown): Promise<{ canceled: boolean }> {
  const parsed = cancelSchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Expected { runId }');
  const running = ctx.running.get(parsed.data.runId);
  running?.stop('canceled');
  return Promise.resolve({ canceled: running !== undefined });
}
