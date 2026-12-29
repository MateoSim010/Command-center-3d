import { z } from 'zod';
import { APPROVAL_STATUSES } from './git.js';
import { agentPerformanceSchema, reviewSchema } from './quality.js';
import { runSelfChangeSchema } from './self.js';

/**
 * Agents (Phase 3 · M12, spec §8.1): reusable specialists and agents the owner configures. An
 * agent is instructions, a model (or automatic choice) and the tools it may use. Every tool works
 * only inside the run's project. Tools that change files (M13) work only in the run's own Git
 * worktree; nothing reaches the owner's branch until they approve the merge.
 */
export const AGENT_TOOLS = [
  'list_project_folders',
  'search_notes',
  'read_note',
  'list_files',
  'read_file',
  'git_status',
  'git_log',
  'git_diff',
  'write_file',
  'edit_file',
  'delete_file',
  'view_changes',
  'run_check',
  'web_search',
  'read_web_page',
  'submit_report',
  'desktop_screenshot',
  'desktop_click',
  'desktop_type',
  'desktop_key',
  'desktop_scroll',
  'desktop_confirm',
  'list_decisions',
  'propose_decision',
  // The agent team (M55): work across the owner's projects, tables, and the content calendar.
  'list_tasks',
  'project_overview',
  'table_summary',
  'marketing_calendar',
  'draft_marketing_item',
  'marketing_numbers',
  // Memory (M57): agents may propose something to remember; the owner keeps it or not.
  'propose_memory',
] as const;
export const agentToolSchema = z.enum(AGENT_TOOLS);
export type AgentTool = z.infer<typeof agentToolSchema>;

/** Tools that change files. An agent with any of them works in a worktree of one repository. */
export const WRITE_TOOLS = [
  'write_file',
  'edit_file',
  'delete_file',
  'view_changes',
  'run_check',
] as const satisfies readonly AgentTool[];
export const usesWorkspace = (tools: readonly string[]) =>
  tools.some((t) => (WRITE_TOOLS as readonly string[]).includes(t));

/**
 * Web research tools (M27). An agent with these reaches the public web, so it gets no tool that
 * reads or changes the owner's files, notes or repositories: what it could read, it could also
 * send out in a search query or a web address (spec §10.4: browsing is not permission to upload).
 */
export const WEB_TOOLS = [
  'web_search',
  'read_web_page',
  'submit_report',
] as const satisfies readonly AgentTool[];
export const usesWeb = (tools: readonly string[]) =>
  tools.some((t) => t === 'web_search' || t === 'read_web_page');
/** True when the tools mix the web with the owner's own data, which is refused. */
export const mixesWebAndPrivate = (tools: readonly string[]) =>
  usesWeb(tools) && tools.some((t) => !(WEB_TOOLS as readonly string[]).includes(t));
export const WEB_MIX_MESSAGE =
  'An agent that uses the web cannot also read or change your files, notes or repositories.';

/**
 * Desktop control tools (M26): look at the owner's screen and click, type, press keys and scroll
 * there. The last resort after APIs, MCP, command-line tools and files (spec §16). An agent with
 * these gets no other tools: the screen can show anything the owner has open, and keeping desktop
 * agents to the desktop keeps that out of every other tool's reach.
 */
export const DESKTOP_TOOLS = [
  'desktop_screenshot',
  'desktop_click',
  'desktop_type',
  'desktop_key',
  'desktop_scroll',
  'desktop_confirm',
] as const satisfies readonly AgentTool[];

/**
 * A desktop agent always gets desktop_confirm (M52): even when the owner only watches, it asks
 * first before anything that sends, buys, deletes or cannot be undone.
 */
export const withDesktopConfirm = (tools: readonly AgentTool[]): AgentTool[] =>
  usesDesktop(tools) && !tools.includes('desktop_confirm')
    ? [...tools, 'desktop_confirm']
    : [...tools];
export const usesDesktop = (tools: readonly string[]) =>
  tools.some((t) => (DESKTOP_TOOLS as readonly string[]).includes(t));
/** True when desktop tools are mixed with any other tool, which is refused. */
export const mixesDesktop = (tools: readonly string[]) =>
  usesDesktop(tools) && tools.some((t) => !(DESKTOP_TOOLS as readonly string[]).includes(t));
export const DESKTOP_MIX_MESSAGE =
  'An agent that operates the desktop uses only desktop tools: no files, notes, repositories or web.';

/**
 * Integrations (M35): an agent may use tools of the owner's connected applications. Such an agent
 * gets no other tools: what it could read from the owner's files, notes, repositories, the web or
 * the screen, it could otherwise send to another application.
 */
export const MAX_AGENT_INTEGRATIONS = 10;
export const mixesIntegrations = (tools: readonly string[], integrations: readonly string[]) =>
  integrations.length > 0 && tools.length > 0;
export const INTEGRATION_MIX_MESSAGE =
  'An agent that uses integrations uses only their tools: no files, notes, repositories, web or desktop.';

/**
 * An agent that only reads (M54): no tool changes files, operates the screen or reaches another
 * application. A plan of only such agents may start without the owner's approval.
 */
export const onlyReads = (tools: readonly string[], integrations: readonly string[]) =>
  !usesWorkspace(tools) && !usesDesktop(tools) && integrations.length === 0;

export const agentSchema = z.object({
  id: z.uuid(),
  /** Built-in specialists have a fixed key ("researcher"); the owner's own agents have none. */
  builtin: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  /** A specific model id, or null for automatic choice per task. */
  model: z.string().nullable(),
  tools: z.array(agentToolSchema),
  /** Integrations whose allowed tools it may use (M35). */
  integrations: z.array(z.uuid()),
  /** How it has done (spec §8.6 agent performance, M15). */
  stats: agentPerformanceSchema,
  /** Paused by the owner (M55): it starts no new work until resumed; its plan steps wait. */
  pausedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Agent = z.infer<typeof agentSchema>;

const uniqueTools = z
  .array(agentToolSchema)
  .max(AGENT_TOOLS.length)
  .refine((t) => new Set(t).size === t.length, 'Each tool once');

const agentFields = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300),
  instructions: z.string().trim().min(1).max(20_000),
  model: z.string().trim().min(1).max(200).nullable(),
  tools: uniqueTools
    .refine((t) => !mixesWebAndPrivate(t), WEB_MIX_MESSAGE)
    .refine((t) => !mixesDesktop(t), DESKTOP_MIX_MESSAGE),
  integrations: z
    .array(z.uuid())
    .max(MAX_AGENT_INTEGRATIONS)
    .refine((ids) => new Set(ids).size === ids.length, 'Each integration once'),
};

export const createAgentRequestSchema = z
  .object({
    ...agentFields,
    description: agentFields.description.default(''),
    model: agentFields.model.default(null),
    integrations: agentFields.integrations.default([]),
  })
  .refine((a) => !mixesIntegrations(a.tools, a.integrations), {
    message: INTEGRATION_MIX_MESSAGE,
    path: ['integrations'],
  });
export type CreateAgentRequest = z.input<typeof createAgentRequestSchema>;

/** Only the fields sent change: no defaults here, so a missing field is never emptied. */
export const updateAgentRequestSchema = z
  .object(agentFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateAgentRequest = z.input<typeof updateAgentRequestSchema>;

export const oneAgentResponseSchema = z.object({ agent: agentSchema });
export const listAgentsResponseSchema = z.object({ agents: z.array(agentSchema) });

// ── Runs ───────────────────────────────────────────────────────────────────────────────────

export const RUN_STATUSES = ['running', 'succeeded', 'failed', 'stopped', 'interrupted'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Limits a run cannot exceed (the owner picks lower ones per run). */
export const RUN_LIMITS = { maxSteps: 50, maxBudgetUsd: 20 } as const;

export const startRunRequestSchema = z.object({
  /** The project it works for; may be left out for an agent that only operates the screen (M52). */
  projectId: z.uuid().optional(),
  task: z.string().trim().min(1).max(20_000),
  /** Model turns at most; each turn may call several tools. */
  maxSteps: z.number().int().min(1).max(RUN_LIMITS.maxSteps).default(20),
  /** Spending limit for this run, USD. */
  budgetUsd: z.number().min(0.01).max(RUN_LIMITS.maxBudgetUsd).default(1),
  /** The project's repository to work in; required when the agent can change files. */
  repositoryId: z.uuid().optional(),
  /** The computer to operate; required when the agent controls a desktop (M26). */
  deviceId: z.uuid().optional(),
  /** Desktop control: ask before every action (step, the default) or let it act (watch). */
  desktopMode: z.enum(['step', 'watch']).default('step'),
});
export type StartRunRequest = z.input<typeof startRunRequestSchema>;

/** One changed file in a run's worktree. */
export const changedFileSchema = z.object({
  path: z.string(),
  /** Git's status letter: A added, M modified, D deleted, R renamed. */
  status: z.string(),
  additions: z.number().int().nullable(),
  deletions: z.number().int().nullable(),
});
export type ChangedFile = z.infer<typeof changedFileSchema>;

/** Everything a run changed, against the commit its worktree started from. */
export const workspaceChangesSchema = z.object({
  base: z.string(),
  files: z.array(changedFileSchema),
  /** The unified diff, cut at MAX_DIFF_BYTES. */
  patch: z.string(),
  truncated: z.boolean(),
  /** SHA-256 of the full diff: a merge only goes ahead for exactly what was reviewed. */
  hash: z.string(),
});
export type WorkspaceChanges = z.infer<typeof workspaceChangesSchema>;

export const WORKSPACE_STATES = [
  /** The run is working in it. */
  'active',
  /** The run ended with changes: waiting for the owner (see the approval). */
  'review',
  /** The run ended without changes; the worktree was removed. */
  'empty',
  /** Removed without merging (run failed early, or discarded). */
  'removed',
] as const;

export const runWorkspaceSchema = z.object({
  repositoryId: z.uuid().nullable(),
  repositoryLabel: z.string().nullable(),
  /** The run's own branch, e.g. acc/1a2b3c4d5e6f. */
  branch: z.string(),
  /** The commit the worktree started from. */
  base: z.string(),
  state: z.enum(WORKSPACE_STATES),
  changes: workspaceChangesSchema.nullable(),
  /** The merge approval, once the run ended with changes. */
  approvalId: z.uuid().nullable(),
  approvalStatus: z.enum(APPROVAL_STATUSES).nullable(),
  /** Why the merge failed, if it did. */
  approvalError: z.string().nullable(),
});
export type RunWorkspace = z.infer<typeof runWorkspaceSchema>;

export const agentRunSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid().nullable(),
  agentName: z.string(),
  projectId: z.uuid().nullable(),
  projectName: z.string().nullable(),
  task: z.string(),
  status: z.enum(RUN_STATUSES),
  model: z.string().nullable(),
  /** Why this model (automatic choice), shown with the run. */
  modelReason: z.string().nullable(),
  steps: z.number().int(),
  maxSteps: z.number().int(),
  costUsd: z.number(),
  budgetUsd: z.number(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  /** The final answer, when the run succeeded. */
  result: z.string().nullable(),
  /** Why it failed or stopped, in plain words. */
  error: z.string().nullable(),
  /** The run's Git worktree, for agents that change files. */
  workspace: runWorkspaceSchema.nullable(),
  /** The owner's rating of the run (M15). */
  feedback: z.object({ rating: z.enum(['up', 'down']), note: z.string().nullable() }).nullable(),
  /** A change to the Command Center itself (M53): how its merge was decided, once it was. */
  selfChange: runSelfChangeSchema.nullable(),
  /** It failed in a way that may pass by itself (a busy model, a restart): it may try again (M56). */
  retryable: z.boolean(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type AgentRun = z.infer<typeof agentRunSchema>;

/** One entry of a run's timeline. */
export const runEventSchema = z.object({
  seq: z.number().int(),
  kind: z.enum(['note', 'tool', 'answer', 'error']),
  /** note/answer/error: the text. */
  text: z.string().nullable(),
  /** tool: which tool, with what input, and what came back. */
  tool: z.string().nullable(),
  input: z.unknown().optional(),
  output: z.string().nullable(),
  isError: z.boolean(),
  durationMs: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
});
export type RunEvent = z.infer<typeof runEventSchema>;

export const listRunsQuerySchema = z.object({
  status: z.enum(RUN_STATUSES).optional(),
  agentId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const runResponseSchema = z.object({ run: agentRunSchema });
export const runDetailResponseSchema = z.object({
  run: agentRunSchema,
  events: z.array(runEventSchema),
  /** The latest independent review of the run's work (M15). */
  review: reviewSchema.nullable(),
});
export const listRunsResponseSchema = z.object({ runs: z.array(agentRunSchema) });
