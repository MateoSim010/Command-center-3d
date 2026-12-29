import { costUsd, ProviderError } from '@acc/ai';
import {
  type AgentPerformance,
  type AgentRun,
  createPlanRequestSchema,
  MAX_PLAN_STEPS,
  onlyReads,
  type Plan,
  type PlanDetail,
  type PlanStep,
  planStepsSchema,
  type StepStatus,
  updatePlanStepsRequestSchema,
  usesWorkspace,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { AiService } from '../ai/service.js';
import type { AuditService } from '../audit/service.js';
import type { GitService } from '../git/service.js';
import { projectNotFound, projectPaused } from '../projects/service.js';
import type { UsageService } from '../usage/service.js';
import type { AgentService } from './service.js';

const { plans, planSteps, projects, projectResources, tasks } = schema;

const planNotFound = () => new AppError(404, 'not_found', 'Plan not found');
/** Results of earlier steps passed on to a step, at most this long each. */
const MAX_CONTEXT_PER_STEP = 4000;
/** A step whose run failed in a way that may pass (a busy model, a restart) runs this often. */
const STEP_ATTEMPTS = 2;
const PLANNING_TIME_LIMIT_MS = 3 * 60_000;

type PlanRow = typeof plans.$inferSelect;
type StepRow = typeof planSteps.$inferSelect;

/** What the orchestrator must hand back: one tool call, validated like any model output. */
const proposalSchema = z.object({
  summary: z.string().min(1).max(2000).describe('Your approach in two or three sentences'),
  steps: z
    .array(
      z.object({
        title: z.string().min(1).max(120),
        agent_id: z.string().describe('Id of the agent that does this step'),
        task: z
          .string()
          .min(1)
          .max(20_000)
          .describe('Complete instructions for the agent; it sees nothing else'),
        depends_on: z
          .array(z.number().int().min(1))
          .max(MAX_PLAN_STEPS)
          .describe('Numbers (1-based) of earlier steps whose results this step needs'),
      }),
    )
    .min(1)
    .max(MAX_PLAN_STEPS),
});

function plannerTool() {
  const inputSchema = z.toJSONSchema(proposalSchema) as Record<string, unknown>;
  delete inputSchema.$schema;
  return {
    name: 'propose_plan',
    description: 'Propose the plan: the steps, which agent does each, and what each step needs.',
    inputSchema,
  };
}

/** An agent's performance in one line for the orchestrator (spec §8.6). */
export function trackRecord(p: AgentPerformance): string {
  if (p.runs === 0) return 'no runs yet';
  const ended = p.succeeded + p.unsuccessful;
  const parts = [
    `${p.runs} runs${ended ? `, ${Math.round((p.succeeded / ended) * 100)}% succeeded` : ''}`,
  ];
  if (p.merges.proposed) {
    parts.push(`${p.merges.merged} of ${p.merges.proposed} code changes merged`);
  }
  const reviewed = p.reviews.approve + p.reviews.requestChanges + p.reviews.reject;
  if (reviewed) parts.push(`${p.reviews.approve} of ${reviewed} reviews approved`);
  if (p.feedback.up || p.feedback.down) {
    parts.push(`owner rated ${p.feedback.up} up, ${p.feedback.down} down`);
  }
  if (p.avgCostUsd !== null) parts.push(`about $${p.avgCostUsd.toFixed(3)} per run`);
  return parts.join(', ');
}

export type PlanService = ReturnType<typeof createPlanService>;

/**
 * The orchestrator (Phase 3 · M14). Drafts a plan for a goal with one model call, lets the owner
 * edit and approve it, then runs its steps as agent runs: each as soon as the steps it depends on
 * are done (so independent steps run in parallel, within the owner's run limit). A step after a
 * step that changed code waits for that merge, so it builds on approved work.
 */
export function createPlanService(deps: {
  db: Database;
  audit: AuditService;
  ai: AiService;
  usage: UsageService;
  agents: AgentService;
  git: Pick<GitService, 'onMergeSettled'>;
  /** Whether plans whose steps only read start without approval (M54); off when left out. */
  autoStart?: (ownerId: string) => Promise<boolean>;
  log: FastifyBaseLogger;
}) {
  const { db, audit, ai, usage, agents } = deps;
  /** Told whenever a plan or one of its steps changed (tasks, M54). Never throw. */
  const changeListeners: ((ownerId: string, planId: string, autoStarted?: boolean) => void)[] = [];
  const changed = (ownerId: string, planId: string, autoStarted?: boolean) => {
    for (const listener of changeListeners) listener(ownerId, planId, autoStarted);
  };
  /** One advance at a time per plan, so a step is never started twice. */
  const queues = new Map<string, Promise<void>>();
  /** Plans being drafted in this process, so a shutdown can end them. */
  const drafting = new Set<AbortController>();

  async function ownedPlan(ownerId: string, id: string): Promise<PlanRow> {
    const [row] = await db
      .select()
      .from(plans)
      .where(and(eq(plans.id, id), eq(plans.ownerId, ownerId)))
      .limit(1);
    if (!row) throw planNotFound();
    return row;
  }

  async function toPlans(rows: PlanRow[]): Promise<Plan[]> {
    const projectIds = [...new Set(rows.map((r) => r.projectId).filter((p) => p !== null))];
    const names = projectIds.length
      ? await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, projectIds))
      : [];
    const byId = new Map(names.map((n) => [n.id, n.name]));
    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      projectName: r.projectId ? (byId.get(r.projectId) ?? null) : null,
      repositoryId: r.repositoryId,
      goal: r.goal,
      summary: r.summary,
      status: r.status,
      error: r.error,
      model: r.model,
      planningCostUsd: r.planningCostUsd,
      createdAt: r.createdAt.toISOString(),
      approvedAt: r.approvedAt?.toISOString() ?? null,
      finishedAt: r.finishedAt?.toISOString() ?? null,
    }));
  }

  async function stepsOf(planId: string): Promise<StepRow[]> {
    return db
      .select()
      .from(planSteps)
      .where(eq(planSteps.planId, planId))
      .orderBy(asc(planSteps.position));
  }

  async function detail(ownerId: string, id: string): Promise<PlanDetail> {
    const [plan] = await toPlans([await ownedPlan(ownerId, id)]);
    if (!plan) throw planNotFound();
    const rows = await stepsOf(id);
    const runs = await agents.runsByIds(
      ownerId,
      rows.map((s) => s.runId).filter((r) => r !== null),
    );
    const runById = new Map(runs.map((r) => [r.id, r]));
    const steps: PlanStep[] = rows.map((s) => ({
      id: s.id,
      position: s.position,
      title: s.title,
      agentId: s.agentId,
      agentName: s.agentName,
      task: s.task,
      dependsOn: s.dependsOn,
      status: s.status,
      note: s.note,
      run: s.runId ? (runById.get(s.runId) ?? null) : null,
    }));
    return { plan, steps };
  }

  /**
   * Checks steps against the owner's agents and the plan's repository; returns them with agent
   * names. Used for the orchestrator's proposal and for the owner's edits alike.
   */
  async function checkSteps(ownerId: string, plan: PlanRow, input: unknown) {
    const steps = planStepsSchema.parse(input);
    const owned = new Map((await agents.list(ownerId)).map((a) => [a.id, a]));
    return steps.map((s, i) => {
      const agent = owned.get(s.agentId);
      if (!agent) {
        throw new AppError(
          400,
          'unknown_agent',
          `Step ${i + 1} names an agent that does not exist`,
        );
      }
      if (usesWorkspace(agent.tools) && !plan.repositoryId) {
        throw new AppError(
          400,
          'repository_required',
          `Step ${i + 1} uses "${agent.name}", which changes files: choose a repository for the plan.`,
        );
      }
      return { ...s, agentName: agent.name, readOnly: onlyReads(agent.tools, agent.integrations) };
    });
  }

  async function replaceSteps(
    planId: string,
    steps: Awaited<ReturnType<typeof checkSteps>>,
  ): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.delete(planSteps).where(eq(planSteps.planId, planId));
      await tx.insert(planSteps).values(
        steps.map((s, position) => ({
          planId,
          position,
          title: s.title,
          agentId: s.agentId,
          agentName: s.agentName,
          task: s.task,
          dependsOn: [...new Set(s.dependsOn)].sort((a, b) => a - b),
        })),
      );
    });
  }

  /** Drafts the plan in the background: one model turn that must call propose_plan. */
  async function draft(plan: PlanRow) {
    const controller = new AbortController();
    drafting.add(controller);
    const fail = (error: string) =>
      db
        .update(plans)
        .set({ status: 'failed', error, finishedAt: new Date() })
        .where(and(eq(plans.id, plan.id), eq(plans.status, 'planning')));
    try {
      const [project] = await db
        .select({ name: projects.name })
        .from(projects)
        .where(eq(projects.id, plan.projectId ?? ''))
        .limit(1);
      // A paused agent gets no new work (M55).
      const available = (await agents.list(plan.ownerId)).filter((a) => !a.pausedAt);
      const route = await ai.route(plan.ownerId, {
        turns: [{ role: 'user', content: plan.goal }],
        minTier: 'balanced',
        minTierReason: 'planning work for several agents',
      });
      const driver = route.adapter.agent;
      if (!driver) throw new AppError(400, 'agent_unsupported', 'This model cannot plan');
      await usage.assertWithinBudget(plan.ownerId, plan.projectId);

      const system = [
        'You are the orchestrator of a team of AI agents. Break the owner’s goal into a short plan',
        `(at most ${MAX_PLAN_STEPS} steps) and assign each step to the best agent. Call propose_plan once.`,
        '',
        `Project: "${project?.name ?? 'unknown'}".`,
        plan.repositoryId
          ? 'A repository is chosen: agents that change files work on it in their own copy; each of their changes waits for the owner’s approval before later steps continue.'
          : 'No repository is chosen: do not use agents that change files.',
        '',
        'Agents (id · name · what it does · tools · track record):',
        ...available.map(
          (a) =>
            `${a.id} · ${a.name} · ${a.description || '—'} · ${a.tools.join(', ')}${usesWorkspace(a.tools) ? ' · changes files' : ''} · ${trackRecord(a.stats)}`,
        ),
        '',
        'Rules: each step’s task must be complete on its own (the agent sees only that task and the',
        'results of the steps it depends on). Use depends_on only when a step needs earlier results;',
        'steps without dependencies run in parallel. Prefer fewer, larger steps. When several agents',
        'fit a step, prefer the one with the better track record. Write tasks in the language of the',
        'goal.',
      ].join('\n');
      const timer = setTimeout(() => controller.abort('time'), PLANNING_TIME_LIMIT_MS);
      const turn = await driver
        .turn({
          apiKey: route.apiKey,
          model: route.model.id,
          system,
          tools: [plannerTool()],
          transcript: driver.start(plan.goal),
          signal: controller.signal,
        })
        .finally(() => clearTimeout(timer));
      const cost = costUsd(route.model, turn.usage);
      await usage.record({
        ownerId: plan.ownerId,
        projectId: plan.projectId,
        provider: route.adapter.id,
        model: turn.model,
        inputTokens:
          turn.usage.inputTokens +
          turn.usage.cacheReadInputTokens +
          turn.usage.cacheCreationInputTokens,
        outputTokens: turn.usage.outputTokens,
        costUsd: cost,
        estimated: false,
      });
      await db
        .update(plans)
        .set({ model: route.model.id, planningCostUsd: cost })
        .where(eq(plans.id, plan.id));

      const call =
        turn.stop === 'tool_use' ? turn.calls.find((c) => c.name === 'propose_plan') : undefined;
      const proposal = proposalSchema.safeParse(call?.input);
      if (!proposal.success) {
        await fail(
          'The orchestrator did not propose a usable plan. Try again or rephrase the goal.',
        );
        return;
      }
      const steps = await checkSteps(
        plan.ownerId,
        plan,
        proposal.data.steps.map((s) => ({
          title: s.title,
          agentId: s.agent_id,
          task: s.task,
          dependsOn: s.depends_on.map((n) => n - 1),
        })),
      ).catch((err: unknown) => {
        if (err instanceof AppError || err instanceof z.ZodError) return null;
        throw err;
      });
      if (!steps) {
        await fail('The orchestrator proposed steps that do not fit your agents. Try again.');
        return;
      }
      await replaceSteps(plan.id, steps);
      const [drafted] = await db
        .update(plans)
        .set({ status: 'draft', summary: proposal.data.summary })
        // Canceled while drafting: it stays canceled.
        .where(and(eq(plans.id, plan.id), eq(plans.status, 'planning')))
        .returning({ id: plans.id });
      changed(plan.ownerId, plan.id);
      // Every step only reads: it starts at once when the owner allows that (M54).
      if (drafted && steps.every((s) => s.readOnly) && (await deps.autoStart?.(plan.ownerId))) {
        await start(plan.ownerId, plan.id, 'read_only');
      }
    } catch (err) {
      // The server is stopping: the plan stays "planning" and is marked interrupted on start.
      if (controller.signal.reason === 'shutdown') return;
      if (controller.signal.aborted) {
        await fail(`Planning took longer than ${PLANNING_TIME_LIMIT_MS / 60_000} minutes.`);
      } else if (err instanceof ProviderError || err instanceof AppError) await fail(err.message);
      else {
        deps.log.error({ err, planId: plan.id }, 'planning failed');
        await fail('Planning failed unexpectedly.');
      }
    } finally {
      drafting.delete(controller);
      changed(plan.ownerId, plan.id);
    }
  }

  /** A step's status from its run (and, for code changes, the merge decision). */
  function statusFromRun(run: AgentRun): { status: StepStatus; note: string | null } {
    if (run.status === 'running') return { status: 'running', note: null };
    if (run.status !== 'succeeded') {
      return { status: 'failed', note: run.error ?? `The run ${run.status}.` };
    }
    const ws = run.workspace;
    if (!ws || ws.state === 'empty') return { status: 'succeeded', note: null };
    if (ws.state === 'active') return { status: 'running', note: null };
    switch (ws.approvalStatus) {
      case 'succeeded':
        return { status: 'succeeded', note: null };
      case 'pending':
      case 'running':
        return { status: 'review', note: null };
      case 'rejected':
        return { status: 'failed', note: 'You discarded its changes.' };
      case 'expired':
        return { status: 'failed', note: 'Its changes were not reviewed in time.' };
      default:
        return { status: 'failed', note: ws.approvalError ?? 'Its changes could not be merged.' };
    }
  }

  const DONE: StepStatus[] = ['succeeded', 'failed', 'skipped', 'canceled'];

  /** The task for a step: its own, plus the results of the steps it depends on. */
  function taskWithContext(step: StepRow, steps: StepRow[], runs: Map<string, AgentRun>) {
    const context = step.dependsOn.flatMap((d) => {
      const dep = steps.find((s) => s.position === d);
      const result = dep?.runId ? runs.get(dep.runId)?.result : null;
      return dep && result
        ? [`## Step ${d + 1}: ${dep.title}\n${result.slice(0, MAX_CONTEXT_PER_STEP)}`]
        : [];
    });
    const task = context.length
      ? `${step.task}\n\n---\nResults of earlier steps you can build on:\n\n${context.join('\n\n')}`
      : step.task;
    return task.slice(0, 20_000);
  }

  async function advanceNow(ownerId: string, planId: string) {
    const plan = await ownedPlan(ownerId, planId);
    if (plan.status !== 'running') return;
    const steps = await stepsOf(planId);
    const runs = new Map(
      (
        await agents.runsByIds(
          ownerId,
          steps.map((s) => s.runId).filter((r) => r !== null),
        )
      ).map((r) => [r.id, r]),
    );
    const update = async (step: StepRow, set: Partial<StepRow>) => {
      Object.assign(step, set);
      await db.update(planSteps).set(set).where(eq(planSteps.id, step.id));
    };

    for (const step of steps) {
      if ((step.status === 'running' || step.status === 'review') && step.runId) {
        const run = runs.get(step.runId);
        const next = run
          ? statusFromRun(run)
          : { status: 'failed' as const, note: 'Its run is gone.' };
        if (next.status === 'failed' && run?.retryable && step.attempt < STEP_ATTEMPTS) {
          // A busy model or a restart (M56): the step starts once more, below.
          await update(step, {
            status: 'waiting',
            runId: null,
            attempt: step.attempt + 1,
            note: `Trying again: ${run.error ?? 'the run did not finish'}`,
          });
          continue;
        }
        if (next.status !== step.status || next.note !== step.note) await update(step, next);
      }
    }
    for (const step of steps) {
      if (step.status !== 'waiting') continue;
      const deps = step.dependsOn.map((d) => steps.find((s) => s.position === d));
      const blocked = deps.find((d) => !d || ['failed', 'skipped', 'canceled'].includes(d.status));
      if (blocked !== undefined) {
        await update(step, {
          status: 'skipped',
          note: blocked ? `Skipped: step ${blocked.position + 1} did not succeed.` : 'Skipped.',
        });
        continue;
      }
      if (!deps.every((d) => d?.status === 'succeeded')) continue;
      if (!step.agentId) {
        await update(step, { status: 'failed', note: 'Its agent was deleted.' });
        continue;
      }
      try {
        const run = await agents.startRun(
          ownerId,
          step.agentId,
          {
            projectId: plan.projectId,
            task: taskWithContext(step, steps, runs),
            ...(plan.repositoryId && { repositoryId: plan.repositoryId }),
          },
          { partOfPlan: true },
        );
        await update(step, { status: 'running', runId: run.id, note: null });
      } catch (err) {
        if (err instanceof AppError && err.code === 'too_many_runs') {
          // Starts when another run ends.
          if (step.note === null) await update(step, { note: 'Waiting for a free slot.' });
          continue;
        }
        if (err instanceof AppError && err.code === 'agent_paused') {
          // Starts when the owner resumes the agent, or gives the step to another one (M55).
          const note = `Waiting: ${step.agentName} is paused.`;
          if (step.note !== note) await update(step, { note });
          continue;
        }
        const message = err instanceof AppError || err instanceof Error ? err.message : 'failed';
        await update(step, { status: 'failed', note: `Could not start: ${message}` });
      }
    }
    // Dependencies always come earlier, so one pass in order settles every step it can.
    if (steps.every((s) => DONE.includes(s.status))) {
      const ok = steps.every((s) => s.status === 'succeeded');
      await db
        .update(plans)
        .set({ status: ok ? 'succeeded' : 'failed', finishedAt: new Date() })
        .where(and(eq(plans.id, planId), eq(plans.status, 'running')));
      await audit.record({
        actorType: 'system',
        actorId: null,
        ownerId,
        action: 'plan.finish',
        targetType: 'plan',
        targetId: planId,
        metadata: {
          status: ok ? 'succeeded' : 'failed',
          steps: Object.fromEntries(steps.map((s) => [s.position + 1, s.status])),
        },
      });
    }
  }

  /** Runs work on a plan one at a time, so a step is never started twice or after a cancel. */
  function serial<T>(planId: string, work: () => Promise<T>): Promise<T> {
    const result = (queues.get(planId) ?? Promise.resolve()).then(work);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    queues.set(planId, settled);
    void settled.then(() => {
      if (queues.get(planId) === settled) queues.delete(planId);
    });
    return result;
  }

  /** Moves a plan on; errors are logged, never thrown into a listener. */
  function advance(ownerId: string, planId: string): Promise<void> {
    return serial(planId, () => advanceNow(ownerId, planId))
      .catch((err: unknown) => deps.log.error({ err, planId }, 'advancing a plan failed'))
      .finally(() => changed(ownerId, planId));
  }

  /**
   * Something ended for this owner: running plans may move on (or use a freed slot). One after
   * another, the most urgent task first (M54), so a free slot goes to the work that matters most.
   */
  async function advanceOwner(ownerId: string) {
    const running = await db
      .select({ id: plans.id })
      .from(plans)
      .leftJoin(tasks, eq(tasks.planId, plans.id))
      .where(and(eq(plans.ownerId, ownerId), eq(plans.status, 'running')))
      .orderBy(
        sql`case ${tasks.priority} when 'urgent' then 0 when 'high' then 1 when 'low' then 3 else 2 end`,
        asc(plans.createdAt),
      );
    for (const p of running) await advance(ownerId, p.id);
  }

  /** Starts a draft plan: approved by the owner, or by the read-only rule (M54). */
  async function start(ownerId: string, id: string, rule?: 'read_only'): Promise<void> {
    const [row] = await db
      .update(plans)
      .set({ status: 'running', approvedAt: new Date() })
      .where(and(eq(plans.id, id), eq(plans.ownerId, ownerId), eq(plans.status, 'draft')))
      .returning();
    if (!row) {
      await ownedPlan(ownerId, id);
      throw new AppError(409, 'not_draft', 'Only a draft plan can be approved');
    }
    const steps = await stepsOf(id);
    await audit.record({
      ...(rule
        ? { actorType: 'system' as const, actorId: null, ownerId }
        : { actorType: 'user' as const, actorId: ownerId }),
      action: 'plan.approve',
      targetType: 'plan',
      targetId: id,
      metadata: {
        ...(rule && { rule }),
        steps: steps.map((s) => ({ title: s.title, agent: s.agentName, dependsOn: s.dependsOn })),
      },
    });
    if (rule) changed(ownerId, id, true);
    await advance(ownerId, id);
  }

  // Listeners never throw: a failed look-up is logged, the next event tries again.
  const onSettled = (ownerId: string) =>
    void advanceOwner(ownerId).catch((err: unknown) =>
      deps.log.error({ err, ownerId }, 'could not move plans on'),
    );
  agents.onRunSettled((run) => onSettled(run.ownerId));
  deps.git.onMergeSettled((approval) => onSettled(approval.ownerId));

  return {
    /** Ends drafting in this process (server shutdown); those plans are marked on start. */
    shutdown() {
      for (const controller of drafting) controller.abort('shutdown');
    },

    /** At start-up: running plans move on from where their runs are now. */
    async resumeAll() {
      const running = await db
        .select({ id: plans.id, ownerId: plans.ownerId })
        .from(plans)
        .where(eq(plans.status, 'running'));
      await Promise.all(running.map((p) => advance(p.ownerId, p.id)));
    },

    async create(ownerId: string, input: unknown): Promise<Plan> {
      const req = createPlanRequestSchema.parse(input);
      const [project] = await db
        .select({ id: projects.id, archivedAt: projects.archivedAt, pausedAt: projects.pausedAt })
        .from(projects)
        .where(and(eq(projects.id, req.projectId), eq(projects.ownerId, ownerId)))
        .limit(1);
      if (!project) throw projectNotFound();
      if (project.archivedAt)
        throw new AppError(409, 'project_archived', 'This project is archived');
      if (project.pausedAt) throw projectPaused();
      if (req.repositoryId) {
        const [repo] = await db
          .select({ id: projectResources.id })
          .from(projectResources)
          .where(
            and(
              eq(projectResources.id, req.repositoryId),
              eq(projectResources.ownerId, ownerId),
              eq(projectResources.projectId, project.id),
              eq(projectResources.kind, 'repository'),
            ),
          )
          .limit(1);
        if (!repo)
          throw new AppError(404, 'resource_not_found', 'No such repository in this project');
      }
      const [row] = await db
        .insert(plans)
        .values({
          ownerId,
          projectId: project.id,
          repositoryId: req.repositoryId ?? null,
          goal: req.goal,
          status: 'planning',
        })
        .returning();
      if (!row) throw new Error('insert returned nothing');
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'plan.create',
        targetType: 'plan',
        targetId: row.id,
        metadata: { goal: req.goal.slice(0, 200), repository: req.repositoryId ?? null },
      });
      changed(ownerId, row.id);
      void draft(row).catch((err: unknown) =>
        deps.log.error({ err, planId: row.id }, 'could not record the end of planning'),
      );
      const [plan] = await toPlans([row]);
      if (!plan) throw planNotFound();
      return plan;
    },

    async list(ownerId: string): Promise<Plan[]> {
      const rows = await db
        .select()
        .from(plans)
        .where(eq(plans.ownerId, ownerId))
        .orderBy(desc(plans.createdAt))
        .limit(50);
      return toPlans(rows);
    },

    /** A running plan is brought up to date first (an approval may have expired meanwhile). */
    async get(ownerId: string, id: string): Promise<PlanDetail> {
      const plan = await ownedPlan(ownerId, id);
      if (plan.status === 'running') await advance(ownerId, id);
      return detail(ownerId, id);
    },

    /** The owner edits the steps of a draft: change, reorder, remove. */
    async updateSteps(ownerId: string, id: string, input: unknown): Promise<PlanDetail> {
      const plan = await ownedPlan(ownerId, id);
      if (plan.status !== 'draft') {
        throw new AppError(409, 'not_draft', 'Only a plan that has not started can be changed');
      }
      const { steps } = updatePlanStepsRequestSchema.parse(input);
      await replaceSteps(id, await checkSteps(ownerId, plan, steps));
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'plan.update',
        targetType: 'plan',
        targetId: id,
        metadata: { steps: steps.length },
      });
      changed(ownerId, id);
      return detail(ownerId, id);
    },

    async approve(ownerId: string, id: string): Promise<PlanDetail> {
      await start(ownerId, id);
      return detail(ownerId, id);
    },

    onPlanChanged(listener: (ownerId: string, planId: string, autoStarted?: boolean) => void) {
      changeListeners.push(listener);
    },

    /** Running plans move on: an agent was resumed (M55). */
    wake: (ownerId: string) => advanceOwner(ownerId),

    /**
     * Gives a step that has not started to another agent (M55): in a draft, or in a running plan
     * while it waits (for earlier steps, a free slot or a paused agent).
     */
    async reassignStep(
      ownerId: string,
      planId: string,
      stepId: string,
      input: unknown,
    ): Promise<PlanDetail> {
      const { agentId } = z.object({ agentId: z.uuid() }).parse(input);
      const plan = await ownedPlan(ownerId, planId);
      if (plan.status !== 'draft' && plan.status !== 'running') {
        throw new AppError(409, 'not_active', 'This plan has already ended');
      }
      const agent = (await agents.list(ownerId)).find((a) => a.id === agentId);
      if (!agent) throw new AppError(400, 'unknown_agent', 'That agent does not exist');
      if (usesWorkspace(agent.tools) && !plan.repositoryId) {
        throw new AppError(
          400,
          'repository_required',
          `"${agent.name}" changes files: this plan has no repository.`,
        );
      }
      await serial(planId, async () => {
        const [step] = await db
          .update(planSteps)
          .set({ agentId: agent.id, agentName: agent.name, note: null })
          .where(
            and(
              eq(planSteps.id, stepId),
              eq(planSteps.planId, planId),
              eq(planSteps.status, 'waiting'),
            ),
          )
          .returning({ title: planSteps.title });
        if (!step) {
          throw new AppError(409, 'step_started', 'Only a step that has not started can move');
        }
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: 'plan.reassign',
          targetType: 'plan',
          targetId: planId,
          metadata: { step: step.title, agent: agent.name },
        });
      });
      changed(ownerId, planId);
      if (plan.status === 'running') await advance(ownerId, planId);
      return detail(ownerId, planId);
    },

    /** A plan with its steps as stored, without moving it on (for its task, M54). */
    view: (ownerId: string, id: string) => detail(ownerId, id),

    /** Stops the plan: running steps are stopped, waiting ones will not start. */
    async cancel(ownerId: string, id: string): Promise<PlanDetail> {
      await ownedPlan(ownerId, id);
      await serial(id, async () => {
        const [row] = await db
          .update(plans)
          .set({ status: 'canceled', finishedAt: new Date() })
          .where(and(eq(plans.id, id), inArray(plans.status, ['planning', 'draft', 'running'])))
          .returning({ id: plans.id });
        if (!row) throw new AppError(409, 'not_active', 'This plan has already ended');
        for (const step of await stepsOf(id)) {
          if (step.status === 'running' && step.runId) {
            await agents.stop(ownerId, step.runId).catch(() => undefined);
          }
          // Changes already waiting for review stay there: the owner still decides on them.
          if (step.status === 'waiting' || step.status === 'running') {
            await db.update(planSteps).set({ status: 'canceled' }).where(eq(planSteps.id, step.id));
          }
        }
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'plan.cancel',
        targetType: 'plan',
        targetId: id,
      });
      changed(ownerId, id);
      return detail(ownerId, id);
    },
  };
}

/** After a restart, plans that were still being drafted cannot finish: mark them. */
export async function recoverInterruptedPlans(db: Database): Promise<number> {
  const rows = await db
    .update(plans)
    .set({
      status: 'failed',
      error: 'Interrupted because the server restarted. Create the plan again.',
      finishedAt: new Date(),
    })
    .where(eq(plans.status, 'planning'))
    .returning({ id: plans.id });
  return rows.length;
}
