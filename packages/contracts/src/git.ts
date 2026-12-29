import { z } from 'zod';
import { riskSchema } from './quality.js';

/**
 * Git through the local agent (Phase 2 · M9). Reads (status, history, diffs) answer at once.
 * Writes (commit, switch branch, pull, push) and local tasks are never run straight from a
 * request: they become an approval that the owner reviews and approves in the app, and the agent
 * only performs them where its own config allows it.
 */

/** A repository is addressed like any folder: allowed folder + path inside it. */
export const gitTargetSchema = z.object({
  root: z.string().min(1).max(64),
  path: z.string().max(1024).default(''),
});

/** A full or abbreviated commit id. */
export const commitIdSchema = z.string().regex(/^[0-9a-f]{4,64}$/, 'Invalid commit id');

/** Repository-relative, "/"-separated file path as Git prints it. */
const repoPath = z.string().min(1).max(4096);

/** Branch names: Git's rules are checked again by the agent (`git check-ref-format`). */
export const branchNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+$/, 'Use letters, digits, ".", "_", "-" or "/"')
  .refine((b) => !b.startsWith('-') && !b.startsWith('/'), 'Invalid branch name');

// ── Status ──────────────────────────────────────────────────────────────────────────────────

/** One changed file, from `git status --porcelain=v2`. */
export const gitFileChangeSchema = z.object({
  path: repoPath,
  /** For renames and copies: the old path. */
  origPath: repoPath.nullable(),
  /** Staged (index) and unstaged (work tree) state letters, "." when unchanged; "?" untracked. */
  index: z.string().length(1),
  worktree: z.string().length(1),
  kind: z.enum(['added', 'modified', 'deleted', 'renamed', 'untracked', 'conflicted', 'other']),
  /** Hash of the file as it is on disk now (null when deleted). Binds a commit to what was seen. */
  blob: z.string().nullable(),
});
export type GitFileChange = z.infer<typeof gitFileChangeSchema>;

export const gitStatusSchema = z.object({
  /** Folder name of the repository (its top level). */
  name: z.string(),
  /** Current branch; null when HEAD is detached. */
  branch: z.string().nullable(),
  /** Current commit; null in a repository without commits. */
  head: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  branches: z.array(z.string()),
  files: z.array(gitFileChangeSchema),
  /** True when there were more changed files than listed. */
  truncated: z.boolean(),
  /** Git writes are allowed for this folder in the agent's config. */
  writable: z.boolean(),
});
export type GitStatus = z.infer<typeof gitStatusSchema>;

// ── History ─────────────────────────────────────────────────────────────────────────────────

export const gitLogQuerySchema = z.object({
  skip: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const gitCommitSummarySchema = z.object({
  id: z.string(),
  shortId: z.string(),
  author: z.string(),
  date: z.iso.datetime({ offset: true }),
  subject: z.string(),
});
export type GitCommitSummary = z.infer<typeof gitCommitSummarySchema>;

export const gitLogSchema = z.object({
  commits: z.array(gitCommitSummarySchema),
  /** True when older commits exist beyond this page. */
  more: z.boolean(),
});
export type GitLog = z.infer<typeof gitLogSchema>;

export const gitCommitDetailSchema = gitCommitSummarySchema.extend({
  body: z.string(),
  parents: z.array(z.string()),
  files: z.array(
    z.object({ path: repoPath, origPath: repoPath.nullable(), status: z.string().max(4) }),
  ),
});
export type GitCommitDetail = z.infer<typeof gitCommitDetailSchema>;

// ── Diffs ───────────────────────────────────────────────────────────────────────────────────

export const gitDiffQuerySchema = z.object({
  /** A changed file in the work tree, or a file of `commit`. */
  file: repoPath,
  /** Without it: the file's uncommitted changes against HEAD. */
  commit: commitIdSchema.optional(),
});

export const MAX_DIFF_BYTES = 512 * 1024;

export const gitDiffSchema = z.object({
  file: z.string(),
  /** Unified diff text; empty when nothing differs. */
  patch: z.string(),
  binary: z.boolean(),
  truncated: z.boolean(),
});
export type GitDiff = z.infer<typeof gitDiffSchema>;

// ── Writes (the parameters of an approval) ──────────────────────────────────────────────────

export const gitCommitParamsSchema = z.object({
  message: z.string().trim().min(1, 'Write a commit message').max(5000),
  /** The files to commit, each with the hash it had when it was reviewed. */
  files: z
    .array(z.object({ path: repoPath, blob: z.string().max(64).nullable() }))
    .min(1, 'Choose at least one file')
    .max(1000),
  /** HEAD when the changes were reviewed; the commit is refused if it moved. */
  expectedHead: z.string().max(64).nullable(),
});
export type GitCommitParams = z.infer<typeof gitCommitParamsSchema>;

export const gitSwitchParamsSchema = z.object({
  branch: branchNameSchema,
  /** Create the branch from the current commit. */
  create: z.boolean().default(false),
});
export type GitSwitchParams = z.input<typeof gitSwitchParamsSchema>;

export const gitPushParamsSchema = z.object({
  branch: branchNameSchema,
  /** The commit that was reviewed; the push is refused if HEAD moved. Never forced. */
  expectedHead: z.string().max(64),
});
export type GitPushParams = z.infer<typeof gitPushParamsSchema>;

export const gitWriteResultSchema = z.object({
  /** HEAD after the operation. */
  head: z.string().nullable(),
  branch: z.string().nullable(),
  /** Git's own output, trimmed. */
  output: z.string(),
});
export type GitWriteResult = z.infer<typeof gitWriteResultSchema>;

// ── Tasks ───────────────────────────────────────────────────────────────────────────────────

export const MAX_TASK_OUTPUT_BYTES = 256 * 1024;

export const taskResultSchema = z.object({
  exitCode: z.number().int().nullable(),
  /** Why it ended early, if it did. */
  stopped: z.enum(['timeout', 'canceled']).nullable(),
  /** Standard output and error, interleaved; the end is kept when it is too long. */
  output: z.string(),
  truncated: z.boolean(),
  durationMs: z.number().int().nonnegative(),
});
export type TaskResult = z.infer<typeof taskResultSchema>;

// ── Approvals ───────────────────────────────────────────────────────────────────────────────

export const APPROVAL_KINDS = [
  'git.commit',
  'git.switch',
  'git.pull',
  'git.push',
  'task.run',
  /** Merge an agent run's worktree into the owner's branch (Phase 3 · M13). */
  'agent.merge',
  /** Approve a new version of a workflow before it may run (Phase 4 · M16). */
  'workflow.approve',
] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export const APPROVAL_STATUSES = [
  'pending',
  'rejected',
  'expired',
  'running',
  'succeeded',
  'failed',
  'canceled',
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** Pending approvals lapse after this long. */
export const APPROVAL_TTL_MS = 60 * 60 * 1000;
/** A run's changes wait longer for review: the work is done and costs nothing to keep. */
export const MERGE_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const approvalSchema = z.object({
  id: z.uuid(),
  kind: z.enum(APPROVAL_KINDS),
  status: z.enum(APPROVAL_STATUSES),
  projectId: z.uuid().nullable(),
  resourceId: z.uuid().nullable(),
  resourceLabel: z.string().nullable(),
  deviceId: z.uuid(),
  /** One line: what will happen, e.g. "Commit 3 files to main". */
  summary: z.string(),
  /** How risky this is and why; decides how much confirmation approving needs (M15). */
  risk: riskSchema,
  /** Exactly what will be sent to the agent, shown for review. */
  params: z.record(z.string(), z.unknown()),
  /** Git or task result once it ran. */
  result: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const listApprovalsQuerySchema = z.object({
  resourceId: z.uuid().optional(),
  status: z.enum(APPROVAL_STATUSES).optional(),
  kind: z.enum(APPROVAL_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type ListApprovalsQuery = z.input<typeof listApprovalsQuerySchema>;

export const approvalResponseSchema = z.object({ approval: approvalSchema });
export const listApprovalsResponseSchema = z.object({ approvals: z.array(approvalSchema) });

export const repositoryTasksResponseSchema = z.object({
  /** Tasks the device allows in this repository's folder; empty while it is offline. */
  tasks: z.array(
    z.object({
      name: z.string(),
      command: z.string(),
      args: z.array(z.string()),
      cwd: z.string(),
      timeoutSec: z.number().int(),
    }),
  ),
  online: z.boolean(),
});
export type RepositoryTasks = z.infer<typeof repositoryTasksResponseSchema>;
