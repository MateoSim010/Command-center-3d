import {
  type AgentRun,
  createTaskRequestSchema,
  createTaskScheduleRequestSchema,
  nextCronTime,
  RUN_LIMITS,
  type TaskSchedule,
  updateTaskScheduleRequestSchema,
  listTasksQuerySchema,
  retryTaskRequestSchema,
  type PlanDetail,
  type Task,
  type TaskDetail,
  type TaskPriority,
  type TaskStatus,
  taskIsDone,
  taskStatusFromPlan,
  taskStatusFromRun,
  taskTitle,
  TASK_DONE,
  updateTaskRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { AppError } from '../../http/errors.js';
import type { Notify, Resolve } from '../notifications/service.js';
import type { PlanService } from '../agents/plans.js';
import type { AgentService } from '../agents/service.js';
import type { AuditService } from '../audit/service.js';
import type { GitService } from '../git/service.js';

const {
  tasks,
  taskEvents,
  taskSchedules,
  projects,
  projectResources,
  agents: agentsTable,
  agentRuns,
  plans,
  planSteps,
} = schema;

type TaskRow = typeof tasks.$inferSelect;
type EventInsert = typeof taskEvents.$inferInsert;

const taskNotFound = () => new AppError(404, 'not_found', 'Task not found');
const scheduleNotFound = () => new AppError(404, 'not_found', 'Schedule not found');
/** The first retry waits this long; each next one twice as long. */
export const RETRY_DELAY_MS = 30_000;
/** The worker looks for due schedules, time limits and queued work this often by default. */
export const TASK_WORKER_MS = 15_000;
const PRIORITY_ORDER = sql`case ${tasks.priority} when 'urgent' then 0 when 'high' then 1 when 'low' then 3 else 2 end`;

/** Why the Command Center ended a task, in plain words. */
export function endedMessage(task: Pick<TaskRow, 'endedBy' | 'timeoutMin' | 'budgetUsd'>) {
  return task.endedBy === 'timeout'
    ? `Stopped: it ran longer than its time limit (${task.timeoutMin} minutes).`
    : `Stopped: it cost more than its budget ($${task.budgetUsd.toFixed(2)}).`;
}
/** The result of a plan: the results of its last steps, at most this long. */
const MAX_RESULT = 20_000;
/** Tasks for older plans and runs, made once at start-up (newest first). */
const BACKFILL_LIMIT = 200;

/** What a task looks like now, worked out from its plan or run. */
interface Snapshot {
  status: TaskStatus;
  agents: string[];
  result: string | null;
  error: string | null;
  costUsd: number;
  seen: Record<string, string>;
  events: Omit<EventInsert, 'taskId'>[];
}

/** The task as its run says it is. */
export function runSnapshot(run: AgentRun, previous: TaskStatus): Snapshot {
  const status = taskStatusFromRun(run);
  const error =
    status === 'failed' || status === 'cancelled'
      ? (run.error ?? run.workspace?.approvalError ?? null)
      : null;
  return {
    status,
    agents: [run.agentName],
    result: run.result,
    error,
    costUsd: run.costUsd,
    seen: {},
    events: status !== previous ? [{ kind: 'status', status, reason: error }] : [],
  };
}

/** The task as its plan says it is; each step that changed since `seen` becomes an event. */
export function planSnapshot(
  detail: PlanDetail,
  previous: { status: TaskStatus; seen: Record<string, string> },
): Snapshot {
  const { plan, steps } = detail;
  const status = taskStatusFromPlan(
    plan.status,
    steps.map((s) => s.status),
  );
  const events: Snapshot['events'] = [];
  const seen: Record<string, string> = {};
  for (const step of steps) {
    seen[step.id] = step.status;
    const before = previous.seen[step.id] ?? 'waiting';
    if (step.status === before) continue;
    events.push({
      kind: 'step',
      status,
      step: {
        number: step.position + 1,
        title: step.title,
        agent: step.agentName,
        status: step.status,
      },
      reason: ['failed', 'skipped', 'waiting'].includes(step.status) ? step.note : null,
    });
  }
  if (status !== previous.status) {
    // After the steps: "step 2 succeeded", then "completed".
    events.push({ kind: 'status', status, reason: status === 'failed' ? plan.error : null });
  }
  // Steps nobody builds on hold the outcome.
  const used = new Set(steps.flatMap((s) => s.dependsOn));
  const last = steps.filter((s) => !used.has(s.position) && s.run?.result);
  const result = last.length
    ? last
        .map((s) => (last.length === 1 ? s.run?.result : `## ${s.title}\n\n${s.run?.result}`))
        .join('\n\n')
        .slice(0, MAX_RESULT)
    : null;
  const failed = steps.filter((s) => s.status === 'failed');
  const error =
    status === 'failed'
      ? (plan.error ??
        (failed.map((s) => `${s.position + 1}. ${s.title}: ${s.note ?? 'failed'}`).join('\n') ||
          null))
      : null;
  return {
    status,
    agents: [...new Set(steps.map((s) => s.agentName))],
    result,
    error,
    costUsd: plan.planningCostUsd + steps.reduce((sum, s) => sum + (s.run?.costUsd ?? 0), 0),
    seen,
    events,
  };
}

export type TaskService = ReturnType<typeof createTaskService>;

/**
 * Tasks (Phase 10 · M54, TDR 0060). Every plan, and every run that is not a step of a plan,
 * is a task. The task follows its plan or run: when they change, it is brought up to date and
 * each change lands in its history. The owner sets its priority; a free run slot goes to the
 * plan of the most urgent task first.
 */
export function createTaskService(deps: {
  db: Database;
  audit: AuditService;
  agents: Pick<AgentService, 'onRunStarted' | 'onRunSettled' | 'runsByIds' | 'startRun' | 'stop'>;
  plans: Pick<PlanService, 'onPlanChanged' | 'view' | 'create' | 'cancel'>;
  git: Pick<GitService, 'onMergeSettled'>;
  log: FastifyBaseLogger;
  /** The owner's inbox (M58): what needs them, what failed, what is done. */
  notify?: Notify;
  resolve?: Resolve;
}) {
  const { db, audit, agents, plans: planService } = deps;
  /**
   * One sync per task at a time; a change meanwhile syncs once more afterwards (with the latest
   * work). The promise settles when the task has caught up, so an action can return it fresh.
   */
  const syncing = new Map<
    string,
    { again: boolean; work: () => Promise<void>; done: Promise<void> }
  >();
  let worker: ReturnType<typeof setInterval> | null = null;
  /** Queued tasks being started right now (one starter at a time per task). */
  const starting = new Set<string>();
  /** Plans started by the read-only rule, until their task has recorded that. */
  const autoStarted = new Set<string>();

  function later(key: string, work: () => Promise<void>): Promise<void> {
    const busy = syncing.get(key);
    if (busy) {
      busy.again = true;
      busy.work = work;
      return busy.done;
    }
    const state = { again: false, work, done: Promise.resolve() };
    syncing.set(key, state);
    state.done = (async () => {
      try {
        do {
          state.again = false;
          await state.work();
        } while (state.again);
      } catch (err) {
        deps.log.error({ err, key }, 'could not bring a task up to date');
      } finally {
        syncing.delete(key);
      }
    })();
    return state.done;
  }

  /** Status changes that matter to the owner become notifications (M58). */
  async function announce(task: TaskRow, next: Snapshot, at: number) {
    if (next.status === task.status) return;
    const source = { type: 'task', id: task.id };
    if (task.status === 'waiting_for_approval') {
      // Dealt with (approved, merged or cancelled): the request is no longer news.
      await deps.resolve?.(task.ownerId, source, 'approval_needed');
    }
    const urgent = task.priority === 'urgent' ? 'urgent' : 'high';
    const base = {
      title: task.title,
      link: `/activity/tasks/${task.id}`,
      source,
      dedupeKey: `task:${task.id}:${next.status}:${at}`,
    };
    if (next.status === 'waiting_for_approval') {
      await deps.notify?.(task.ownerId, {
        ...base,
        kind: 'approval_needed',
        priority: urgent,
        body: task.kind === 'plan' ? 'plan' : 'changes',
      });
    } else if (next.status === 'failed') {
      await deps.notify?.(task.ownerId, {
        ...base,
        kind: 'task_failed',
        priority: urgent,
        body: next.error,
      });
    } else if (next.status === 'completed') {
      await deps.notify?.(task.ownerId, {
        ...base,
        kind: 'task_completed',
        priority: task.priority === 'low' ? 'low' : 'normal',
        body: next.result?.slice(0, 300) ?? null,
      });
    }
  }

  async function apply(task: TaskRow, next: Snapshot) {
    const done = taskIsDone(next.status);
    await db.transaction(async (tx) => {
      await tx
        .update(tasks)
        .set({
          status: next.status,
          agents: next.agents,
          result: next.result,
          error: next.error,
          costUsd: next.costUsd,
          seen: next.seen,
          updatedAt: new Date(),
          // The time limit counts from when the work started, not while it waited for approval.
          startedAt:
            task.startedAt ??
            (next.status === 'running' || next.status === 'assigned' ? new Date() : null),
          finishedAt: done ? (task.finishedAt ?? new Date()) : null,
        })
        .where(eq(tasks.id, task.id));
      if (next.events.length) {
        // One millisecond apart, so the history keeps the order they happened in.
        const at = Date.now();
        await tx
          .insert(taskEvents)
          .values(
            next.events.map((e, i) => ({ ...e, taskId: task.id, createdAt: new Date(at + i) })),
          );
      }
    });
    await announce(task, next, Date.now());
  }

  const unchanged = (task: TaskRow, next: Snapshot) =>
    !next.events.length &&
    task.status === next.status &&
    task.result === next.result &&
    task.error === next.error &&
    task.costUsd === next.costUsd &&
    JSON.stringify(task.agents) === JSON.stringify(next.agents);

  /** A task the Command Center ended (time or budget) shows as failed, with the reason. */
  function endedBy(task: TaskRow, next: Snapshot) {
    if (!task.endedBy) return;
    if (next.status !== 'cancelled' && next.status !== 'failed') return;
    const reason = endedMessage(task);
    next.status = 'failed';
    next.error = reason;
    next.events = next.events.map((e) =>
      e.status === 'cancelled' || e.status === 'failed'
        ? { ...e, status: 'failed', ...(e.kind === 'status' && { reason }) }
        : e,
    );
    if (task.status !== 'failed' && !next.events.some((e) => e.kind === 'status')) {
      next.events.push({ kind: 'status', status: 'failed', reason });
    }
  }

  async function syncRun(ownerId: string, runId: string) {
    const [task] = await db.select().from(tasks).where(eq(tasks.runId, runId)).limit(1);
    if (!task) return;
    const [run] = await agents.runsByIds(ownerId, [runId]);
    if (!run) return;
    const next = runSnapshot(run, task.status);
    next.costUsd += task.earlierCostUsd;
    if (
      next.status === 'failed' &&
      run.retryable &&
      !task.endedBy &&
      task.agentId &&
      task.attempt < task.maxAttempts
    ) {
      await requeue(task, run);
      return;
    }
    endedBy(task, next);
    if (!unchanged(task, next)) await apply(task, next);
  }

  /** The run failed in a way that may pass: the task waits a little, then the queue tries again. */
  async function requeue(task: TaskRow, run: AgentRun) {
    const wait = RETRY_DELAY_MS * 2 ** (task.attempt - 1);
    await db.transaction(async (tx) => {
      await tx
        .update(tasks)
        .set({
          status: 'pending',
          runId: null,
          attempt: task.attempt + 1,
          earlierRuns: [...task.earlierRuns, run.id],
          earlierCostUsd: task.earlierCostUsd + run.costUsd,
          costUsd: task.earlierCostUsd + run.costUsd,
          error: null,
          notBefore: new Date(Date.now() + wait),
          updatedAt: new Date(),
        })
        .where(eq(tasks.id, task.id));
      await tx.insert(taskEvents).values({
        taskId: task.id,
        kind: 'retry',
        status: 'pending',
        reason: run.error ?? `The run ${run.status}.`,
      });
    });
  }

  async function syncPlan(ownerId: string, planId: string) {
    let [task] = await db.select().from(tasks).where(eq(tasks.planId, planId)).limit(1);
    const detail = await planService.view(ownerId, planId);
    if (!task) {
      await insertTask(
        ownerId,
        {
          kind: 'plan',
          description: detail.plan.goal,
          projectId: detail.plan.projectId,
          planId,
        },
        'planning',
      );
      [task] = await db.select().from(tasks).where(eq(tasks.planId, planId)).limit(1);
      if (!task) return;
    }
    const next = planSnapshot(detail, { status: task.status, seen: task.seen });
    if (autoStarted.delete(planId)) {
      next.events.unshift({ kind: 'auto_started', status: next.status });
    }
    if (!taskIsDone(next.status) && !task.endedBy && next.costUsd > task.budgetUsd) {
      // Over its budget: the plan is canceled, and its next look records why.
      await end(task, 'budget');
      return;
    }
    endedBy(task, next);
    if (!unchanged(task, next)) await apply(task, next);
  }

  /** Ends a task over its time or budget: its plan is canceled, or its run stopped. */
  async function end(task: TaskRow, reason: 'timeout' | 'budget') {
    const [claimed] = await db
      .update(tasks)
      .set({ endedBy: reason, updatedAt: new Date() })
      .where(and(eq(tasks.id, task.id), isNull(tasks.endedBy)))
      .returning();
    if (!claimed) return;
    await audit.record({
      actorType: 'system',
      actorId: null,
      ownerId: task.ownerId,
      action: 'task.end',
      targetType: 'task',
      targetId: task.id,
      metadata: { reason, budgetUsd: task.budgetUsd, timeoutMin: task.timeoutMin },
    });
    try {
      if (task.planId) await planService.cancel(task.ownerId, task.planId);
      else if (task.runId) await agents.stop(task.ownerId, task.runId);
    } catch (err) {
      // It may have ended by itself meanwhile; the next look settles the task.
      deps.log.warn({ err, taskId: task.id }, 'could not stop the work of a task');
    }
    if (task.planId || task.runId) {
      void later(task.planId ? `plan:${task.planId}` : `run:${task.runId}`, () =>
        task.planId ? syncPlan(task.ownerId, task.planId) : syncRun(task.ownerId, task.runId ?? ''),
      );
    }
  }

  /** Records a task for a plan or run once; a second call (another listener) does nothing. */
  async function insertTask(
    ownerId: string,
    values: {
      kind: 'plan' | 'run';
      description: string;
      projectId: string | null;
      planId?: string;
      runId?: string;
      agents?: string[];
      agentId?: string | null;
    },
    /**
     * What it is known to have become: a run that started has run, and every plan starts with
     * planning. Recorded at once, so even work that ends before the first look shows it.
     */
    began?: 'running' | 'planning',
  ) {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(tasks)
        .values({
          ownerId,
          title: taskTitle(values.description),
          status: began ?? 'pending',
          ...(began === 'running' && { startedAt: new Date() }),
          ...values,
        })
        .onConflictDoNothing()
        .returning({ id: tasks.id });
      if (!row) return;
      const at = Date.now();
      await tx.insert(taskEvents).values([
        { taskId: row.id, kind: 'status', status: 'pending', createdAt: new Date(at) },
        ...(began
          ? [
              {
                taskId: row.id,
                kind: 'status' as const,
                status: began,
                createdAt: new Date(at + 1),
              },
            ]
          : []),
      ]);
    });
  }

  // Listeners never throw: a failed sync is logged, the next change tries again.
  agents.onRunStarted((run, { ownerId, partOfPlan, queued }) => {
    // A plan's step belongs to the plan's task; a queued run's task exists already.
    if (partOfPlan || queued) return;
    void later(`run:${run.id}`, async () => {
      await insertTask(
        ownerId,
        {
          kind: 'run',
          description: run.task,
          projectId: run.projectId,
          runId: run.id,
          agents: [run.agentName],
          agentId: run.agentId,
        },
        'running',
      );
      await syncRun(ownerId, run.id);
    });
  });
  agents.onRunSettled(({ id, ownerId }) => {
    void later(`run:${id}`, () => syncRun(ownerId, id));
    // A slot is free: the next queued task may start.
    void pump();
  });
  planService.onPlanChanged((ownerId, planId, byRule) => {
    if (byRule) autoStarted.add(planId);
    void later(`plan:${planId}`, () => syncPlan(ownerId, planId));
  });
  deps.git.onMergeSettled((approval) => {
    void db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(eq(agentRuns.approvalId, approval.id))
      .then((rows) => {
        for (const r of rows) void later(`run:${r.id}`, () => syncRun(approval.ownerId, r.id));
      })
      .catch((err: unknown) => deps.log.error({ err }, 'could not find the run of a merge'));
  });

  /**
   * Starts a queued run task. A full set of run slots, or a paused agent, leaves it queued;
   * any other refusal fails it, or (`strict`, when the owner just made it) is thrown.
   */
  async function startQueued(queuedRow: TaskRow, strict = false): Promise<void> {
    if (!queuedRow.agentId) return;
    // Two starters may reach one task at once (it was just made, and the queue looked at an older
    // list): only one may start it, or it would get two runs and report its end twice.
    if (starting.has(queuedRow.id)) return;
    starting.add(queuedRow.id);
    try {
      const [task] = await db.select().from(tasks).where(eq(tasks.id, queuedRow.id)).limit(1);
      if (!task || task.status !== 'pending' || task.runId) return;
      await startFresh(task, strict);
    } finally {
      starting.delete(queuedRow.id);
    }
  }

  async function startFresh(task: TaskRow, strict: boolean): Promise<void> {
    if (!task.agentId) return;
    const left = task.budgetUsd - task.earlierCostUsd;
    try {
      if (left < 0.01) {
        throw new AppError(409, 'over_budget', 'Its budget is used up.');
      }
      const run = await agents.startRun(
        task.ownerId,
        task.agentId,
        {
          ...(task.projectId && { projectId: task.projectId }),
          task: task.description,
          budgetUsd: Math.min(left, RUN_LIMITS.maxBudgetUsd),
          ...(task.repositoryId && { repositoryId: task.repositoryId }),
        },
        { queued: true },
      );
      await db
        .update(tasks)
        .set({
          runId: run.id,
          agents: [run.agentName],
          startedAt: task.startedAt ?? new Date(),
          notBefore: null,
          updatedAt: new Date(),
        })
        .where(eq(tasks.id, task.id));
      await later(`run:${run.id}`, () => syncRun(task.ownerId, run.id));
    } catch (err) {
      if (
        err instanceof AppError &&
        (err.code === 'too_many_runs' || err.code === 'agent_paused')
      ) {
        return;
      }
      if (strict) throw err;
      const reason =
        err instanceof AppError || err instanceof Error ? err.message : 'It could not start.';
      await apply(task, {
        status: 'failed',
        agents: task.agents,
        result: null,
        error: `Could not start: ${reason}`,
        costUsd: task.costUsd,
        seen: task.seen,
        events: [{ kind: 'status', status: 'failed', reason: `Could not start: ${reason}` }],
      });
    }
  }

  /** Queued run tasks start, the most urgent first, while there are free run slots. */
  let pumping: Promise<void> | null = null;
  let pumpAgain = false;
  function pump(now = new Date()): Promise<void> {
    if (pumping) {
      pumpAgain = true;
      return pumping;
    }
    pumping = (async () => {
      try {
        do {
          pumpAgain = false;
          const queued = await db
            .select()
            .from(tasks)
            .where(
              and(
                eq(tasks.kind, 'run'),
                eq(tasks.status, 'pending'),
                isNull(tasks.runId),
                isNotNull(tasks.agentId),
                or(isNull(tasks.notBefore), lte(tasks.notBefore, now)),
              ),
            )
            .orderBy(PRIORITY_ORDER, asc(tasks.createdAt))
            .limit(50);
          for (const task of queued) await startQueued(task);
        } while (pumpAgain);
      } catch (err) {
        deps.log.error({ err }, 'could not start queued tasks');
      } finally {
        pumping = null;
      }
    })();
    return pumping;
  }

  /** Tasks past their time limit end; the owner's approval does not count as time. */
  async function enforceTimeLimits(now: Date) {
    const late = await db
      .select()
      .from(tasks)
      .where(
        and(
          inArray(tasks.status, ['assigned', 'running']),
          isNull(tasks.endedBy),
          isNotNull(tasks.startedAt),
          sql`${tasks.startedAt} + make_interval(mins => ${tasks.timeoutMin}) < ${now.toISOString()}::timestamptz`,
        ),
      );
    for (const task of late) await end(task, 'timeout');
  }

  /** Due schedules make their task; the next time is worked out from now. */
  async function runSchedules(now: Date) {
    const due = await db
      .select()
      .from(taskSchedules)
      .where(and(eq(taskSchedules.enabled, true), lte(taskSchedules.nextRunAt, now)));
    for (const s of due) {
      let next: Date | null;
      try {
        next = nextCronTime(s.cron, now);
      } catch {
        next = null;
      }
      // Claimed first, so two looks at once make it once.
      const [claimed] = await db
        .update(taskSchedules)
        .set({ lastRunAt: now, nextRunAt: next, ...(next === null && { enabled: false }) })
        .where(
          and(
            eq(taskSchedules.id, s.id),
            s.nextRunAt
              ? eq(taskSchedules.nextRunAt, s.nextRunAt)
              : isNull(taskSchedules.nextRunAt),
          ),
        )
        .returning({ id: taskSchedules.id });
      if (!claimed) continue;
      try {
        await createTask(
          s.ownerId,
          {
            description: s.description,
            title: s.title,
            projectId: s.projectId,
            priority: s.priority,
            budgetUsd: s.budgetUsd,
            timeoutMin: 120,
            ...(s.agentId && { agentId: s.agentId }),
            ...(s.repositoryId && { repositoryId: s.repositoryId }),
          },
          { scheduleId: s.id },
        );
      } catch (err) {
        deps.log.warn({ err, scheduleId: s.id }, 'a schedule could not make its task');
        await deps.notify?.(s.ownerId, {
          kind: 'schedule_failed',
          priority: 'high',
          title: s.title,
          body: err instanceof Error ? err.message : null,
          link: '/activity',
          source: { type: 'task_schedule', id: s.id },
          dedupeKey: `schedule:${s.id}:${now.getTime()}`,
        });
        await audit.record({
          actorType: 'system',
          actorId: null,
          ownerId: s.ownerId,
          action: 'task.schedule_failed',
          targetType: 'task_schedule',
          targetId: s.id,
          metadata: { error: err instanceof Error ? err.message : 'failed' },
        });
      }
    }
  }

  /** One look of the worker: schedules, time limits, then the queue. */
  async function tick(now = new Date()) {
    try {
      await runSchedules(now);
      await enforceTimeLimits(now);
    } catch (err) {
      deps.log.error({ err }, 'the task worker failed');
    }
    await pump(now);
  }

  /** New work: one agent does it (queued until a run slot is free), or a plan is made. */
  async function createTask(
    ownerId: string,
    req: ReturnType<typeof createTaskRequestSchema.parse>,
    origin: { scheduleId?: string } = {},
  ): Promise<string> {
    const limits = {
      priority: req.priority,
      budgetUsd: req.budgetUsd,
      timeoutMin: req.timeoutMin,
      ...(req.title && { title: req.title }),
      ...(origin.scheduleId && { scheduleId: origin.scheduleId }),
    };
    let id: string;
    if (req.agentId) {
      const [agent] = await db
        .select({ id: agentsTable.id, name: agentsTable.name })
        .from(agentsTable)
        .where(and(eq(agentsTable.id, req.agentId), eq(agentsTable.ownerId, ownerId)))
        .limit(1);
      if (!agent) throw new AppError(404, 'not_found', 'Agent not found');
      const [row] = await db.transaction(async (tx) => {
        const rows = await tx
          .insert(tasks)
          .values({
            ownerId,
            kind: 'run',
            title: taskTitle(req.description),
            description: req.description,
            projectId: req.projectId,
            agentId: agent.id,
            agents: [agent.name],
            repositoryId: req.repositoryId ?? null,
            ...limits,
          })
          .returning();
        const first = rows[0];
        if (first) {
          await tx.insert(taskEvents).values({
            taskId: first.id,
            kind: origin.scheduleId ? 'scheduled' : 'status',
            status: 'pending',
          });
        }
        return rows;
      });
      if (!row) throw new Error('the task was not recorded');
      id = row.id;
      try {
        await startQueued(row, true);
      } catch (err) {
        // Refused at once (a wrong agent or project): nothing was queued.
        await db.delete(tasks).where(eq(tasks.id, row.id));
        throw err;
      }
    } else {
      const plan = await planService.create(ownerId, {
        projectId: req.projectId,
        goal: req.description,
        ...(req.repositoryId && { repositoryId: req.repositoryId }),
      });
      id = await claim(ownerId, { planId: plan.id }, limits);
      if (origin.scheduleId) {
        await db.insert(taskEvents).values({ taskId: id, kind: 'scheduled', status: 'pending' });
      }
    }
    await audit.record({
      ...(origin.scheduleId
        ? { actorType: 'system' as const, actorId: null, ownerId }
        : { actorType: 'user' as const, actorId: ownerId }),
      action: 'task.create',
      targetType: 'task',
      targetId: id,
      metadata: {
        kind: req.agentId ? 'run' : 'plan',
        priority: req.priority,
        budgetUsd: req.budgetUsd,
        ...(origin.scheduleId && { scheduleId: origin.scheduleId }),
      },
    });
    return id;
  }

  /** Brings a task up to date through its queue, and waits for it. */
  const catchUp = (ownerId: string, ref: { planId: string | null; runId: string | null }) =>
    ref.planId
      ? later(`plan:${ref.planId}`, () => syncPlan(ownerId, ref.planId ?? ''))
      : ref.runId
        ? later(`run:${ref.runId}`, () => syncRun(ownerId, ref.runId ?? ''))
        : Promise.resolve();

  async function owned(ownerId: string, id: string): Promise<TaskRow> {
    const [row] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.ownerId, ownerId)))
      .limit(1);
    if (!row) throw taskNotFound();
    return row;
  }

  async function toTasks(rows: TaskRow[]): Promise<Task[]> {
    const ids = [...new Set(rows.map((r) => r.projectId).filter((p) => p !== null))];
    const names = ids.length
      ? await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, ids))
      : [];
    const byId = new Map(names.map((n) => [n.id, n.name]));
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      description: r.description,
      projectId: r.projectId,
      projectName: r.projectId ? (byId.get(r.projectId) ?? null) : null,
      agents: r.agents,
      priority: r.priority,
      status: r.status,
      planId: r.planId,
      runId: r.runId,
      result: r.result,
      error: r.error,
      costUsd: r.costUsd,
      attempt: r.attempt,
      maxAttempts: r.maxAttempts,
      earlierRuns: r.earlierRuns,
      budgetUsd: r.budgetUsd,
      timeoutMin: r.timeoutMin,
      endedBy: r.endedBy,
      scheduleId: r.scheduleId,
      startedAt: r.startedAt?.toISOString() ?? null,
      notBefore: r.notBefore?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
    }));
  }

  async function detail(ownerId: string, id: string): Promise<TaskDetail> {
    const [task] = await toTasks([await owned(ownerId, id)]);
    if (!task) throw taskNotFound();
    const rows = await db
      .select()
      .from(taskEvents)
      .where(eq(taskEvents.taskId, id))
      .orderBy(asc(taskEvents.createdAt), asc(taskEvents.id));
    return {
      task,
      events: rows.map((e) => ({
        id: e.id,
        kind: e.kind,
        status: e.status,
        step: e.step ?? null,
        reason: e.reason,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  /** Sets what the owner chose when creating; the listener may have made the row already. */
  async function claim(
    ownerId: string,
    key: { planId: string } | { runId: string },
    set: {
      priority: TaskPriority;
      title?: string;
      budgetUsd?: number;
      timeoutMin?: number;
      scheduleId?: string;
    },
  ): Promise<string> {
    const where = 'planId' in key ? eq(tasks.planId, key.planId) : eq(tasks.runId, key.runId);
    for (let attempt = 0; attempt < 20; attempt++) {
      const [row] = await db
        .update(tasks)
        .set(set)
        .where(and(where, eq(tasks.ownerId, ownerId)))
        .returning({ id: tasks.id });
      if (row) return row.id;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('the task was not recorded');
  }

  type ScheduleRow = typeof taskSchedules.$inferSelect;

  async function ownedSchedule(ownerId: string, id: string): Promise<ScheduleRow> {
    const [row] = await db
      .select()
      .from(taskSchedules)
      .where(and(eq(taskSchedules.id, id), eq(taskSchedules.ownerId, ownerId)))
      .limit(1);
    if (!row) throw scheduleNotFound();
    return row;
  }

  async function toSchedules(rows: ScheduleRow[]): Promise<TaskSchedule[]> {
    const projectIds = [...new Set(rows.map((r) => r.projectId))];
    const agentIds = [...new Set(rows.map((r) => r.agentId).filter((a) => a !== null))];
    const [projectNames, agentNames] = await Promise.all([
      projectIds.length
        ? db
            .select({ id: projects.id, name: projects.name })
            .from(projects)
            .where(inArray(projects.id, projectIds))
        : [],
      agentIds.length
        ? db
            .select({ id: agentsTable.id, name: agentsTable.name })
            .from(agentsTable)
            .where(inArray(agentsTable.id, agentIds))
        : [],
    ]);
    const project = new Map(projectNames.map((p) => [p.id, p.name]));
    const agent = new Map(agentNames.map((a) => [a.id, a.name]));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      projectId: r.projectId,
      projectName: project.get(r.projectId) ?? null,
      agentId: r.agentId,
      agentName: r.agentId ? (agent.get(r.agentId) ?? null) : null,
      repositoryId: r.repositoryId,
      priority: r.priority,
      budgetUsd: r.budgetUsd,
      cron: r.cron,
      enabled: r.enabled,
      nextRunAt: r.nextRunAt?.toISOString() ?? null,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** The project, agent and repository of a schedule must be the owner's, and fit together. */
  async function checkScheduleTargets(
    ownerId: string,
    t: { projectId: string; agentId?: string | undefined; repositoryId?: string | undefined },
  ) {
    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, t.projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!project) throw new AppError(404, 'not_found', 'Project not found');
    if (t.agentId) {
      const [agent] = await db
        .select({ id: agentsTable.id })
        .from(agentsTable)
        .where(and(eq(agentsTable.id, t.agentId), eq(agentsTable.ownerId, ownerId)))
        .limit(1);
      if (!agent) throw new AppError(404, 'not_found', 'Agent not found');
    }
    if (t.repositoryId) {
      const [repo] = await db
        .select({ id: projectResources.id })
        .from(projectResources)
        .where(
          and(
            eq(projectResources.id, t.repositoryId),
            eq(projectResources.ownerId, ownerId),
            eq(projectResources.projectId, t.projectId),
            eq(projectResources.kind, 'repository'),
          ),
        )
        .limit(1);
      if (!repo) throw new AppError(404, 'not_found', 'Repository not found');
    }
  }

  const schedules = {
    async list(ownerId: string): Promise<TaskSchedule[]> {
      const rows = await db
        .select()
        .from(taskSchedules)
        .where(eq(taskSchedules.ownerId, ownerId))
        .orderBy(desc(taskSchedules.createdAt));
      return toSchedules(rows);
    },

    async create(ownerId: string, input: unknown): Promise<TaskSchedule> {
      const req = createTaskScheduleRequestSchema.parse(input);
      await checkScheduleTargets(ownerId, req);
      const [row] = await db
        .insert(taskSchedules)
        .values({
          ownerId,
          title: req.title,
          description: req.description,
          projectId: req.projectId,
          agentId: req.agentId ?? null,
          repositoryId: req.repositoryId ?? null,
          priority: req.priority,
          budgetUsd: req.budgetUsd,
          cron: req.cron,
          enabled: req.enabled,
          nextRunAt: req.enabled ? nextCronTime(req.cron, new Date()) : null,
        })
        .returning();
      if (!row) throw new Error('the schedule was not recorded');
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'task.schedule_create',
        targetType: 'task_schedule',
        targetId: row.id,
        metadata: { cron: req.cron, kind: req.agentId ? 'run' : 'plan' },
      });
      const [schedule] = await toSchedules([row]);
      if (!schedule) throw scheduleNotFound();
      return schedule;
    },

    async update(ownerId: string, id: string, input: unknown): Promise<TaskSchedule> {
      const changes = updateTaskScheduleRequestSchema.parse(input);
      const current = await ownedSchedule(ownerId, id);
      const cron = changes.cron ?? current.cron;
      const enabled = changes.enabled ?? current.enabled;
      const timing = changes.cron !== undefined || changes.enabled !== undefined;
      const [row] = await db
        .update(taskSchedules)
        .set({
          ...changes,
          ...(timing && { nextRunAt: enabled ? nextCronTime(cron, new Date()) : null }),
        })
        .where(eq(taskSchedules.id, id))
        .returning();
      if (!row) throw scheduleNotFound();
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'task.schedule_update',
        targetType: 'task_schedule',
        targetId: id,
        metadata: changes,
      });
      const [schedule] = await toSchedules([row]);
      if (!schedule) throw scheduleNotFound();
      return schedule;
    },

    async remove(ownerId: string, id: string): Promise<void> {
      await ownedSchedule(ownerId, id);
      await db.delete(taskSchedules).where(eq(taskSchedules.id, id));
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'task.schedule_delete',
        targetType: 'task_schedule',
        targetId: id,
      });
    },
  };

  return {
    schedules,

    /**
     * At start-up: plans and runs from before tasks existed get one, and every task that was
     * not done is brought up to date (the server may have marked its run interrupted).
     */
    async recover() {
      const orphanPlans = await db
        .select({ id: plans.id, ownerId: plans.ownerId })
        .from(plans)
        .leftJoin(tasks, eq(tasks.planId, plans.id))
        .where(isNull(tasks.id))
        .orderBy(desc(plans.createdAt))
        .limit(BACKFILL_LIMIT);
      const orphanRuns = await db
        .select({
          id: agentRuns.id,
          ownerId: agentRuns.ownerId,
          task: agentRuns.task,
          projectId: agentRuns.projectId,
          agentName: agentRuns.agentName,
        })
        .from(agentRuns)
        .leftJoin(tasks, eq(tasks.runId, agentRuns.id))
        .where(
          and(
            isNull(tasks.id),
            // A run of an earlier try belongs to its task already (M56).
            sql`not exists (select 1 from ${tasks} t where t.earlier_runs @> jsonb_build_array(${agentRuns.id}::text))`,
            notInArray(
              agentRuns.id,
              db
                .select({ id: sql<string>`${planSteps.runId}` })
                .from(planSteps)
                .where(isNotNull(planSteps.runId)),
            ),
          ),
        )
        .orderBy(desc(agentRuns.createdAt))
        .limit(BACKFILL_LIMIT);
      for (const r of orphanRuns) {
        await insertTask(
          r.ownerId,
          {
            kind: 'run',
            description: r.task,
            projectId: r.projectId,
            runId: r.id,
            agents: [r.agentName],
          },
          'running',
        );
        await catchUp(r.ownerId, { planId: null, runId: r.id });
      }
      for (const p of orphanPlans) await catchUp(p.ownerId, { planId: p.id, runId: null });
      const open = await db
        .select({ ownerId: tasks.ownerId, planId: tasks.planId, runId: tasks.runId })
        .from(tasks)
        .where(notInArray(tasks.status, [...TASK_DONE]));
      for (const t of open) await catchUp(t.ownerId, t);
      // Queued work, and retries the restart made, start again.
      await pump();
    },

    tick,

    /** Starts the background worker; it stops when the server closes. */
    startWorker(everyMs = TASK_WORKER_MS) {
      if (worker) return;
      worker = setInterval(() => void tick(), everyMs);
      worker.unref?.();
    },
    stopWorker() {
      if (worker) clearInterval(worker);
      worker = null;
    },

    /** New work: one agent does it, or (no agent chosen) the orchestrator makes a plan. */
    async create(ownerId: string, input: unknown): Promise<Task> {
      const id = await createTask(ownerId, createTaskRequestSchema.parse(input));
      const [task] = await toTasks([await owned(ownerId, id)]);
      if (!task) throw taskNotFound();
      return task;
    },

    async list(ownerId: string, query: unknown): Promise<Task[]> {
      const q = listTasksQuerySchema.parse(query);
      const conditions = [eq(tasks.ownerId, ownerId)];
      if (q.status) conditions.push(eq(tasks.status, q.status));
      if (q.active === 'true') conditions.push(notInArray(tasks.status, [...TASK_DONE]));
      const rows = await db
        .select()
        .from(tasks)
        .where(and(...conditions))
        // Work that is not done first, the most urgent on top; then the newest.
        .orderBy(
          sql`case when ${tasks.status} in ('completed', 'failed', 'cancelled') then 1 else 0 end`,
          sql`case ${tasks.priority} when 'urgent' then 0 when 'high' then 1 when 'low' then 3 else 2 end`,
          desc(tasks.createdAt),
        )
        .limit(q.limit);
      return toTasks(rows);
    },

    get: detail,

    async update(ownerId: string, id: string, input: unknown): Promise<TaskDetail> {
      const changes = updateTaskRequestSchema.parse(input);
      await owned(ownerId, id);
      await db
        .update(tasks)
        .set({ ...changes, updatedAt: new Date() })
        .where(eq(tasks.id, id));
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'task.update',
        targetType: 'task',
        targetId: id,
        metadata: changes,
      });
      return detail(ownerId, id);
    },

    /**
     * Starts a task that failed or was cancelled again, as a new task with the same work and
     * priority (M55). A run may go to another agent; a plan is drafted again.
     */
    async retry(ownerId: string, id: string, input: unknown): Promise<Task> {
      const { agentId } = retryTaskRequestSchema.parse(input);
      const task = await owned(ownerId, id);
      if (task.status !== 'failed' && task.status !== 'cancelled') {
        throw new AppError(409, 'not_retryable', 'Only a failed or cancelled task can start again');
      }
      if (!task.projectId) {
        throw new AppError(409, 'project_required', 'Its project is gone: create a new task.');
      }
      let created: Task;
      if (task.kind === 'run') {
        const [run] = task.runId ? await agents.runsByIds(ownerId, [task.runId]) : [];
        const agent = agentId ?? run?.agentId ?? task.agentId;
        if (!agent) throw new AppError(400, 'agent_required', 'Choose the agent to do it.');
        created = await this.create(ownerId, {
          description: task.description,
          title: task.title,
          projectId: task.projectId,
          agentId: agent,
          priority: task.priority,
          budgetUsd: task.budgetUsd,
          timeoutMin: task.timeoutMin,
          ...(run?.workspace?.repositoryId && { repositoryId: run.workspace.repositoryId }),
        });
      } else {
        if (agentId) {
          throw new AppError(400, 'plan_agents', 'A plan chooses its agents; change its steps.');
        }
        const [plan] = task.planId
          ? await db
              .select({ repositoryId: plans.repositoryId })
              .from(plans)
              .where(eq(plans.id, task.planId))
              .limit(1)
          : [];
        created = await this.create(ownerId, {
          description: task.description,
          title: task.title,
          projectId: task.projectId,
          priority: task.priority,
          budgetUsd: task.budgetUsd,
          timeoutMin: task.timeoutMin,
          ...(plan?.repositoryId && { repositoryId: plan.repositoryId }),
        });
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'task.retry',
        targetType: 'task',
        targetId: created.id,
        metadata: { previous: id, ...(agentId && { agentId }) },
      });
      return created;
    },

    /** Stops the work: the plan is canceled, or the run stopped. */
    async cancel(ownerId: string, id: string): Promise<TaskDetail> {
      const task = await owned(ownerId, id);
      if (taskIsDone(task.status)) {
        throw new AppError(409, 'not_active', 'This task has already ended');
      }
      if (task.planId) {
        await planService.cancel(ownerId, task.planId);
      } else if (task.runId) {
        if (task.status !== 'running') {
          throw new AppError(
            409,
            'not_cancellable',
            'Its work is done; approve or discard its changes on the run page.',
          );
        }
        await agents.stop(ownerId, task.runId);
      } else {
        // Queued, not started yet (M56).
        await apply(task, {
          status: 'cancelled',
          agents: task.agents,
          result: null,
          error: null,
          costUsd: task.costUsd,
          seen: task.seen,
          events: [{ kind: 'status', status: 'cancelled', reason: null }],
        });
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'task.cancel',
        targetType: 'task',
        targetId: id,
      });
      await catchUp(ownerId, task);
      return detail(ownerId, id);
    },
  };
}
