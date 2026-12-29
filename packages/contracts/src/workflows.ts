import { z } from 'zod';
import { gitTargetSchema } from './git.js';

/**
 * Workflows (Phase 4 · M16, spec §14.3): code that runs without an AI. A workflow is a script in
 * the `workflows/` folder of a linked repository, in a folder where the owner turned workflows on
 * in the local agent's config. The computer only runs code that is on the computer; the server
 * names the file and the exact version (SHA-256) the owner approved, and the agent refuses
 * anything else. Each new version needs the owner's approval once before it may run.
 */

/** Where workflows live inside a repository. */
export const WORKFLOWS_DIR = 'workflows';
export const WORKFLOW_LANGUAGES = ['typescript', 'javascript', 'python'] as const;
export type WorkflowLanguage = (typeof WORKFLOW_LANGUAGES)[number];

/** File name → language; anything else in the folder is ignored. */
export function workflowLanguage(file: string): WorkflowLanguage | null {
  if (/\.(ts|mts)$/.test(file)) return 'typescript';
  if (/\.(js|mjs|cjs)$/.test(file)) return 'javascript';
  if (/\.py$/.test(file)) return 'python';
  return null;
}

export const WORKFLOW_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
/** Largest workflow script the agent reads or shows. */
export const MAX_WORKFLOW_BYTES = 256 * 1024;
/** Largest input (JSON) passed to a run. */
export const MAX_WORKFLOW_INPUT_BYTES = 32 * 1024;
export const WORKFLOW_TIMEOUT = { defaultSec: 300, maxSec: 3600 } as const;
/** A line a workflow prints to hand back its result: `::result::{"ok":true}`. */
export const RESULT_MARKER = '::result::';

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const fileName = z.string().regex(WORKFLOW_FILE_PATTERN);

export const workflowFileSchema = z.object({
  /** File name inside `workflows/`, e.g. "daily-report.ts". */
  file: z.string(),
  language: z.enum(WORKFLOW_LANGUAGES),
  /** SHA-256 of the file: the version. */
  hash: sha256,
  size: z.number().int(),
  /** The first comment line of the file. */
  description: z.string().nullable(),
});
export type WorkflowFile = z.infer<typeof workflowFileSchema>;

// ── Local agent requests ───────────────────────────────────────────────────────────────────

export const workflowListResultSchema = z.object({
  /** Workflows are turned on for this folder in the agent's config. */
  enabled: z.boolean(),
  workflows: z.array(workflowFileSchema),
});
export type WorkflowListResult = z.infer<typeof workflowListResultSchema>;

export const workflowReadParamsSchema = gitTargetSchema.extend({ file: fileName });
export const workflowReadResultSchema = workflowFileSchema.extend({ content: z.string() });
export type WorkflowSource = z.infer<typeof workflowReadResultSchema>;

/** Writes one workflow file (Phase 4 · M18, the Studio): only in `workflows/`, only when on. */
export const workflowWriteParamsSchema = gitTargetSchema.extend({
  file: fileName,
  content: z.string().max(MAX_WORKFLOW_BYTES),
  /** The version the edit started from; null for a new file. A different file is not replaced. */
  baseHash: sha256.nullable(),
});

export const saveWorkflowRequestSchema = z.object({
  content: z.string().max(MAX_WORKFLOW_BYTES),
  baseHash: sha256.nullable(),
});
export type SaveWorkflowRequest = z.input<typeof saveWorkflowRequestSchema>;
export const saveWorkflowResponseSchema = z.object({ workflow: workflowFileSchema });

/** AI-assisted writing: the model drafts code; the owner reviews, saves and approves it. */
export const draftWorkflowRequestSchema = z.object({
  file: fileName,
  instructions: z.string().trim().min(1).max(4000),
  /** The code in the editor now, to change rather than start over. */
  current: z.string().max(MAX_WORKFLOW_BYTES).optional(),
});
export type DraftWorkflowRequest = z.input<typeof draftWorkflowRequestSchema>;
export const workflowDraftSchema = z.object({
  code: z.string(),
  summary: z.string(),
  model: z.string(),
  costUsd: z.number(),
});
export type WorkflowDraft = z.infer<typeof workflowDraftSchema>;

export const workflowRunParamsSchema = gitTargetSchema.extend({
  file: fileName,
  /** The approved version; the agent refuses to run any other content. */
  hash: sha256,
  runId: z.string().min(1).max(64),
  /** JSON text given to the script in ACC_WORKFLOW_INPUT. */
  input: z.string().max(MAX_WORKFLOW_INPUT_BYTES),
  timeoutSec: z.number().int().min(1).max(WORKFLOW_TIMEOUT.maxSec),
});
export type WorkflowRunParams = z.infer<typeof workflowRunParamsSchema>;

// ── API ────────────────────────────────────────────────────────────────────────────────────

export const WORKFLOW_RUN_STATUSES = [
  /** The version waits for the owner's approval; it starts once approved. */
  'awaiting_approval',
  'running',
  'succeeded',
  'failed',
  'canceled',
  /** The server restarted while it ran. */
  'interrupted',
] as const;
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

/** What started a run: the owner, a schedule, a webhook, or a retry of an earlier run. */
export const WORKFLOW_RUN_TRIGGERS = ['manual', 'schedule', 'webhook', 'retry'] as const;
export type WorkflowRunTrigger = (typeof WORKFLOW_RUN_TRIGGERS)[number];

export const workflowSchema = workflowFileSchema.extend({
  repositoryId: z.uuid(),
  repositoryLabel: z.string(),
  projectId: z.uuid().nullable(),
  /** This exact version was approved and may run. */
  approved: z.boolean(),
  lastRun: z
    .object({ id: z.uuid(), status: z.enum(WORKFLOW_RUN_STATUSES), createdAt: z.iso.datetime() })
    .nullable(),
});
export type Workflow = z.infer<typeof workflowSchema>;

export const listWorkflowsResponseSchema = z.object({
  workflows: z.array(workflowSchema),
  /** Repositories where workflows are on: new workflows can be created there. */
  repositories: z.array(z.object({ repositoryId: z.uuid(), repositoryLabel: z.string() })),
  /** Repositories whose computer is offline, or where workflows are off. */
  unavailable: z.array(
    z.object({
      repositoryId: z.uuid(),
      repositoryLabel: z.string(),
      reason: z.enum(['offline', 'disabled', 'error']),
    }),
  ),
});

export const workflowSourceResponseSchema = z.object({
  workflow: workflowSchema,
  content: z.string(),
  /** The code of the last version the owner approved, to compare with (null: none yet). */
  approvedContent: z.string().nullable(),
  /** What writing it with AI cost so far; running it costs no AI. */
  devCostUsd: z.number(),
});

export const startWorkflowRunRequestSchema = z.object({
  file: fileName,
  /** The version the owner looked at; refused if the file changed since. */
  hash: sha256,
  /** Any JSON value; given to the script as text. */
  input: z.unknown().optional(),
  timeoutSec: z.number().int().min(1).max(WORKFLOW_TIMEOUT.maxSec).optional(),
});
export type StartWorkflowRunRequest = z.input<typeof startWorkflowRunRequestSchema>;

export const workflowRunSchema = z.object({
  id: z.uuid(),
  repositoryId: z.uuid().nullable(),
  repositoryLabel: z.string().nullable(),
  projectId: z.uuid().nullable(),
  file: z.string(),
  hash: z.string(),
  trigger: z.enum(WORKFLOW_RUN_TRIGGERS),
  triggerId: z.uuid().nullable(),
  /** 1 for the first attempt; a retry counts up. */
  attempt: z.number().int(),
  maxAttempts: z.number().int(),
  /** The run this one retries. */
  retryOf: z.uuid().nullable(),
  /** When a failed or interrupted run will be tried again; null when it will not. */
  nextRetryAt: z.iso.datetime().nullable(),
  status: z.enum(WORKFLOW_RUN_STATUSES),
  input: z.unknown(),
  /** What the script printed after RESULT_MARKER (parsed as JSON when it is JSON). */
  result: z.unknown(),
  output: z.string().nullable(),
  truncated: z.boolean(),
  exitCode: z.number().int().nullable(),
  error: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  approvalId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type WorkflowRun = z.infer<typeof workflowRunSchema>;
export const workflowRunResponseSchema = z.object({ run: workflowRunSchema });
export const listWorkflowRunsResponseSchema = z.object({ runs: z.array(workflowRunSchema) });

/** The result line a script printed last, if any. */
export function parseWorkflowResult(output: string): unknown {
  const lines = output.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? '';
    const at = line.indexOf(RESULT_MARKER);
    if (at === -1) continue;
    const text = line.slice(at + RESULT_MARKER.length).trim();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return null;
}
