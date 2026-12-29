import { z } from 'zod';
import { gitTargetSchema } from './git.js';

/**
 * Agent workspaces (Phase 3 · M13): one Git worktree per agent run, created by the local agent in
 * its own data folder, on its own branch. Every request names the repository ({ root, path }) and
 * the workspace id; the agent checks that the worktree belongs to that repository, and that the
 * repository's folder allows Git writes, before it does anything.
 */

/** Largest file an agent may write in one call. */
export const MAX_WORKSPACE_WRITE_BYTES = 1024 * 1024;

export const workspaceIdSchema = z.uuid();

export const workspaceTargetSchema = gitTargetSchema.extend({ id: workspaceIdSchema });
export type WorkspaceTarget = z.infer<typeof workspaceTargetSchema>;

export const workspaceCreatedSchema = z.object({
  id: workspaceIdSchema,
  branch: z.string(),
  /** HEAD of the repository when the worktree was made. */
  base: z.string(),
  /** The branch the owner was on (where an approved merge goes). */
  targetBranch: z.string().nullable(),
});
export type WorkspaceCreated = z.infer<typeof workspaceCreatedSchema>;

const filePath = z.string().min(1).max(1000);

export const workspaceFileParamsSchema = workspaceTargetSchema.extend({
  file: z.string().max(1000).default(''),
});
export const workspaceWriteParamsSchema = workspaceTargetSchema.extend({
  file: filePath,
  content: z.string().max(MAX_WORKSPACE_WRITE_BYTES),
});
export const workspaceEditParamsSchema = workspaceTargetSchema.extend({
  file: filePath,
  oldText: z.string().min(1).max(MAX_WORKSPACE_WRITE_BYTES),
  newText: z.string().max(MAX_WORKSPACE_WRITE_BYTES),
});
export const workspaceTaskParamsSchema = workspaceTargetSchema.extend({
  runId: z.string().min(1).max(80),
  name: z.string().min(1).max(48),
});
export const workspaceMergeParamsSchema = workspaceTargetSchema.extend({
  /** Commit message for the run's changes. */
  message: z.string().min(1).max(5000),
  /** The reviewed diff (WorkspaceChanges.hash); anything else is refused as stale. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The branch the merge goes into; it must still be checked out. */
  targetBranch: z.string().min(1).max(250),
});
export type WorkspaceMergeParams = z.infer<typeof workspaceMergeParamsSchema>;

export const workspaceListSchema = z.object({
  entries: z.array(z.object({ name: z.string(), kind: z.enum(['file', 'directory']) })),
});
export const workspaceReadSchema = z.object({ file: z.string(), content: z.string() });
export const workspaceWriteResultSchema = z.object({ file: z.string(), bytes: z.number().int() });
