import {
  type AgentMethod,
  type Approval,
  APPROVAL_TTL_MS,
  type ApprovalKind,
  commitIdSchema,
  gitCommitDetailSchema,
  gitCommitParamsSchema,
  gitDiffQuerySchema,
  gitDiffSchema,
  gitLogQuerySchema,
  gitLogSchema,
  gitPushParamsSchema,
  type GitStatus,
  gitStatusSchema,
  gitSwitchParamsSchema,
  gitWriteResultSchema,
  listApprovalsQuerySchema,
  MERGE_APPROVAL_TTL_MS,
  type RepositoryTasks,
  type WorkspaceMergeParams,
  TASK_NAME_PATTERN,
  taskResultSchema,
  approveRequestSchema,
  assessRequestRisk,
  type Risk,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, desc, eq, lte, type SQL, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { AgentHub } from '../devices/hub.js';

const { approvals, projectResources } = schema;

const READ_TIMEOUT_MS = 35_000;
const WRITE_TIMEOUT_MS = 40_000;
const NETWORK_TIMEOUT_MS = 130_000;
const TIMEOUTS: Record<Exclude<ApprovalKind, 'task.run' | 'workflow.approve'>, number> = {
  'git.commit': WRITE_TIMEOUT_MS,
  'git.switch': WRITE_TIMEOUT_MS,
  'git.pull': NETWORK_TIMEOUT_MS,
  'git.push': NETWORK_TIMEOUT_MS,
  // Commit, replay on the owner's HEAD, fast-forward: all local, but may touch many files.
  'agent.merge': NETWORK_TIMEOUT_MS,
};
/** What the agent is asked to do for each approved Git kind. */
const METHODS: Record<Exclude<ApprovalKind, 'task.run' | 'workflow.approve'>, AgentMethod> = {
  'git.commit': 'git.commit',
  'git.switch': 'git.switch',
  'git.pull': 'git.pull',
  'git.push': 'git.push',
  'agent.merge': 'workspace.merge',
};

const repositoryNotFound = () => new AppError(404, 'resource_not_found', 'Repository not found');
const approvalNotFound = () => new AppError(404, 'approval_not_found', 'Approval not found');

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type ApprovalRow = typeof approvals.$inferSelect & { resourceLabel: string | null };

function toApproval(r: ApprovalRow): Approval {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    projectId: r.projectId,
    resourceId: r.resourceId,
    resourceLabel: r.resourceLabel,
    deviceId: r.deviceId,
    summary: r.summary,
    risk: { level: r.risk, reasons: r.riskReasons as Risk['reasons'] },
    params: r.params,
    result: r.result ?? null,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null,
    completedAt: r.completedAt?.toISOString() ?? null,
  };
}

export type GitService = ReturnType<typeof createGitService>;

/**
 * Git and local tasks for linked repositories (Phase 2 · M9). Reads go straight to the agent.
 * Writes and task runs are stored as approvals with their exact parameters and only run when the
 * owner approves them; the agent refuses Git writes unless its own config allows them.
 */
export function createGitService(deps: {
  db: Database;
  audit: AuditService;
  hub: AgentHub;
  log: FastifyBaseLogger;
}) {
  const { db, audit, hub } = deps;
  /** Told when an agent's merge was decided and done (the orchestrator, M14). */
  const settledListeners: {
    kind: ApprovalKind;
    listener: (approval: { id: string; ownerId: string }) => void;
  }[] = [];
  /** Tells whoever waits on this kind of approval (orchestrator, workflows) it was decided. */
  const mergeSettled = (kind: ApprovalKind, id: string, ownerId: string) => {
    for (const l of settledListeners) if (l.kind === kind) l.listener({ id, ownerId });
  };

  async function repository(ownerId: string, resourceId: string) {
    const [row] = await db
      .select({
        id: projectResources.id,
        projectId: projectResources.projectId,
        kind: projectResources.kind,
        deviceId: projectResources.deviceId,
        root: projectResources.root,
        path: projectResources.path,
        label: projectResources.label,
      })
      .from(projectResources)
      .where(and(eq(projectResources.id, resourceId), eq(projectResources.ownerId, ownerId)))
      .limit(1);
    if (!row || row.kind !== 'repository') throw repositoryNotFound();
    return row;
  }
  type Repository = Awaited<ReturnType<typeof repository>>;

  const target = (repo: Repository) => ({ root: repo.root, path: repo.path });
  const device = (ownerId: string, repo: Repository) => ({ id: repo.deviceId, ownerId });

  async function ask<T>(
    ownerId: string,
    repo: Repository,
    method: AgentMethod,
    params: Record<string, unknown>,
    result: z.ZodType<T>,
    timeoutMs = READ_TIMEOUT_MS,
  ): Promise<T> {
    const raw = await hub.request(
      device(ownerId, repo),
      method,
      { ...target(repo), ...params },
      timeoutMs,
    );
    const parsed = result.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(502, 'device_bad_response', 'The device sent an invalid answer');
    }
    return parsed.data;
  }

  async function auditRead(ownerId: string, repo: Repository, view: string, extra = {}) {
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      action: 'git.read',
      targetType: 'resource',
      targetId: repo.id,
      metadata: { label: repo.label, view, ...extra },
    });
  }

  const selectApproval = () =>
    db
      .select({
        id: approvals.id,
        ownerId: approvals.ownerId,
        projectId: approvals.projectId,
        resourceId: approvals.resourceId,
        deviceId: approvals.deviceId,
        kind: approvals.kind,
        status: approvals.status,
        summary: approvals.summary,
        risk: approvals.risk,
        riskReasons: approvals.riskReasons,
        params: approvals.params,
        result: approvals.result,
        error: approvals.error,
        createdAt: approvals.createdAt,
        expiresAt: approvals.expiresAt,
        decidedAt: approvals.decidedAt,
        completedAt: approvals.completedAt,
        resourceLabel: projectResources.label,
      })
      .from(approvals)
      .leftJoin(projectResources, eq(projectResources.id, approvals.resourceId));

  async function getApproval(ownerId: string, id: string): Promise<Approval> {
    const [row] = await selectApproval()
      .where(and(eq(approvals.id, id), eq(approvals.ownerId, ownerId)))
      .limit(1);
    if (!row) throw approvalNotFound();
    return toApproval(row);
  }

  /** Pending approvals past their time are marked expired (lazily, when looked at). */
  async function expireOld(ownerId: string) {
    await db
      .update(approvals)
      .set({ status: 'expired' })
      .where(
        and(
          eq(approvals.ownerId, ownerId),
          eq(approvals.status, 'pending'),
          lte(approvals.expiresAt, sql`now()`),
        ),
      );
  }

  async function request(
    ownerId: string,
    repo: Repository,
    kind: ApprovalKind,
    params: Record<string, unknown>,
    summary: string,
    risk: Risk,
    requestedBy: { type: 'user' | 'agent'; id: string } = { type: 'user', id: ownerId },
  ): Promise<Approval> {
    const [row] = await db
      .insert(approvals)
      .values({
        ownerId,
        projectId: repo.projectId,
        resourceId: repo.id,
        deviceId: repo.deviceId,
        kind,
        summary,
        risk: risk.level,
        riskReasons: risk.reasons,
        params: { ...target(repo), ...params },
        expiresAt: new Date(
          Date.now() + (kind === 'agent.merge' ? MERGE_APPROVAL_TTL_MS : APPROVAL_TTL_MS),
        ),
      })
      .returning({ id: approvals.id });
    if (!row) throw new Error('insert returned nothing');
    await audit.record({
      actorType: requestedBy.type,
      actorId: requestedBy.id,
      ownerId,
      action: 'approval.request',
      targetType: 'approval',
      targetId: row.id,
      metadata: { kind, summary, repository: repo.label, risk: risk.level },
    });
    return getApproval(ownerId, row.id);
  }

  /** Current status, also checking the folder allows Git writes before anything is requested. */
  async function writableStatus(ownerId: string, repo: Repository): Promise<GitStatus> {
    const status = await ask(ownerId, repo, 'git.status', {}, gitStatusSchema);
    if (!status.writable) {
      throw new AppError(
        403,
        'not_allowed',
        `Git changes are off for this folder on the computer. Turn them on there with: acc-agent git-write ${repo.root} on`,
      );
    }
    return status;
  }

  async function finish(
    ownerId: string,
    approval: { id: string; kind: ApprovalKind; summary: string },
    outcome:
      | { status: 'succeeded' | 'failed' | 'canceled'; result: Record<string, unknown> }
      | { status: 'failed'; error: string },
  ) {
    await db
      .update(approvals)
      .set({
        status: outcome.status,
        result: 'result' in outcome ? outcome.result : null,
        error: 'error' in outcome ? outcome.error : null,
        completedAt: new Date(),
      })
      .where(eq(approvals.id, approval.id));
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      action: approval.kind,
      targetType: 'approval',
      targetId: approval.id,
      metadata: {
        summary: approval.summary,
        outcome: outcome.status,
        ...('error' in outcome ? { error: outcome.error } : {}),
        ...(approval.kind === 'task.run' && 'result' in outcome
          ? { exitCode: outcome.result.exitCode, stopped: outcome.result.stopped }
          : {}),
      },
    });
  }

  const errorMessage = (err: unknown) =>
    err instanceof AppError || err instanceof Error ? err.message : 'The operation failed';

  async function runTask(ownerId: string, row: ApprovalRow) {
    const task = hub.status(row.deviceId).tasks.find((t) => t.name === row.params.name);
    const timeoutMs = ((task?.timeoutSec ?? 3600) + 30) * 1000;
    try {
      const raw = await hub.request(
        { id: row.deviceId, ownerId },
        'task.run',
        { runId: row.id, name: row.params.name },
        timeoutMs,
      );
      const result = taskResultSchema.parse(raw);
      await finish(ownerId, row, {
        status:
          result.stopped === 'canceled'
            ? 'canceled'
            : result.exitCode === 0 && !result.stopped
              ? 'succeeded'
              : 'failed',
        result,
      });
    } catch (err) {
      await finish(ownerId, row, { status: 'failed', error: errorMessage(err) });
    }
  }

  return {
    onMergeSettled(listener: (approval: { id: string; ownerId: string }) => void) {
      settledListeners.push({ kind: 'agent.merge', listener });
    },

    /** Told when an approval of this kind was approved (and done), rejected or canceled. */
    onApprovalSettled(
      kind: ApprovalKind,
      listener: (approval: { id: string; ownerId: string }) => void,
    ) {
      settledListeners.push({ kind, listener });
    },

    /**
     * A new version of a workflow wants to run (Phase 4 · M16): the owner approves the version,
     * with its code shown. Nothing is sent to the computer when it is approved.
     */
    async requestWorkflowApproval(
      ownerId: string,
      resourceId: string,
      params: { file: string; hash: string; language: string; content: string },
      summary: string,
      risk: Risk,
    ) {
      const repo = await repository(ownerId, resourceId);
      return request(ownerId, repo, 'workflow.approve', params, summary, risk);
    },

    // ── Reads ──────────────────────────────────────────────────────────────────────────────
    async status(ownerId: string, resourceId: string) {
      const repo = await repository(ownerId, resourceId);
      const status = await ask(ownerId, repo, 'git.status', {}, gitStatusSchema);
      await auditRead(ownerId, repo, 'status');
      return status;
    },

    async log(ownerId: string, resourceId: string, query: unknown) {
      const repo = await repository(ownerId, resourceId);
      const q = gitLogQuerySchema.parse(query);
      const log = await ask(ownerId, repo, 'git.log', q, gitLogSchema);
      await auditRead(ownerId, repo, 'history');
      return log;
    },

    async commit(ownerId: string, resourceId: string, commit: string) {
      const repo = await repository(ownerId, resourceId);
      const id = commitIdSchema.parse(commit);
      const detail = await ask(ownerId, repo, 'git.show', { commit: id }, gitCommitDetailSchema);
      await auditRead(ownerId, repo, 'commit', { commit: detail.id });
      return detail;
    },

    async diff(ownerId: string, resourceId: string, query: unknown) {
      const repo = await repository(ownerId, resourceId);
      const q = gitDiffQuerySchema.parse(query);
      const diff = await ask(ownerId, repo, 'git.diff', q, gitDiffSchema);
      await auditRead(ownerId, repo, 'diff', { file: q.file, commit: q.commit ?? null });
      return diff;
    },

    async tasks(ownerId: string, resourceId: string): Promise<RepositoryTasks> {
      const repo = await repository(ownerId, resourceId);
      const status = hub.status(repo.deviceId);
      return {
        online: status.online,
        tasks: status.tasks
          .filter((t) => t.root === repo.root)
          .map(({ name, command, args, cwd, timeoutSec }) => ({
            name,
            command,
            args,
            cwd,
            timeoutSec,
          })),
      };
    },

    // ── Requests: each becomes a pending approval ────────────────────────────────────────────
    async requestCommit(ownerId: string, resourceId: string, body: unknown) {
      const repo = await repository(ownerId, resourceId);
      const params = gitCommitParamsSchema.parse(body);
      const status = await writableStatus(ownerId, repo);
      const subject = params.message.split('\n')[0] ?? '';
      return request(
        ownerId,
        repo,
        'git.commit',
        params,
        `Commit ${plural(params.files.length, 'file')} to ${status.branch ?? 'detached HEAD'}: “${subject.slice(0, 80)}”`,
        assessRequestRisk('git.commit'),
      );
    },

    async requestSwitch(ownerId: string, resourceId: string, body: unknown) {
      const repo = await repository(ownerId, resourceId);
      const params = gitSwitchParamsSchema.parse(body);
      const status = await writableStatus(ownerId, repo);
      if (!params.create && !status.branches.includes(params.branch)) {
        throw new AppError(404, 'branch_not_found', 'There is no branch with that name');
      }
      if (params.create && status.branches.includes(params.branch)) {
        throw new AppError(409, 'conflict', 'A branch with that name already exists');
      }
      return request(
        ownerId,
        repo,
        'git.switch',
        params,
        params.create
          ? `Create branch ${params.branch} from ${status.branch ?? status.head?.slice(0, 7) ?? 'HEAD'} and switch to it`
          : `Switch to branch ${params.branch}`,
        assessRequestRisk('git.switch'),
      );
    },

    async requestPull(ownerId: string, resourceId: string) {
      const repo = await repository(ownerId, resourceId);
      const status = await writableStatus(ownerId, repo);
      if (!status.branch || !status.upstream) {
        throw new AppError(400, 'no_upstream', 'This branch does not track a remote branch');
      }
      return request(
        ownerId,
        repo,
        'git.pull',
        {},
        `Pull ${status.upstream} into ${status.branch} (fast-forward only)`,
        assessRequestRisk('git.pull'),
      );
    },

    async requestPush(ownerId: string, resourceId: string, body: unknown) {
      const repo = await repository(ownerId, resourceId);
      const params = gitPushParamsSchema.parse(body);
      const status = await writableStatus(ownerId, repo);
      if (status.branch !== params.branch || status.head !== params.expectedHead) {
        throw new AppError(409, 'stale', 'The branch changed; review it again');
      }
      return request(
        ownerId,
        repo,
        'git.push',
        params,
        status.upstream
          ? `Push ${plural(status.ahead, 'commit')} from ${params.branch} to ${status.upstream}`
          : `Push ${params.branch} as a new remote branch`,
        assessRequestRisk('git.push'),
      );
    },

    /**
     * An agent run ended with changes in its worktree: ask the owner to merge them (M13). Only
     * the agents service calls this, with the diff hash it stored; the merge re-checks it.
     */
    async requestMerge(
      ownerId: string,
      resourceId: string,
      runId: string,
      params: Omit<WorkspaceMergeParams, 'root' | 'path'>,
      summary: string,
      risk: Risk,
    ) {
      const repo = await repository(ownerId, resourceId);
      return request(ownerId, repo, 'agent.merge', params, summary, risk, {
        type: 'agent',
        id: runId,
      });
    },

    /** A merge's risk changed (its review finished); only while the owner has not decided. */
    async updateRisk(ownerId: string, id: string, risk: Risk) {
      await db
        .update(approvals)
        .set({ risk: risk.level, riskReasons: risk.reasons })
        .where(
          and(
            eq(approvals.id, id),
            eq(approvals.ownerId, ownerId),
            eq(approvals.status, 'pending'),
          ),
        );
    },

    async requestTask(ownerId: string, resourceId: string, name: string) {
      const repo = await repository(ownerId, resourceId);
      if (!TASK_NAME_PATTERN.test(name)) throw new AppError(404, 'unknown_task', 'No such task');
      const status = hub.status(repo.deviceId);
      if (!status.online) {
        throw new AppError(409, 'device_offline', 'This device is offline. Start the agent on it.');
      }
      const task = status.tasks.find((t) => t.name === name && t.root === repo.root);
      if (!task) throw new AppError(404, 'unknown_task', 'No such task on this computer');
      return request(
        ownerId,
        repo,
        'task.run',
        { name },
        `Run task “${name}”: ${[task.command, ...task.args].join(' ')}`.slice(0, 300),
        assessRequestRisk('task.run'),
      );
    },

    // ── Approvals ──────────────────────────────────────────────────────────────────────────
    async list(ownerId: string, query: unknown) {
      const q = listApprovalsQuerySchema.parse(query);
      await expireOld(ownerId);
      const where: SQL[] = [eq(approvals.ownerId, ownerId)];
      if (q.resourceId) where.push(eq(approvals.resourceId, q.resourceId));
      if (q.status) where.push(eq(approvals.status, q.status));
      if (q.kind) where.push(eq(approvals.kind, q.kind));
      const rows = await selectApproval()
        .where(and(...where))
        .orderBy(desc(approvals.createdAt))
        .limit(q.limit);
      return rows.map(toApproval);
    },

    get: getApproval,

    /**
     * Approves and runs. Only a pending, unexpired approval moves to running (one conditional
     * update), so the same approval can never run twice. Git writes are awaited; tasks run in the
     * background and are polled.
     */
    async approve(
      ownerId: string,
      id: string,
      body?: unknown,
      /** Approved by a standing rule of the owner (M53), not a click: audited as such. */
      opts: { rule?: string } = {},
    ): Promise<Approval> {
      // Higher risk needs more than a click (spec §9.1). Checked against the stored risk, so a
      // review that raised it meanwhile is not approved on an outdated screen.
      const confirm = approveRequestSchema.parse(body ?? {});
      const current = await getApproval(ownerId, id);
      if (current.status === 'pending') {
        if (current.risk.level === 'high' && !confirm.acknowledged) {
          throw new AppError(
            409,
            'confirmation_required',
            'This is high risk: confirm that you reviewed it before approving.',
          );
        }
        const expected = (current.resourceLabel ?? '').trim().toLowerCase();
        if (
          current.risk.level === 'critical' &&
          (!expected || (confirm.confirmText ?? '').trim().toLowerCase() !== expected)
        ) {
          throw new AppError(
            409,
            'confirmation_required',
            `This is critical: type the repository name (${current.resourceLabel ?? '—'}) to approve.`,
          );
        }
      }
      const [row] = await db
        .update(approvals)
        .set({ status: 'running', decidedAt: new Date() })
        .where(
          and(
            eq(approvals.id, id),
            eq(approvals.ownerId, ownerId),
            eq(approvals.status, 'pending'),
            sql`${approvals.expiresAt} > now()`,
          ),
        )
        .returning();
      if (!row) {
        await expireOld(ownerId);
        const current = await getApproval(ownerId, id);
        throw new AppError(409, 'not_pending', `This approval is ${current.status}`);
      }
      const approval = { ...row, resourceLabel: null };
      await audit.record({
        actorType: opts.rule ? 'system' : 'user',
        actorId: opts.rule ? null : ownerId,
        ownerId,
        action: 'approval.approve',
        targetType: 'approval',
        targetId: id,
        metadata: {
          kind: row.kind,
          summary: row.summary,
          risk: row.risk,
          ...(opts.rule && { rule: opts.rule }),
        },
      });

      if (row.kind === 'workflow.approve') {
        // Approving a version only records it; the workflow service starts what waited for it.
        await finish(ownerId, approval, { status: 'succeeded', result: { approved: true } });
        mergeSettled(row.kind, id, ownerId);
        return getApproval(ownerId, id);
      }
      if (row.kind === 'task.run') {
        void runTask(ownerId, approval).catch((err: unknown) =>
          deps.log.error({ err, approvalId: id }, 'task run bookkeeping failed'),
        );
        return getApproval(ownerId, id);
      }
      try {
        const raw = await hub.request(
          { id: row.deviceId, ownerId },
          METHODS[row.kind],
          row.params,
          TIMEOUTS[row.kind],
        );
        const result = gitWriteResultSchema.parse(raw);
        await finish(ownerId, approval, { status: 'succeeded', result });
      } catch (err) {
        await finish(ownerId, approval, { status: 'failed', error: errorMessage(err) });
      }
      mergeSettled(row.kind, id, ownerId);
      return getApproval(ownerId, id);
    },

    async reject(ownerId: string, id: string): Promise<Approval> {
      const [row] = await db
        .update(approvals)
        .set({ status: 'rejected', decidedAt: new Date() })
        .where(
          and(
            eq(approvals.id, id),
            eq(approvals.ownerId, ownerId),
            eq(approvals.status, 'pending'),
          ),
        )
        .returning({
          id: approvals.id,
          kind: approvals.kind,
          summary: approvals.summary,
          deviceId: approvals.deviceId,
          params: approvals.params,
        });
      if (!row) {
        const current = await getApproval(ownerId, id);
        throw new AppError(409, 'not_pending', `This approval is ${current.status}`);
      }
      if (row.kind === 'agent.merge') {
        // Discarded: the run's worktree and branch go too. If the computer is offline they stay
        // in the agent's data folder, unused.
        await hub
          .request({ id: row.deviceId, ownerId }, 'workspace.remove', {
            root: row.params.root,
            path: row.params.path,
            id: row.params.id,
          })
          .catch((err: unknown) =>
            deps.log.warn({ err, approvalId: id }, 'could not remove a discarded worktree'),
          );
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'approval.reject',
        targetType: 'approval',
        targetId: id,
        metadata: { kind: row.kind, summary: row.summary },
      });
      mergeSettled(row.kind, id, ownerId);
      return getApproval(ownerId, id);
    },

    /** Stops a running task. Git writes are short and cannot be canceled. */
    async cancel(ownerId: string, id: string): Promise<Approval> {
      const approval = await getApproval(ownerId, id);
      if (approval.kind !== 'task.run' || approval.status !== 'running') {
        throw new AppError(409, 'not_running', 'Only a running task can be stopped');
      }
      await hub.request({ id: approval.deviceId, ownerId }, 'task.cancel', { runId: id });
      return getApproval(ownerId, id);
    },
  };
}

/** After a restart nothing is running any more: record that instead of leaving it open. */
export async function recoverInterruptedApprovals(db: Database): Promise<number> {
  const rows = await db
    .update(approvals)
    .set({
      status: 'failed',
      error: 'Interrupted: the server restarted while this was running',
      completedAt: new Date(),
    })
    .where(eq(approvals.status, 'running'))
    .returning({ id: approvals.id });
  return rows.length;
}
