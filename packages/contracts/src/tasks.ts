import { z } from 'zod';
import type { AgentRun } from './agents.js';
import { type PlanStatus, STEP_STATUSES, type StepStatus } from './plans.js';
import { cronSchema } from './workflow-triggers.js';

/**
 * Tasks (Phase 10 · M54, TDR 0060): one piece of work for the owner, with one lifecycle, a
 * priority and a history. A task is either a plan (the orchestrator splits it over several
 * agents) or a single agent run. The plan or run does the work; the task tells where it stands.
 */

export const TASK_STATUSES = [
  /** Recorded, not started yet. */
  'pending',
  /** The orchestrator is drafting the plan. */
  'planning',
  /** Agents are chosen; no step has started yet (for example, waiting for a free slot). */
  'assigned',
  'running',
  /** The work is done and is being checked or merged. */
  'review',
  /** The owner decides: approve a plan, or merge changes. */
  'waiting_for_approval',
  'completed',
  'failed',
  'cancelled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Statuses after which nothing changes any more. */
export const TASK_DONE: readonly TaskStatus[] = ['completed', 'failed', 'cancelled'];
export const taskIsDone = (status: TaskStatus) => TASK_DONE.includes(status);

export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
/** Higher comes first. */
export const PRIORITY_RANK: Record<TaskPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
  urgent: 3,
};

export const TASK_KINDS = ['plan', 'run'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const TASK_LIMITS = { maxBudgetUsd: 50, maxTimeoutMin: 24 * 60 } as const;

export const taskSchema = z.object({
  id: z.uuid(),
  kind: z.enum(TASK_KINDS),
  title: z.string(),
  description: z.string(),
  projectId: z.uuid().nullable(),
  projectName: z.string().nullable(),
  /** The agent of a run; for a plan, the agents of its steps. */
  agents: z.array(z.string()),
  priority: z.enum(TASK_PRIORITIES),
  status: z.enum(TASK_STATUSES),
  planId: z.uuid().nullable(),
  runId: z.uuid().nullable(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  /** What the work cost so far: model calls of the plan and its runs, all tries together. */
  costUsd: z.number(),
  // Background work (M56).
  /** Try number `attempt` of at most `maxAttempts`; only temporary errors try again. */
  attempt: z.number().int(),
  maxAttempts: z.number().int(),
  /** Runs of earlier tries, oldest first. */
  earlierRuns: z.array(z.uuid()),
  /** It is stopped when it costs more than this. */
  budgetUsd: z.number(),
  /** It is stopped when it runs longer than this, in minutes. */
  timeoutMin: z.number().int(),
  /** Why the Command Center ended it, if it did. */
  endedBy: z.enum(['timeout', 'budget']).nullable(),
  /** The schedule that made it. */
  scheduleId: z.uuid().nullable(),
  startedAt: z.iso.datetime().nullable(),
  /** A queued task waits until this moment (a retry waits a little first). */
  notBefore: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type Task = z.infer<typeof taskSchema>;

export const TASK_EVENT_KINDS = [
  /** The task's status changed. */
  'status',
  /** A step of its plan changed. */
  'step',
  /** Its plan started without approval: every step only reads (the owner's rule). */
  'auto_started',
  /** Its run failed in a way that may pass (a busy model, a restart); it tries again (M56). */
  'retry',
  /** A schedule made it (M56). */
  'scheduled',
] as const;

export const taskEventSchema = z.object({
  id: z.uuid(),
  kind: z.enum(TASK_EVENT_KINDS),
  /** The task's status at that moment. */
  status: z.enum(TASK_STATUSES),
  step: z
    .object({
      number: z.number().int(),
      title: z.string(),
      agent: z.string(),
      status: z.enum(STEP_STATUSES),
    })
    .nullable(),
  /** Why it failed or was skipped, in the words of the run or plan. */
  reason: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type TaskEvent = z.infer<typeof taskEventSchema>;

export const createTaskRequestSchema = z.object({
  description: z.string().trim().min(1).max(20_000),
  title: z.string().trim().min(1).max(120).optional(),
  projectId: z.uuid(),
  /** One agent does it; left out, the orchestrator makes a plan. */
  agentId: z.uuid().optional(),
  repositoryId: z.uuid().optional(),
  priority: z.enum(TASK_PRIORITIES).default('normal'),
  /** Stop it when it costs more than this, USD (M56). */
  budgetUsd: z.number().min(0.01).max(TASK_LIMITS.maxBudgetUsd).default(5),
  /** Stop it when it runs longer than this, minutes (M56). */
  timeoutMin: z.number().int().min(1).max(TASK_LIMITS.maxTimeoutMin).default(120),
});
export type CreateTaskRequest = z.input<typeof createTaskRequestSchema>;

export const updateTaskRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    priority: z.enum(TASK_PRIORITIES),
    budgetUsd: z.number().min(0.01).max(TASK_LIMITS.maxBudgetUsd),
    timeoutMin: z.number().int().min(1).max(TASK_LIMITS.maxTimeoutMin),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateTaskRequest = z.input<typeof updateTaskRequestSchema>;

/** Start a failed or cancelled task again (M55): the same work, by the same or another agent. */
export const retryTaskRequestSchema = z.object({ agentId: z.uuid().optional() });
export type RetryTaskRequest = z.input<typeof retryTaskRequestSchema>;

export const listTasksQuerySchema = z.object({
  status: z.enum(TASK_STATUSES).optional(),
  /** Only tasks that are not done. */
  active: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const taskResponseSchema = z.object({ task: taskSchema });
export const taskDetailResponseSchema = z.object({
  task: taskSchema,
  events: z.array(taskEventSchema),
});
export type TaskDetail = z.infer<typeof taskDetailResponseSchema>;
export const listTasksResponseSchema = z.object({ tasks: z.array(taskSchema) });

/** Work that comes back (M56): a task made on a cron schedule, in the server's local time. */
export const taskScheduleSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string(),
  projectId: z.uuid(),
  projectName: z.string().nullable(),
  /** One agent does it; null: the orchestrator makes a plan each time. */
  agentId: z.uuid().nullable(),
  agentName: z.string().nullable(),
  repositoryId: z.uuid().nullable(),
  priority: z.enum(TASK_PRIORITIES),
  budgetUsd: z.number(),
  cron: z.string(),
  enabled: z.boolean(),
  nextRunAt: z.iso.datetime().nullable(),
  lastRunAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type TaskSchedule = z.infer<typeof taskScheduleSchema>;

export const createTaskScheduleRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(20_000),
  projectId: z.uuid(),
  agentId: z.uuid().optional(),
  repositoryId: z.uuid().optional(),
  priority: z.enum(TASK_PRIORITIES).default('normal'),
  budgetUsd: z.number().min(0.01).max(TASK_LIMITS.maxBudgetUsd).default(5),
  cron: cronSchema,
  enabled: z.boolean().default(true),
});
export type CreateTaskScheduleRequest = z.input<typeof createTaskScheduleRequestSchema>;

export const updateTaskScheduleRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(20_000),
    priority: z.enum(TASK_PRIORITIES),
    budgetUsd: z.number().min(0.01).max(TASK_LIMITS.maxBudgetUsd),
    cron: cronSchema,
    enabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateTaskScheduleRequest = z.input<typeof updateTaskScheduleRequestSchema>;

export const taskScheduleResponseSchema = z.object({ schedule: taskScheduleSchema });
export const listTaskSchedulesResponseSchema = z.object({
  schedules: z.array(taskScheduleSchema),
});

/** A title from a description: its first line, cut at 120 characters. */
export function taskTitle(description: string): string {
  const line = description.trim().split('\n')[0]?.trim() ?? '';
  return line.length > 120 ? `${line.slice(0, 117)}…` : line || 'Task';
}

/** Where a single agent run stands, as a task. */
export function taskStatusFromRun(
  run: Pick<AgentRun, 'status' | 'workspace' | 'selfChange'>,
): TaskStatus {
  if (run.status === 'running') return 'running';
  const ws = run.workspace;
  if (ws?.state === 'active') return 'running';
  if (ws?.state === 'review') {
    switch (ws.approvalStatus) {
      case 'pending':
        // A change to the Command Center itself is first checked against the owner's rule (M53).
        return run.selfChange && !run.selfChange.decision ? 'review' : 'waiting_for_approval';
      case 'running':
        return 'review';
      case 'succeeded':
        return 'completed';
      case 'rejected':
      case 'canceled':
        return 'cancelled';
      case 'expired':
      case 'failed':
        return 'failed';
      default:
        return 'review';
    }
  }
  if (run.status === 'succeeded') return 'completed';
  if (run.status === 'stopped') return 'cancelled';
  return 'failed';
}

/** Where a plan stands, as a task, from its own status and its steps'. */
export function taskStatusFromPlan(status: PlanStatus, steps: readonly StepStatus[]): TaskStatus {
  switch (status) {
    case 'planning':
      return 'planning';
    case 'draft':
      return 'waiting_for_approval';
    case 'succeeded':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'canceled':
      return 'cancelled';
    case 'running':
      if (steps.includes('running')) return 'running';
      if (steps.includes('review')) return 'waiting_for_approval';
      // Some steps done, the next not started yet: still running.
      if (steps.some((s) => s !== 'waiting')) return 'running';
      return 'assigned';
  }
}
