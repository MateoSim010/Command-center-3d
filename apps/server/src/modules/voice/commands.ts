import { type AgentToolSpec, costUsd } from '@acc/ai';
import { type Agent, usesWorkspace, type Workflow } from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { PlanService } from '../agents/plans.js';
import type { AgentService } from '../agents/service.js';
import type { AiService } from '../ai/service.js';
import type { AuditService } from '../audit/service.js';
import type { AuthenticatedDevice } from '../devices/hub.js';
import { projectOverview } from '../projects/overview.js';
import type { ProjectsService } from '../projects/service.js';
import type { UsageService } from '../usage/service.js';
import type { WorkflowService } from '../workflows/service.js';
import { findByName, type Language, phrases, type StatusCounts } from './intents.js';

const { projectResources } = schema;

/** A spoken "shall I?" waits this long for "yes" or "no". */
export const CONFIRM_TTL_MS = 30_000;

/** An action Jarvis proposed and waits to have confirmed (all medium risk, TDR 0031). */
export type VoiceAction =
  | { kind: 'start_agent'; agent: Agent; projectId: string; projectName: string; task: string }
  | { kind: 'make_plan'; projectId: string; projectName: string; goal: string }
  | { kind: 'run_workflow'; workflow: Workflow; input: string | null };

/** The model's choice, before the server checked it. */
const choiceSchema = z.discriminatedUnion('tool', [
  z.object({
    tool: z.literal('start_agent'),
    agent: z.string().min(1).max(100),
    project: z.string().min(1).max(200),
    task: z.string().min(1).max(4000),
  }),
  z.object({
    tool: z.literal('make_plan'),
    project: z.string().min(1).max(200),
    goal: z.string().min(1).max(4000),
  }),
  z.object({
    tool: z.literal('run_workflow'),
    workflow: z.string().min(1).max(200),
    input: z.string().max(4000).nullable().default(null),
  }),
]);

const TOOLS: AgentToolSpec[] = [
  {
    name: 'start_agent',
    description: "Start one of the owner's agents on a task in a project.",
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'The agent name, from the list.' },
        project: { type: 'string', description: 'The project name, from the list.' },
        task: {
          type: 'string',
          description: 'The task, complete on its own, in the language of the request.',
        },
      },
      required: ['agent', 'project', 'task'],
    },
  },
  {
    name: 'make_plan',
    description: 'Have the orchestrator plan a bigger goal in a project (the owner approves it).',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'The project name, from the list.' },
        goal: { type: 'string', description: 'The goal, in the language of the request.' },
      },
      required: ['project', 'goal'],
    },
  },
  {
    name: 'run_workflow',
    description: 'Run one of the workflows (scripts) on the owner’s computer.',
    inputSchema: {
      type: 'object',
      properties: {
        workflow: { type: 'string', description: 'The workflow file, from the list.' },
        input: { type: 'string', description: 'Input for the workflow, if the owner gave any.' },
      },
      required: ['workflow'],
    },
  },
];

export type VoiceCommands = ReturnType<typeof createVoiceCommands>;

/**
 * What spoken commands can do (TDR 0031). Every action goes through the same service as in the
 * app, so limits, budgets, approvals and the audit log apply unchanged.
 */
export function createVoiceCommands(deps: {
  db: Database;
  audit: AuditService;
  ai: AiService;
  usage: UsageService;
  projects: ProjectsService;
  agents: AgentService;
  plans: PlanService;
  workflows: WorkflowService;
  log: FastifyBaseLogger;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  /** One "shall I?" per satellite at a time. */
  const pending = new Map<string, { action: VoiceAction; expiresAt: number }>();

  async function activeProjects(ownerId: string) {
    return deps.projects.list(ownerId, false);
  }

  return {
    /** Counts what waits for the owner, in one project or all of them. Null: no such project. */
    async status(ownerId: string, projectName: string | null): Promise<StatusCounts | null> {
      const all = await activeProjects(ownerId);
      const chosen = projectName ? findByName(all, projectName, (p) => p.name) : null;
      if (projectName && !chosen) return null;
      const counts: StatusCounts = {
        project: chosen?.name ?? null,
        approvals: 0,
        runsRunning: 0,
        plansActive: 0,
        failures: 0,
      };
      for (const project of chosen ? [chosen] : all) {
        const o = await projectOverview(deps.db, ownerId, project.id);
        counts.approvals += o.attention.filter((a) => a.kind === 'approval').length;
        counts.runsRunning += o.work.runsRunning;
        counts.plansActive += o.work.plansActive;
        counts.failures += o.work.runsFailed7d + o.work.workflowFailures7d;
      }
      return counts;
    },

    /**
     * Lets a model pick the action a request asks for, from a fixed set of tools, then checks
     * every name it chose. Returns the action, or a sentence saying why there is none.
     */
    async choose(
      device: AuthenticatedDevice,
      request: string,
      language: Language,
    ): Promise<{ action: VoiceAction } | { say: string } | null> {
      const say = phrases(language);
      const ownerId = device.ownerId;
      const [projects, agents, listed] = await Promise.all([
        activeProjects(ownerId),
        deps.agents.list(ownerId),
        deps.workflows.list(ownerId).catch(() => ({ workflows: [] as Workflow[] })),
      ]);
      const route = await deps.ai.route(ownerId, {
        turns: [{ role: 'user', content: request }],
        minTier: 'balanced',
        minTierReason: 'choosing an action to carry out',
      });
      const driver = route.adapter.agent;
      if (!driver) return { say: say.notUnderstood };
      await deps.usage.assertWithinBudget(ownerId, null);
      await deps.audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'ai.request',
        targetType: 'device',
        targetId: device.id,
        metadata: { provider: route.adapter.id, model: route.model.id, source: 'voice-command' },
      });
      const system = [
        "You turn a spoken request to the owner's AI Command Center into exactly one tool call.",
        'Use only names from the lists below. Write tasks and goals in the language of the request.',
        'If the request does not ask to start an agent, make a plan or run a workflow, call no tool.',
        '',
        `Projects: ${projects.map((p) => p.name).join(' | ') || '(none)'}`,
        `Agents: ${agents.map((a) => `${a.name} (${a.description || 'no description'})`).join(' | ') || '(none)'}`,
        `Workflows: ${listed.workflows.map((w) => `${w.file}${w.description ? ` (${w.description})` : ''}`).join(' | ') || '(none)'}`,
      ].join('\n');
      const turn = await driver.turn({
        apiKey: route.apiKey,
        model: route.model.id,
        system,
        tools: TOOLS,
        transcript: driver.start(request),
      });
      await deps.usage.record({
        ownerId,
        projectId: null,
        provider: route.adapter.id,
        model: turn.model,
        inputTokens:
          turn.usage.inputTokens +
          turn.usage.cacheReadInputTokens +
          turn.usage.cacheCreationInputTokens,
        outputTokens: turn.usage.outputTokens,
        costUsd: costUsd(route.model, turn.usage),
        estimated: false,
      });
      const call = turn.calls[0];
      // Not an agent, plan or workflow ("start Spotify"): answered as a normal request (M51).
      if (!call) return null;
      const parsed = choiceSchema.safeParse(
        call ? { tool: call.name, ...(call.input as object) } : {},
      );
      if (!parsed.success) return { say: say.notUnderstood };
      const choice = parsed.data;

      if (choice.tool === 'run_workflow') {
        const workflow = findByName(listed.workflows, choice.workflow, (w) =>
          w.file.replace(/\.(ts|js|mjs|py)$/, ''),
        );
        if (!workflow) return { say: say.unknownWorkflow(choice.workflow) };
        const label = workflow.file.replace(/\.(ts|js|mjs|py)$/, '');
        if (!workflow.approved) return { say: say.workflowNotApproved(label) };
        return { action: { kind: 'run_workflow', workflow, input: choice.input } };
      }
      const project = findByName(projects, choice.project, (p) => p.name);
      if (!project) return { say: say.unknownProject(choice.project) };
      if (choice.tool === 'make_plan') {
        return {
          action: {
            kind: 'make_plan',
            projectId: project.id,
            projectName: project.name,
            goal: choice.goal,
          },
        };
      }
      const agent = findByName(agents, choice.agent, (a) => a.name);
      if (!agent) return { say: say.unknownAgent(choice.agent) };
      return {
        action: {
          kind: 'start_agent',
          agent,
          projectId: project.id,
          projectName: project.name,
          task: choice.task,
        },
      };
    },

    /** The question to ask before carrying an action out. */
    question(action: VoiceAction, language: Language): string {
      const say = phrases(language);
      if (action.kind === 'start_agent') {
        return say.confirmAgent(action.agent.name, action.projectName, action.task);
      }
      if (action.kind === 'make_plan') return say.confirmPlan(action.projectName, action.goal);
      return say.confirmWorkflow(action.workflow.file.replace(/\.(ts|js|mjs|py)$/, ''));
    },

    propose(deviceId: string, action: VoiceAction) {
      pending.set(deviceId, { action, expiresAt: now() + CONFIRM_TTL_MS });
    },

    /** The action waiting for this satellite's "yes", if it has not expired. Taken once. */
    take(deviceId: string): VoiceAction | null {
      const entry = pending.get(deviceId);
      pending.delete(deviceId);
      return entry && entry.expiresAt > now() ? entry.action : null;
    },

    has(deviceId: string): boolean {
      const entry = pending.get(deviceId);
      return !!entry && entry.expiresAt > now();
    },

    /** Carries out a confirmed action through its own service and says what happened. */
    async execute(device: AuthenticatedDevice, action: VoiceAction, language: Language) {
      const say = phrases(language);
      const ownerId = device.ownerId;
      try {
        let result: string;
        if (action.kind === 'start_agent') {
          let repositoryId: string | undefined;
          if (usesWorkspace(action.agent.tools)) {
            // An agent that changes files needs the project's repository; only pick it when
            // there is exactly one, otherwise the owner chooses in the app.
            const repos = await deps.db
              .select({ id: projectResources.id })
              .from(projectResources)
              .where(
                and(
                  eq(projectResources.ownerId, ownerId),
                  eq(projectResources.projectId, action.projectId),
                  eq(projectResources.kind, 'repository'),
                ),
              );
            if (repos.length === 1) repositoryId = repos[0]!.id;
          }
          await deps.agents.startRun(ownerId, action.agent.id, {
            projectId: action.projectId,
            task: action.task,
            ...(repositoryId && { repositoryId }),
          });
          result = say.startedAgent(action.agent.name);
        } else if (action.kind === 'make_plan') {
          await deps.plans.create(ownerId, { projectId: action.projectId, goal: action.goal });
          result = say.startedPlan();
        } else {
          await deps.workflows.start(ownerId, action.workflow.repositoryId, {
            file: action.workflow.file,
            hash: action.workflow.hash,
            ...(action.input && { input: action.input }),
          });
          result = say.startedWorkflow(action.workflow.file.replace(/\.(ts|js|mjs|py)$/, ''));
        }
        await deps.audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: 'voice.command',
          targetType: 'device',
          targetId: device.id,
          metadata: { device: device.name, command: action.kind, confirmed: 'voice' },
        });
        return result;
      } catch (error) {
        if (!(error instanceof AppError)) {
          deps.log.error({ err: error, deviceId: device.id }, 'voice command failed');
        }
        return say.failed(error instanceof AppError ? error.message : 'unknown error');
      }
    },
  };
}
