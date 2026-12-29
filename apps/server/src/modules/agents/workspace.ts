import {
  type AgentMethod,
  taskResultSchema,
  type WorkspaceChanges,
  workspaceChangesSchema,
  workspaceCreatedSchema,
  workspaceListSchema,
  workspaceReadSchema,
  workspaceWriteResultSchema,
} from '@acc/contracts';
import type { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { AgentHub } from '../devices/hub.js';

/** A run's worktree: which computer, which repository folder, which workspace id (= run id). */
export interface WorkspaceRef {
  ownerId: string;
  deviceId: string;
  resourceId: string;
  label: string;
  root: string;
  path: string;
  id: string;
}

const TIMEOUT_MS = 60_000;

export type Workspaces = ReturnType<typeof createWorkspaces>;

/**
 * Talks to the local agent about a run's worktree (M13). The agent enforces everything that
 * matters (Git writes allowed, paths inside the worktree, excluded names); answers are validated
 * here before use.
 */
export function createWorkspaces(hub: Pick<AgentHub, 'request' | 'status'>) {
  async function call<T>(
    ws: WorkspaceRef,
    method: AgentMethod,
    params: Record<string, unknown>,
    schema: z.ZodType<T>,
    timeoutMs = TIMEOUT_MS,
  ): Promise<T> {
    const raw = await hub.request(
      { id: ws.deviceId, ownerId: ws.ownerId },
      method,
      { root: ws.root, path: ws.path, id: ws.id, ...params },
      timeoutMs,
    );
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(502, 'device_bad_response', 'The device sent an invalid answer');
    }
    return parsed.data;
  }

  return {
    create: (ws: WorkspaceRef) => call(ws, 'workspace.create', {}, workspaceCreatedSchema),
    list: (ws: WorkspaceRef, file: string) =>
      call(ws, 'workspace.list', { file }, workspaceListSchema),
    read: (ws: WorkspaceRef, file: string) =>
      call(ws, 'workspace.read', { file }, workspaceReadSchema),
    write: (ws: WorkspaceRef, file: string, content: string) =>
      call(ws, 'workspace.write', { file, content }, workspaceWriteResultSchema),
    edit: (ws: WorkspaceRef, file: string, oldText: string, newText: string) =>
      call(ws, 'workspace.edit', { file, oldText, newText }, workspaceWriteResultSchema),
    remove: (ws: WorkspaceRef, file: string) =>
      call(ws, 'workspace.delete', { file }, workspaceWriteResultSchema),
    diff: (ws: WorkspaceRef): Promise<WorkspaceChanges> =>
      call(ws, 'workspace.diff', {}, workspaceChangesSchema),
    /** Removes the worktree and its branch. */
    discard: (ws: WorkspaceRef) =>
      hub.request({ id: ws.deviceId, ownerId: ws.ownerId }, 'workspace.remove', {
        root: ws.root,
        path: ws.path,
        id: ws.id,
      }),
    /** Tasks the computer allows in this repository's folder (tests, linters). */
    checks: (ws: WorkspaceRef) => hub.status(ws.deviceId).tasks.filter((t) => t.root === ws.root),
    async check(ws: WorkspaceRef, name: string, runId: string) {
      const task = hub.status(ws.deviceId).tasks.find((t) => t.name === name && t.root === ws.root);
      if (!task) throw new AppError(404, 'unknown_task', `No check named "${name}"`);
      return call(
        ws,
        'workspace.task',
        { name, runId },
        taskResultSchema,
        (task.timeoutSec + 30) * 1000,
      );
    },
  };
}
