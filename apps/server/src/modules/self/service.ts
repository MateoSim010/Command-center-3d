import {
  type AgentRun,
  changeRequestSchema,
  RUN_LIMITS,
  type SelfConfig,
  selfChangeDecision,
  type SelfDecision,
  type SelfStatus,
  updateSelfConfigSchema,
  type WorkspaceChanges,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { AppError } from '../../http/errors.js';
import type { AgentService } from '../agents/service.js';
import { checkEvidence } from '../agents/review.js';
import type { AuditService } from '../audit/service.js';
import type { AgentHub } from '../devices/hub.js';
import type { GitService } from '../git/service.js';

const { selfChangeConfig, projectResources, projects, devices, agentRuns, agentRunEvents } = schema;

export type SelfService = ReturnType<typeof createSelfService>;

const DEFAULT_CONFIG: SelfConfig = { repositoryId: null, check: null, autoMerge: true };
const RULE = 'small change to the Command Center with a green check (owner rule, M53)';

/**
 * What the Developer is told, around the owner's own words. The first line is the change's name:
 * it becomes the commit's subject.
 */
export function selfChangeTask(title: string, request: string, check: string): string {
  return [
    title.trim(),
    '',
    'Change the AI Command Center itself (its own code, in this repository), as the owner asked:',
    '',
    request.trim(),
    '',
    'How to work:',
    '- First read README.md, CLAUDE.md if there is one, and the code around the change; follow its style and structure.',
    '- Keep the change as small as the request allows. Do not touch the database, dependencies, CI, sign-in, secrets, devices or the local agent unless the request needs it.',
    '- Add or update tests for what changes, and keep texts in both English and Dutch where the app has them.',
    `- Run the check "${check}" and fix what fails until it passes. Run it again after your last edit.`,
    '- Finish with what you changed and why, and the result of the check.',
  ].join('\n');
}

/**
 * Changing the Command Center itself (Phase 9 · M53, TDR 0059): the owner names the repository
 * that holds its code and the check that must pass. A change runs as the Developer agent in a
 * worktree; afterwards a small change with a green check merges by the owner's rule, anything
 * else waits for the owner's approval like every merge.
 */
export function createSelfService(deps: {
  db: Database;
  audit: AuditService;
  agents: AgentService;
  git: GitService;
  hub: () => AgentHub;
  log: FastifyBaseLogger;
}) {
  const { db, audit } = deps;

  async function config(ownerId: string): Promise<SelfConfig> {
    const [row] = await db
      .select()
      .from(selfChangeConfig)
      .where(eq(selfChangeConfig.ownerId, ownerId))
      .limit(1);
    return row
      ? { repositoryId: row.repositoryId, check: row.checkTask, autoMerge: row.autoMerge }
      : DEFAULT_CONFIG;
  }

  async function repositories(ownerId: string) {
    const rows = await db
      .select({
        id: projectResources.id,
        label: projectResources.label,
        root: projectResources.root,
        projectId: projects.id,
        projectName: projects.name,
        deviceId: devices.id,
        deviceName: devices.name,
      })
      .from(projectResources)
      .innerJoin(projects, eq(projects.id, projectResources.projectId))
      .innerJoin(devices, eq(devices.id, projectResources.deviceId))
      .where(and(eq(projectResources.ownerId, ownerId), eq(projectResources.kind, 'repository')))
      .orderBy(projects.name, projectResources.label);
    return rows.map((r) => ({ ...r, online: deps.hub().status(r.deviceId).online }));
  }

  async function status(ownerId: string): Promise<SelfStatus> {
    const cfg = await config(ownerId);
    const repos = await repositories(ownerId);
    const repo = repos.find((r) => r.id === cfg.repositoryId) ?? null;
    const checks = repo
      ? deps
          .hub()
          .status(repo.deviceId)
          .tasks.filter((t) => t.root === repo.root)
          .map((t) => t.name)
      : [];
    const reason = !repo
      ? 'Choose the repository that holds the Command Center’s own code.'
      : !repo.online
        ? `${repo.deviceName} is offline. Start the agent there: pnpm agent start`
        : !cfg.check
          ? 'Choose the check that must pass.'
          : !checks.includes(cfg.check)
            ? `The check "${cfg.check}" is not allowed for this folder on ${repo.deviceName}.`
            : null;
    const view = ({ root: _root, deviceId: _device, ...r }: (typeof repos)[number]) => r;
    return {
      config: cfg,
      repository: repo ? view(repo) : null,
      repositories: repos.map(view),
      checks,
      ready: reason === null,
      reason,
    };
  }

  /** After a self-change run: decide its merge by the owner's rule, and record why. */
  async function settle(runId: string, ownerId: string) {
    const [run] = await db
      .select({
        selfChange: agentRuns.selfChange,
        status: agentRuns.status,
        approvalId: agentRuns.approvalId,
        changes: agentRuns.workspaceChanges,
      })
      .from(agentRuns)
      .where(eq(agentRuns.id, runId))
      .limit(1);
    if (!run?.selfChange || !run.approvalId || !run.changes) return;
    const cfg = await config(ownerId);
    const approval = await deps.git.get(ownerId, run.approvalId);
    if (approval.status !== 'pending') return;
    const events = await db
      .select({
        tool: agentRunEvents.tool,
        input: agentRunEvents.input,
        output: agentRunEvents.output,
        isError: agentRunEvents.isError,
      })
      .from(agentRunEvents)
      .where(eq(agentRunEvents.runId, runId))
      .orderBy(agentRunEvents.seq);
    const decision: SelfDecision = selfChangeDecision({
      autoMerge: cfg.autoMerge,
      check: cfg.check,
      runSucceeded: run.status === 'succeeded',
      files: (run.changes as WorkspaceChanges).files,
      checks: checkEvidence(events),
      riskLevel: approval.risk.level,
    });
    await audit.record({
      actorType: 'system',
      ownerId,
      action: decision.auto ? 'self.auto_merge' : 'self.review_needed',
      targetType: 'agent_run',
      targetId: runId,
      metadata: {
        reasons: decision.reasons,
        files: (run.changes as WorkspaceChanges).files.length,
      },
    });
    // The merge first: the decision shows once it is settled (the chat follows the run).
    try {
      if (decision.auto) await deps.git.approve(ownerId, run.approvalId, {}, { rule: RULE });
    } finally {
      await db.update(agentRuns).set({ selfDecision: decision }).where(eq(agentRuns.id, runId));
    }
  }

  deps.agents.onRunSettled((run) => {
    void settle(run.id, run.ownerId).catch((err: unknown) =>
      deps.log.error({ err, runId: run.id }, 'could not settle a self-change run'),
    );
  });

  return {
    status,

    async update(ownerId: string, input: unknown): Promise<SelfStatus> {
      const body = updateSelfConfigSchema.parse(input);
      const next = { ...(await config(ownerId)), ...body };
      if (body.repositoryId) {
        const repos = await repositories(ownerId);
        if (!repos.some((r) => r.id === body.repositoryId)) {
          throw new AppError(404, 'resource_not_found', 'No such repository');
        }
      }
      await db
        .insert(selfChangeConfig)
        .values({
          ownerId,
          repositoryId: next.repositoryId,
          checkTask: next.check,
          autoMerge: next.autoMerge,
        })
        .onConflictDoUpdate({
          target: selfChangeConfig.ownerId,
          set: {
            repositoryId: next.repositoryId,
            checkTask: next.check,
            autoMerge: next.autoMerge,
            updatedAt: new Date(),
          },
        });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'self.configure',
        targetType: 'user',
        targetId: ownerId,
        metadata: { ...body },
      });
      return status(ownerId);
    },

    /** Starts the Developer on a change the owner asked for. */
    async change(ownerId: string, input: unknown): Promise<AgentRun> {
      const req = changeRequestSchema.parse(input);
      const s = await status(ownerId);
      if (!s.ready || !s.repository || !s.config.check) {
        throw new AppError(409, 'self_not_ready', s.reason ?? 'Set up self-changes in Settings.');
      }
      const developer = (await deps.agents.list(ownerId)).find((a) => a.builtin === 'developer');
      if (!developer) throw new AppError(404, 'agent_not_found', 'The Developer agent is missing');
      const run = await deps.agents.startRun(
        ownerId,
        developer.id,
        {
          projectId: s.repository.projectId,
          repositoryId: s.repository.id,
          task: selfChangeTask(
            req.title ?? (req.request.split('\n')[0] ?? '').slice(0, 72),
            req.request,
            s.config.check,
          ),
          maxSteps: RUN_LIMITS.maxSteps,
          budgetUsd: 3,
        },
        { selfChange: true },
      );
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'self.change',
        targetType: 'agent_run',
        targetId: run.id,
        metadata: { repository: s.repository.label, check: s.config.check },
      });
      return run;
    },
  };
}
