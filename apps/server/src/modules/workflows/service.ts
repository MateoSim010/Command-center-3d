import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { costUsd, ProviderError } from '@acc/ai';
import type { listWorkflowsResponseSchema } from '@acc/contracts';
import {
  assessWorkflowRisk,
  parseCron,
  importWorkflowRequestSchema,
  inspectWorkflow,
  WORKFLOW_PACKAGE_FORMAT,
  type WorkflowPackage,
  type WorkflowVersion,
  createWorkflowTriggerRequestSchema,
  draftWorkflowRequestSchema,
  saveWorkflowRequestSchema,
  WORKFLOW_FILE_PATTERN,
  type WorkflowDraft,
  workflowFileSchema,
  workflowLanguage,
  MAX_WORKFLOW_INPUT_BYTES,
  nextCronTime,
  RETRY_LIMITS,
  retryDelayMs,
  updateWorkflowTriggerRequestSchema,
  WEBHOOK_PATH_PREFIX,
  type WorkflowRunTrigger,
  type WorkflowTrigger,
  parseWorkflowResult,
  startWorkflowRunRequestSchema,
  taskResultSchema,
  WORKFLOW_TIMEOUT,
  type Workflow,
  type WorkflowFile,
  workflowListResultSchema,
  workflowReadResultSchema,
  type WorkflowRun,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, desc, eq, gt, inArray, isNotNull, lte, sql, sum } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { AiService } from '../ai/service.js';
import type { AuditService } from '../audit/service.js';
import type { AgentHub } from '../devices/hub.js';
import type { GitService } from '../git/service.js';
import { projectPaused } from '../projects/service.js';
import type { UsageService } from '../usage/service.js';

const {
  approvals,
  projectResources,
  projects,
  workflowDrafts,
  workflowRuns,
  workflowTriggers,
  workflowVersions,
} = schema;

const DRAFT_TIME_LIMIT_MS = 2 * 60 * 1000;
const draftSchema = z.object({
  code: z
    .string()
    .min(1)
    .max(256 * 1024),
  summary: z.string().max(2000),
});
const LANGUAGE_NOTES: Record<string, string> = {
  typescript:
    'TypeScript run directly by Node.js 24 with type stripping: use only erasable types (no enums, no namespaces, no parameter properties). Use only Node built-ins (node:fs, node:path, fetch).',
  javascript: 'JavaScript run by Node.js 24. Use only Node built-ins (node:fs, node:path, fetch).',
  python: 'Python 3 run with python3 -u. Use only the standard library.',
};
const DRAFT_SYSTEM = [
  'You write workflow scripts for the AI Command Center. A workflow is one file that runs on the',
  "owner's computer, in the repository's folder, without any AI at run time. Rules:",
  '- The first line is a comment that says in one sentence what the workflow does.',
  '- Input: JSON text in the environment variable ACC_WORKFLOW_INPUT (may be "null").',
  '- Result: print one line "::result::" followed by JSON at the end.',
  '- Print short progress lines; exit with a non-zero code on failure.',
  '- Be deterministic and safe: no destructive actions unless the instructions ask for them,',
  '  never read or print secrets, and keep network calls to what the instructions need.',
  'Write the complete file. Call submit_workflow once with the code and a short summary of what',
  'it does and anything the owner should check before approving it. Write the summary in the',
  'language of the instructions.',
].join('\n');

const READ_TIMEOUT_MS = 15_000;
const NOT_APPROVED = 'The version was not approved, so the run did not start.';
const runNotFound = () => new AppError(404, 'not_found', 'Workflow run not found');
const repositoryNotFound = () => new AppError(404, 'resource_not_found', 'Repository not found');

type Repo = {
  id: string;
  projectId: string | null;
  deviceId: string;
  root: string;
  path: string;
  label: string;
};
type RunRow = typeof workflowRuns.$inferSelect;
type TriggerRow = typeof workflowTriggers.$inferSelect;

/** How a run is started: by the owner (manual), or by a trigger or a retry (system). */
interface Launch {
  file: string;
  /** The version the owner looked at (manual runs); triggers run the file as it is now. */
  hash?: string | undefined;
  input: unknown;
  timeoutSec: number;
  trigger: WorkflowRunTrigger;
  triggerId?: string | null;
  attempt?: number;
  maxAttempts?: number;
  retryDelaySec?: number;
  retryOf?: string | null;
}

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const triggerNotFound = () => new AppError(404, 'not_found', 'Trigger not found');

export type WorkflowService = ReturnType<typeof createWorkflowService>;

/**
 * Workflows (Phase 4 · M16, spec §14.3). Scripts live in the owner's repositories and run on their
 * computer without any AI. The server lists them, asks the owner to approve each new version once,
 * starts runs, and keeps their output, result and duration.
 */
export function createWorkflowService(deps: {
  db: Database;
  audit: AuditService;
  hub: AgentHub;
  ai: Pick<AiService, 'route'>;
  usage: Pick<UsageService, 'record' | 'assertWithinBudget'>;
  git: Pick<GitService, 'requestWorkflowApproval' | 'onApprovalSettled'>;
  log: FastifyBaseLogger;
}) {
  const { db, audit, hub } = deps;

  async function repositories(ownerId: string, id?: string): Promise<Repo[]> {
    const rows = await db
      .select({
        id: projectResources.id,
        projectId: projectResources.projectId,
        deviceId: projectResources.deviceId,
        root: projectResources.root,
        path: projectResources.path,
        label: projectResources.label,
      })
      .from(projectResources)
      .where(
        and(
          eq(projectResources.ownerId, ownerId),
          eq(projectResources.kind, 'repository'),
          id ? eq(projectResources.id, id) : undefined,
        ),
      );
    return rows;
  }

  async function repository(ownerId: string, id: string): Promise<Repo> {
    const [repo] = await repositories(ownerId, id);
    if (!repo) throw repositoryNotFound();
    return repo;
  }

  async function ask<T>(
    ownerId: string,
    repo: Repo,
    method: 'workflow.list' | 'workflow.read',
    params: Record<string, unknown>,
    result: z.ZodType<T>,
  ): Promise<T> {
    const raw = await hub.request(
      { id: repo.deviceId, ownerId },
      method,
      { root: repo.root, path: repo.path, ...params },
      READ_TIMEOUT_MS,
    );
    const parsed = result.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(502, 'device_bad_response', 'The device sent an invalid answer');
    }
    return parsed.data;
  }

  async function approvedSet(ownerId: string, resourceIds: string[]) {
    const rows = resourceIds.length
      ? await db
          .select({
            resourceId: workflowVersions.resourceId,
            file: workflowVersions.file,
            hash: workflowVersions.hash,
          })
          .from(workflowVersions)
          .where(
            and(
              eq(workflowVersions.ownerId, ownerId),
              inArray(workflowVersions.resourceId, resourceIds),
            ),
          )
      : [];
    return new Set(rows.map((r) => `${r.resourceId}/${r.file}/${r.hash}`));
  }

  async function lastRuns(ownerId: string, resourceIds: string[]) {
    const rows = resourceIds.length
      ? await db
          .select({
            id: workflowRuns.id,
            resourceId: workflowRuns.resourceId,
            file: workflowRuns.file,
            status: workflowRuns.status,
            createdAt: workflowRuns.createdAt,
          })
          .from(workflowRuns)
          .where(
            and(eq(workflowRuns.ownerId, ownerId), inArray(workflowRuns.resourceId, resourceIds)),
          )
          .orderBy(desc(workflowRuns.createdAt))
          .limit(500)
      : [];
    const last = new Map<string, Workflow['lastRun']>();
    for (const r of rows) {
      const key = `${r.resourceId}/${r.file}`;
      if (!last.has(key)) {
        last.set(key, { id: r.id, status: r.status, createdAt: r.createdAt.toISOString() });
      }
    }
    return last;
  }

  async function toWorkflows(ownerId: string, repo: Repo, files: WorkflowFile[]) {
    const approved = await approvedSet(ownerId, [repo.id]);
    const last = await lastRuns(ownerId, [repo.id]);
    return files.map((f): Workflow => ({
      ...f,
      repositoryId: repo.id,
      repositoryLabel: repo.label,
      projectId: repo.projectId,
      approved: approved.has(`${repo.id}/${f.file}/${f.hash}`),
      lastRun: last.get(`${repo.id}/${f.file}`) ?? null,
    }));
  }

  function toRun(r: RunRow, label: string | null): WorkflowRun {
    return {
      id: r.id,
      repositoryId: r.resourceId,
      repositoryLabel: label,
      projectId: r.projectId,
      file: r.file,
      hash: r.hash,
      trigger: r.trigger,
      triggerId: r.triggerId,
      attempt: r.attempt,
      maxAttempts: r.maxAttempts,
      retryOf: r.retryOf,
      nextRetryAt: r.nextRetryAt?.toISOString() ?? null,
      status: r.status,
      input: r.input ?? null,
      result: r.result ?? null,
      output: r.output,
      truncated: r.truncated,
      exitCode: r.exitCode,
      error: r.error,
      durationMs: r.durationMs,
      approvalId: r.approvalId,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
    };
  }

  /** What drafting a workflow with AI has cost (development time). */
  async function devCost(ownerId: string, resourceId: string, file: string) {
    const [row] = await db
      .select({ total: sum(workflowDrafts.costUsd).mapWith(Number) })
      .from(workflowDrafts)
      .where(
        and(
          eq(workflowDrafts.ownerId, ownerId),
          eq(workflowDrafts.resourceId, resourceId),
          eq(workflowDrafts.file, file),
        ),
      );
    return row?.total ?? 0;
  }

  async function runsView(ownerId: string, where: ReturnType<typeof and>, limit = 50) {
    const rows = await db
      .select({ run: workflowRuns, label: projectResources.label, approval: approvals.status })
      .from(workflowRuns)
      .leftJoin(projectResources, eq(projectResources.id, workflowRuns.resourceId))
      .leftJoin(approvals, eq(approvals.id, workflowRuns.approvalId))
      .where(and(eq(workflowRuns.ownerId, ownerId), where))
      .orderBy(desc(workflowRuns.createdAt))
      .limit(limit);
    // A waiting run whose approval was decided while nobody listened (a restart) is settled now:
    // approved, it starts; rejected or lapsed, it never will.
    for (const row of rows) {
      if (row.run.status !== 'awaiting_approval' || !row.run.approvalId) continue;
      if (row.approval === 'succeeded') await approvalSettled(ownerId, row.run.approvalId);
      else if (row.approval !== 'pending' && row.approval !== 'running') {
        await settleWaiting(row.run, NOT_APPROVED);
      } else continue;
      const [fresh] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, row.run.id));
      if (fresh) row.run = fresh;
    }
    return rows.map((r) => toRun(r.run, r.label));
  }

  async function settleWaiting(run: RunRow, error: string) {
    await db
      .update(workflowRuns)
      .set({ status: 'canceled', error, finishedAt: new Date() })
      .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'awaiting_approval')));
  }

  /** Sends the run to the computer and records how it ended. */
  async function execute(run: RunRow, repo: Repo) {
    try {
      const raw = await hub.request(
        { id: repo.deviceId, ownerId: run.ownerId },
        'workflow.run',
        {
          root: repo.root,
          path: repo.path,
          file: run.file,
          hash: run.hash,
          runId: run.id,
          input: JSON.stringify(run.input ?? null),
          timeoutSec: run.timeoutSec,
        },
        (run.timeoutSec + 30) * 1000,
      );
      const r = taskResultSchema.parse(raw);
      const status =
        r.stopped === 'canceled'
          ? 'canceled'
          : r.exitCode === 0 && !r.stopped
            ? 'succeeded'
            : 'failed';
      await db
        .update(workflowRuns)
        .set({
          status,
          output: r.output,
          truncated: r.truncated,
          exitCode: r.exitCode,
          result: parseWorkflowResult(r.output),
          error:
            r.stopped === 'timeout'
              ? `Stopped after the time limit (${run.timeoutSec} s).`
              : status === 'failed'
                ? `Exited with code ${r.exitCode}.`
                : null,
          durationMs: r.durationMs,
          finishedAt: new Date(),
          nextRetryAt: status === 'failed' ? retryAt(run) : null,
        })
        // Only a run still running: one marked interrupted or canceled meanwhile keeps that.
        .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running')));
    } catch (err) {
      await db
        .update(workflowRuns)
        .set({
          status: 'failed',
          error: err instanceof Error ? err.message : 'The run failed',
          finishedAt: new Date(),
          nextRetryAt: retryAt(run),
        })
        .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'running')));
    }
    const [done] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id));
    await audit.record({
      actorType: 'system',
      actorId: null,
      ownerId: run.ownerId,
      action: 'workflow.run_finish',
      targetType: 'workflow_run',
      targetId: run.id,
      metadata: {
        file: run.file,
        status: done?.status ?? null,
        exitCode: done?.exitCode ?? null,
        durationMs: done?.durationMs ?? null,
        attempt: run.attempt,
      },
    });
  }

  /** When a failed run with attempts left is tried again; null when it is not. */
  function retryAt(run: Pick<RunRow, 'attempt' | 'maxAttempts' | 'retryDelaySec'>) {
    return run.attempt < run.maxAttempts
      ? new Date(Date.now() + retryDelayMs(run.retryDelaySec, run.attempt + 1))
      : null;
  }

  /** An approval for this exact version that is still open, so a schedule does not ask twice. */
  async function openApproval(ownerId: string, resourceId: string, file: string, hash: string) {
    const [row] = await db
      .select({ id: approvals.id })
      .from(approvals)
      .where(
        and(
          eq(approvals.ownerId, ownerId),
          eq(approvals.kind, 'workflow.approve'),
          eq(approvals.resourceId, resourceId),
          eq(approvals.status, 'pending'),
          gt(approvals.expiresAt, new Date()),
          sql`${approvals.params}->>'file' = ${file}`,
          sql`${approvals.params}->>'hash' = ${hash}`,
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * Starts a run. The computer reports the file's current version; a version that was never
   * approved first becomes an approval (its code shown) and the run starts once it is approved.
   * The owner's own runs fail loudly; a trigger's run that cannot start is recorded as failed,
   * so the owner sees it and its retries apply.
   */
  async function paused(projectId: string): Promise<boolean> {
    const [row] = await db
      .select({ pausedAt: projects.pausedAt })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return Boolean(row?.pausedAt);
  }

  async function launch(ownerId: string, repo: Repo, l: Launch): Promise<RunRow> {
    const system = l.trigger !== 'manual';
    const inputText = JSON.stringify(l.input ?? null);
    if (Buffer.byteLength(inputText) > MAX_WORKFLOW_INPUT_BYTES) {
      throw new AppError(400, 'too_large', 'The input is too large');
    }
    const id = randomUUID();
    const base = {
      id,
      ownerId,
      resourceId: repo.id,
      projectId: repo.projectId,
      file: l.file,
      trigger: l.trigger,
      triggerId: l.triggerId ?? null,
      attempt: l.attempt ?? 1,
      maxAttempts: l.maxAttempts ?? 1,
      retryDelaySec: l.retryDelaySec ?? RETRY_LIMITS.defaultDelaySec,
      retryOf: l.retryOf ?? null,
      input: l.input ?? null,
      timeoutSec: l.timeoutSec,
    };
    // A paused project (TDR 0032) starts nothing: the owner's own run is refused; a trigger's or a
    // retry's is recorded as not started, without further retries, so the owner still sees it.
    if (repo.projectId && (await paused(repo.projectId))) {
      if (!system) throw projectPaused();
      const [row] = await db
        .insert(workflowRuns)
        .values({
          ...base,
          hash: l.hash ?? '',
          status: 'failed',
          error: 'Not started: the project is paused.',
          finishedAt: new Date(),
          nextRetryAt: null,
        })
        .returning();
      if (!row) throw new Error('insert returned nothing');
      return row;
    }
    let source: z.infer<typeof workflowReadResultSchema>;
    try {
      source = await ask(
        ownerId,
        repo,
        'workflow.read',
        { file: l.file },
        workflowReadResultSchema,
      );
    } catch (err) {
      if (!system) throw err;
      const [row] = await db
        .insert(workflowRuns)
        .values({
          ...base,
          hash: l.hash ?? '',
          status: 'failed',
          error: `Could not start: ${err instanceof Error ? err.message : 'the computer did not answer'}`,
          finishedAt: new Date(),
          nextRetryAt: retryAt(base),
        })
        .returning();
      if (!row) throw new Error('insert returned nothing', { cause: err });
      return row;
    }
    if (l.hash && source.hash !== l.hash) {
      throw new AppError(409, 'stale', 'The workflow changed since you looked at it; look again');
    }
    const trusted = (await approvedSet(ownerId, [repo.id])).has(
      `${repo.id}/${source.file}/${source.hash}`,
    );
    let approvalId: string | null = null;
    if (!trusted) {
      approvalId = await openApproval(ownerId, repo.id, source.file, source.hash);
      if (!approvalId) {
        const approval = await deps.git.requestWorkflowApproval(
          ownerId,
          repo.id,
          {
            file: source.file,
            hash: source.hash,
            language: source.language,
            content: source.content,
          },
          `Approve workflow “${source.file}” (version ${source.hash.slice(0, 8)}) to run on your computer`,
          assessWorkflowRisk(inspectWorkflow(source.content, source.language)),
        );
        approvalId = approval.id;
      }
    }
    const [row] = await db
      .insert(workflowRuns)
      .values({
        ...base,
        hash: source.hash,
        status: trusted ? 'running' : 'awaiting_approval',
        approvalId,
      })
      .returning();
    if (!row) throw new Error('insert returned nothing');
    await audit.record({
      actorType: system ? 'system' : 'user',
      actorId: system ? null : ownerId,
      ownerId,
      action: 'workflow.run_start',
      targetType: 'workflow_run',
      targetId: id,
      metadata: {
        file: source.file,
        hash: source.hash,
        repository: repo.label,
        approved: trusted,
        trigger: l.trigger,
        attempt: base.attempt,
      },
    });
    if (trusted) {
      void execute(row, repo).catch((err: unknown) =>
        deps.log.error({ err, runId: id }, 'workflow run bookkeeping failed'),
      );
    }
    return row;
  }

  function toTrigger(t: TriggerRow, label: string | null): WorkflowTrigger {
    return {
      id: t.id,
      repositoryId: t.resourceId,
      repositoryLabel: label,
      file: t.file,
      kind: t.kind,
      cron: t.cron,
      input: t.input ?? null,
      timeoutSec: t.timeoutSec,
      maxAttempts: t.maxAttempts,
      retryDelaySec: t.retryDelaySec,
      enabled: t.enabled,
      webhookPath: t.kind === 'webhook' ? `${WEBHOOK_PATH_PREFIX}${t.id}` : null,
      lastFiredAt: t.lastFiredAt?.toISOString() ?? null,
      nextRunAt: t.nextRunAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
    };
  }

  async function ownTrigger(ownerId: string, id: string) {
    const [row] = await db
      .select({ trigger: workflowTriggers, label: projectResources.label })
      .from(workflowTriggers)
      .leftJoin(projectResources, eq(projectResources.id, workflowTriggers.resourceId))
      .where(and(eq(workflowTriggers.id, id), eq(workflowTriggers.ownerId, ownerId)));
    if (!row) throw triggerNotFound();
    return row;
  }

  /** Starts a trigger's run, unless its previous run is still waiting or running. */
  async function fire(t: TriggerRow, input: unknown) {
    const [busy] = await db
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.triggerId, t.id),
          inArray(workflowRuns.status, ['running', 'awaiting_approval']),
        ),
      )
      .limit(1);
    if (busy) return { skipped: true as const, runId: busy.id };
    const repo = await repository(t.ownerId, t.resourceId);
    const row = await launch(t.ownerId, repo, {
      file: t.file,
      input,
      timeoutSec: t.timeoutSec,
      trigger: t.kind,
      triggerId: t.id,
      maxAttempts: t.maxAttempts,
      retryDelaySec: t.retryDelaySec,
    });
    return { skipped: false as const, runId: row.id };
  }

  /** Due schedules and due retries. Each is claimed with one conditional update, so once. */
  async function tick(now = new Date()) {
    const due = await db
      .select()
      .from(workflowTriggers)
      .where(
        and(
          eq(workflowTriggers.enabled, true),
          eq(workflowTriggers.kind, 'schedule'),
          lte(workflowTriggers.nextRunAt, now),
        ),
      );
    for (const t of due) {
      const [claimed] = await db
        .update(workflowTriggers)
        .set({ lastFiredAt: now, nextRunAt: t.cron ? nextCronTime(t.cron, now) : null })
        .where(and(eq(workflowTriggers.id, t.id), eq(workflowTriggers.nextRunAt, t.nextRunAt!)))
        .returning();
      if (!claimed) continue;
      await fire(claimed, claimed.input ?? null).catch((err: unknown) =>
        deps.log.error({ err, triggerId: t.id }, 'scheduled workflow did not start'),
      );
    }
    const retries = await db
      .select()
      .from(workflowRuns)
      .where(and(isNotNull(workflowRuns.nextRetryAt), lte(workflowRuns.nextRetryAt, now)));
    for (const r of retries) {
      const [claimed] = await db
        .update(workflowRuns)
        .set({ nextRetryAt: null })
        .where(and(eq(workflowRuns.id, r.id), isNotNull(workflowRuns.nextRetryAt)))
        .returning();
      if (!claimed?.resourceId) continue;
      try {
        const repo = await repository(r.ownerId, claimed.resourceId);
        await launch(r.ownerId, repo, {
          file: r.file,
          input: r.input ?? null,
          timeoutSec: r.timeoutSec,
          trigger: 'retry',
          triggerId: r.triggerId,
          attempt: r.attempt + 1,
          maxAttempts: r.maxAttempts,
          retryDelaySec: r.retryDelaySec,
          retryOf: r.id,
        });
      } catch (err) {
        deps.log.error({ err, runId: r.id }, 'workflow retry did not start');
      }
    }
  }

  let timer: NodeJS.Timeout | undefined;
  let ticking = false;

  /** Starts a run that waited for approval; one conditional update, so it starts only once. */
  async function begin(run: RunRow, repo: Repo) {
    const [row] = await db
      .update(workflowRuns)
      .set({ status: 'running' })
      .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'awaiting_approval')))
      .returning();
    if (!row) return;
    void execute(row, repo).catch((err: unknown) =>
      deps.log.error({ err, runId: run.id }, 'workflow run bookkeeping failed'),
    );
  }

  /** A version was approved (or not): trust it, and start or cancel the runs that waited. */
  async function approvalSettled(ownerId: string, id: string) {
    {
      const [approval] = await db
        .select()
        .from(approvals)
        .where(and(eq(approvals.id, id), eq(approvals.ownerId, ownerId)));
      if (!approval?.resourceId) return;
      const waiting = await db
        .select()
        .from(workflowRuns)
        .where(and(eq(workflowRuns.approvalId, id), eq(workflowRuns.status, 'awaiting_approval')));
      if (approval.status !== 'succeeded') {
        for (const run of waiting) {
          await settleWaiting(run, NOT_APPROVED);
        }
        return;
      }
      const params = approval.params as { file: string; hash: string; content?: string };
      await db
        .insert(workflowVersions)
        .values({
          ownerId,
          resourceId: approval.resourceId,
          file: params.file,
          hash: params.hash,
          approvalId: id,
          content: params.content ?? null,
        })
        .onConflictDoNothing();
      const repo = await repository(ownerId, approval.resourceId);
      for (const run of waiting) await begin(run, repo);
    }
  }

  deps.git.onApprovalSettled('workflow.approve', ({ id, ownerId }) => {
    void approvalSettled(ownerId, id).catch((err: unknown) =>
      deps.log.error({ err, approvalId: id }, 'could not act on a workflow approval'),
    );
  });

  return {
    /** Every workflow in the owner's repositories (or one repository), with its state. */
    async list(ownerId: string, repositoryId?: string) {
      const repos = await repositories(ownerId, repositoryId);
      if (repositoryId && repos.length === 0) throw repositoryNotFound();
      const result: z.infer<typeof listWorkflowsResponseSchema> = {
        workflows: [],
        repositories: [],
        unavailable: [],
      };
      for (const repo of repos) {
        if (!hub.status(repo.deviceId).online) {
          result.unavailable.push({
            repositoryId: repo.id,
            repositoryLabel: repo.label,
            reason: 'offline',
          });
          continue;
        }
        try {
          const listed = await ask(ownerId, repo, 'workflow.list', {}, workflowListResultSchema);
          if (!listed.enabled) {
            result.unavailable.push({
              repositoryId: repo.id,
              repositoryLabel: repo.label,
              reason: 'disabled',
            });
            continue;
          }
          result.repositories.push({ repositoryId: repo.id, repositoryLabel: repo.label });
          result.workflows.push(...(await toWorkflows(ownerId, repo, listed.workflows)));
        } catch (err) {
          deps.log.warn({ err, repositoryId: repo.id }, 'could not list workflows');
          result.unavailable.push({
            repositoryId: repo.id,
            repositoryLabel: repo.label,
            reason: 'error',
          });
        }
      }
      return result;
    },

    /** One workflow's code, exactly as it is on the computer now. */
    async source(ownerId: string, repositoryId: string, file: string) {
      const repo = await repository(ownerId, repositoryId);
      const source = await ask(ownerId, repo, 'workflow.read', { file }, workflowReadResultSchema);
      const { content, ...meta } = source;
      const [workflow] = await toWorkflows(ownerId, repo, [meta]);
      if (!workflow) throw new AppError(404, 'not_found', 'Workflow not found');
      const [approved] = await db
        .select({ content: workflowVersions.content })
        .from(workflowVersions)
        .where(
          and(
            eq(workflowVersions.ownerId, ownerId),
            eq(workflowVersions.resourceId, repo.id),
            eq(workflowVersions.file, file),
            isNotNull(workflowVersions.content),
          ),
        )
        .orderBy(desc(workflowVersions.approvedAt))
        .limit(1);
      return {
        workflow,
        content,
        approvedContent: approved?.content ?? null,
        devCostUsd: await devCost(ownerId, repo.id, file),
      };
    },

    /**
     * Exports a workflow to share: its code and trigger settings. Never trigger inputs, webhook
     * tokens or run history: sharing logic must not share credentials or private data.
     */
    async exportWorkflow(
      ownerId: string,
      repositoryId: string,
      file: string,
    ): Promise<WorkflowPackage> {
      const repo = await repository(ownerId, repositoryId);
      const source = await ask(ownerId, repo, 'workflow.read', { file }, workflowReadResultSchema);
      const triggers = await db
        .select()
        .from(workflowTriggers)
        .where(
          and(
            eq(workflowTriggers.ownerId, ownerId),
            eq(workflowTriggers.resourceId, repo.id),
            eq(workflowTriggers.file, file),
          ),
        );
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.export',
        targetType: 'workflow',
        targetId: repo.id,
        metadata: { file, hash: source.hash },
      });
      return {
        format: WORKFLOW_PACKAGE_FORMAT,
        file: source.file,
        language: source.language,
        description: source.description,
        content: source.content,
        hash: source.hash,
        exportedAt: new Date().toISOString(),
        triggers: triggers.slice(0, 20).map((t) => ({
          kind: t.kind,
          cron: t.cron,
          timeoutSec: t.timeoutSec,
          maxAttempts: t.maxAttempts,
          retryDelaySec: t.retryDelaySec,
        })),
      };
    },

    /**
     * Imports a shared workflow: inspected, saved as a new file (never over an existing one), not
     * approved. Its schedules arrive switched off; webhooks are left out, since their tokens are
     * never shared: the owner adds new ones.
     */
    async importWorkflow(ownerId: string, repositoryId: string, input: unknown) {
      const req = importWorkflowRequestSchema.parse(input);
      const pkg = req.package;
      const file = req.file ?? pkg.file;
      if (workflowLanguage(file) !== pkg.language) {
        throw new AppError(400, 'bad_request', 'The file name must keep the workflow’s language');
      }
      if (createHash('sha256').update(pkg.content).digest('hex') !== pkg.hash) {
        throw new AppError(400, 'corrupt', 'The workflow file is damaged: its code does not match');
      }
      const repo = await repository(ownerId, repositoryId);
      const inspection = inspectWorkflow(pkg.content, pkg.language);
      const raw = await hub.request(
        { id: repo.deviceId, ownerId },
        'workflow.write',
        { root: repo.root, path: repo.path, file, content: pkg.content, baseHash: null },
        READ_TIMEOUT_MS,
      );
      const saved = workflowFileSchema.safeParse(raw);
      if (!saved.success) {
        throw new AppError(502, 'device_bad_response', 'The device sent an invalid answer');
      }
      let triggers = 0;
      for (const t of pkg.triggers) {
        if (t.kind !== 'schedule' || !t.cron) continue;
        try {
          parseCron(t.cron);
        } catch {
          continue;
        }
        await db.insert(workflowTriggers).values({
          ownerId,
          resourceId: repo.id,
          file,
          kind: 'schedule',
          cron: t.cron,
          input: null,
          timeoutSec: t.timeoutSec,
          maxAttempts: t.maxAttempts,
          retryDelaySec: t.retryDelaySec,
          enabled: false,
          nextRunAt: null,
        });
        triggers++;
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.import',
        targetType: 'workflow',
        targetId: repo.id,
        metadata: {
          file,
          hash: saved.data.hash,
          repository: repo.label,
          triggers,
          inspection: inspection.map((f) => f.code),
        },
      });
      return { file, hash: saved.data.hash, triggers, inspection };
    },

    /** The versions of a workflow the owner approved, newest first, with their code. */
    async versions(
      ownerId: string,
      repositoryId: string,
      file: string,
    ): Promise<WorkflowVersion[]> {
      const repo = await repository(ownerId, repositoryId);
      const rows = await db
        .select()
        .from(workflowVersions)
        .where(
          and(
            eq(workflowVersions.ownerId, ownerId),
            eq(workflowVersions.resourceId, repo.id),
            eq(workflowVersions.file, file),
          ),
        )
        .orderBy(desc(workflowVersions.approvedAt))
        .limit(20);
      return rows.map((v) => ({
        hash: v.hash,
        approvedAt: v.approvedAt.toISOString(),
        content: v.content,
      }));
    },

    /**
     * Saves code from the Studio to the computer. Saving never approves: the next run of the new
     * version asks the owner first, showing the code and how it differs from the approved one.
     */
    async save(ownerId: string, repositoryId: string, file: string, input: unknown) {
      const req = saveWorkflowRequestSchema.parse(input);
      if (!WORKFLOW_FILE_PATTERN.test(file) || !workflowLanguage(file)) {
        throw new AppError(400, 'bad_request', 'Not a workflow file name');
      }
      const repo = await repository(ownerId, repositoryId);
      const raw = await hub.request(
        { id: repo.deviceId, ownerId },
        'workflow.write',
        { root: repo.root, path: repo.path, file, content: req.content, baseHash: req.baseHash },
        READ_TIMEOUT_MS,
      );
      const saved = workflowFileSchema.safeParse(raw);
      if (!saved.success) {
        throw new AppError(502, 'device_bad_response', 'The device sent an invalid answer');
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.save',
        targetType: 'workflow',
        targetId: repo.id,
        metadata: {
          file,
          hash: saved.data.hash,
          created: req.baseHash === null,
          repository: repo.label,
        },
      });
      return { workflow: saved.data };
    },

    /**
     * Drafts code with AI (development time). The model only writes text: nothing is saved or
     * run. Its cost is recorded as usage and kept per workflow, apart from running it.
     */
    async draft(ownerId: string, repositoryId: string, input: unknown): Promise<WorkflowDraft> {
      const req = draftWorkflowRequestSchema.parse(input);
      const language = workflowLanguage(req.file);
      if (!language) throw new AppError(400, 'bad_request', 'Not a workflow file name');
      const repo = await repository(ownerId, repositoryId);
      const content = [
        `File: workflows/${req.file}`,
        `Language: ${LANGUAGE_NOTES[language] ?? language}`,
        '',
        '# What the owner wants',
        req.instructions,
        ...(req.current?.trim()
          ? ['', '# The current code (change it; keep what still fits)', req.current]
          : []),
      ].join('\n');
      const route = await deps.ai.route(ownerId, {
        turns: [{ role: 'user', content: req.instructions }],
        minTier: 'balanced',
        minTierReason: 'writing code that will run on your computer',
      });
      const driver = route.adapter.agent;
      if (!driver)
        throw new AppError(400, 'agent_unsupported', 'This model cannot write workflows');
      await deps.usage.assertWithinBudget(ownerId, repo.projectId);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DRAFT_TIME_LIMIT_MS);
      const inputSchema = z.toJSONSchema(draftSchema) as Record<string, unknown>;
      delete inputSchema.$schema;
      let turn;
      try {
        turn = await driver.turn({
          apiKey: route.apiKey,
          model: route.model.id,
          system: DRAFT_SYSTEM,
          tools: [
            {
              name: 'submit_workflow',
              description: 'Hand in the complete workflow file and a short summary.',
              inputSchema,
            },
          ],
          transcript: driver.start(content),
          signal: controller.signal,
        });
      } catch (err) {
        if (err instanceof ProviderError) throw new AppError(502, 'provider_error', err.message);
        throw err;
      } finally {
        clearTimeout(timer);
      }
      const cost = costUsd(route.model, turn.usage);
      await deps.usage.record({
        ownerId,
        projectId: repo.projectId,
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
      await db.insert(workflowDrafts).values({
        ownerId,
        resourceId: repo.id,
        file: req.file,
        instructions: req.instructions,
        model: turn.model,
        costUsd: cost,
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.draft',
        targetType: 'workflow',
        targetId: repo.id,
        metadata: { file: req.file, model: turn.model, costUsd: cost },
      });
      const call =
        turn.stop === 'tool_use' ? turn.calls.find((c) => c.name === 'submit_workflow') : undefined;
      const parsed = draftSchema.safeParse(call?.input);
      if (!parsed.success) {
        throw new AppError(
          502,
          'draft_failed',
          'The model did not hand in a usable draft. Try again.',
        );
      }
      return { ...parsed.data, model: turn.model, costUsd: cost };
    },

    /**
     * Starts a run of the version the owner looked at. A version that was never approved first
     * becomes an approval (its code shown); the run starts when the owner approves it.
     */
    async start(ownerId: string, repositoryId: string, input: unknown): Promise<WorkflowRun> {
      const req = startWorkflowRunRequestSchema.parse(input);
      const repo = await repository(ownerId, repositoryId);
      const row = await launch(ownerId, repo, {
        file: req.file,
        hash: req.hash,
        input: req.input ?? null,
        timeoutSec: req.timeoutSec ?? WORKFLOW_TIMEOUT.defaultSec,
        trigger: 'manual',
      });
      return toRun(row, repo.label);
    },

    /** Runs a finished run's workflow again with the same input (the file as it is now). */
    async again(ownerId: string, id: string): Promise<WorkflowRun> {
      const [run] = await db
        .select()
        .from(workflowRuns)
        .where(and(eq(workflowRuns.id, id), eq(workflowRuns.ownerId, ownerId)));
      if (!run) throw runNotFound();
      if (run.status === 'running' || run.status === 'awaiting_approval') {
        throw new AppError(409, 'still_running', 'This run has not ended yet');
      }
      if (!run.resourceId) throw repositoryNotFound();
      const repo = await repository(ownerId, run.resourceId);
      await db.update(workflowRuns).set({ nextRetryAt: null }).where(eq(workflowRuns.id, id));
      const row = await launch(ownerId, repo, {
        file: run.file,
        input: run.input ?? null,
        timeoutSec: run.timeoutSec,
        trigger: 'retry',
        triggerId: run.triggerId,
        retryOf: run.id,
      });
      return toRun(row, repo.label);
    },

    async runs(
      ownerId: string,
      query: { repositoryId?: string | undefined; file?: string | undefined },
    ) {
      return runsView(
        ownerId,
        and(
          query.repositoryId ? eq(workflowRuns.resourceId, query.repositoryId) : undefined,
          query.file ? eq(workflowRuns.file, query.file) : undefined,
        ),
      );
    },

    async run(ownerId: string, id: string): Promise<WorkflowRun> {
      const [run] = await runsView(ownerId, eq(workflowRuns.id, id), 1);
      if (!run) throw runNotFound();
      return run;
    },

    /** Stops a running workflow on the computer. */
    async cancel(ownerId: string, id: string): Promise<WorkflowRun> {
      const [row] = await db
        .select()
        .from(workflowRuns)
        .where(and(eq(workflowRuns.id, id), eq(workflowRuns.ownerId, ownerId)));
      if (!row) throw runNotFound();
      if (row.status === 'awaiting_approval') {
        await settleWaiting(row, 'Canceled before it started.');
      } else if (row.nextRetryAt) {
        await db.update(workflowRuns).set({ nextRetryAt: null }).where(eq(workflowRuns.id, id));
      } else if (row.status === 'running' && row.resourceId) {
        const repo = await repository(ownerId, row.resourceId);
        await hub
          .request({ id: repo.deviceId, ownerId }, 'task.cancel', { runId: id }, READ_TIMEOUT_MS)
          .catch(() => undefined);
      } else {
        throw new AppError(409, 'not_running', 'This run has already ended');
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.run_cancel',
        targetType: 'workflow_run',
        targetId: id,
      });
      return this.run(ownerId, id);
    },

    // ── Triggers ───────────────────────────────────────────────────────────────────────────
    async triggers(
      ownerId: string,
      query: { repositoryId?: string | undefined; file?: string | undefined },
    ) {
      const rows = await db
        .select({ trigger: workflowTriggers, label: projectResources.label })
        .from(workflowTriggers)
        .leftJoin(projectResources, eq(projectResources.id, workflowTriggers.resourceId))
        .where(
          and(
            eq(workflowTriggers.ownerId, ownerId),
            query.repositoryId ? eq(workflowTriggers.resourceId, query.repositoryId) : undefined,
            query.file ? eq(workflowTriggers.file, query.file) : undefined,
          ),
        )
        .orderBy(desc(workflowTriggers.createdAt));
      return rows.map((r) => toTrigger(r.trigger, r.label));
    },

    async createTrigger(ownerId: string, repositoryId: string, input: unknown) {
      const req = createWorkflowTriggerRequestSchema.parse(input);
      const repo = await repository(ownerId, repositoryId);
      const token = req.kind === 'webhook' ? randomBytes(32).toString('base64url') : undefined;
      const [row] = await db
        .insert(workflowTriggers)
        .values({
          ownerId,
          resourceId: repo.id,
          file: req.file,
          kind: req.kind,
          cron: req.kind === 'schedule' ? req.cron : null,
          input: req.kind === 'schedule' ? (req.input ?? null) : null,
          timeoutSec: req.timeoutSec ?? WORKFLOW_TIMEOUT.defaultSec,
          maxAttempts: req.maxAttempts ?? 1,
          retryDelaySec: req.retryDelaySec ?? RETRY_LIMITS.defaultDelaySec,
          tokenHash: token ? tokenHash(token) : null,
          nextRunAt: req.kind === 'schedule' ? nextCronTime(req.cron, new Date()) : null,
        })
        .returning();
      if (!row) throw new Error('insert returned nothing');
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.trigger_create',
        targetType: 'workflow_trigger',
        targetId: row.id,
        metadata: { file: row.file, kind: row.kind, cron: row.cron, repository: repo.label },
      });
      return { trigger: toTrigger(row, repo.label), ...(token && { token }) };
    },

    async updateTrigger(ownerId: string, id: string, input: unknown) {
      const req = updateWorkflowTriggerRequestSchema.parse(input);
      const { trigger: t, label } = await ownTrigger(ownerId, id);
      const cron = t.kind === 'schedule' ? (req.cron ?? t.cron) : null;
      const enabled = req.enabled ?? t.enabled;
      const [row] = await db
        .update(workflowTriggers)
        .set({
          enabled,
          cron,
          ...(t.kind === 'schedule' && req.input !== undefined && { input: req.input }),
          ...(req.timeoutSec !== undefined && { timeoutSec: req.timeoutSec }),
          ...(req.maxAttempts !== undefined && { maxAttempts: req.maxAttempts }),
          ...(req.retryDelaySec !== undefined && { retryDelaySec: req.retryDelaySec }),
          nextRunAt: enabled && cron ? nextCronTime(cron, new Date()) : null,
        })
        .where(eq(workflowTriggers.id, id))
        .returning();
      if (!row) throw triggerNotFound();
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.trigger_update',
        targetType: 'workflow_trigger',
        targetId: id,
        metadata: { file: row.file, enabled: row.enabled, cron: row.cron },
      });
      return { trigger: toTrigger(row, label) };
    },

    async deleteTrigger(ownerId: string, id: string) {
      const { trigger: t } = await ownTrigger(ownerId, id);
      await db.delete(workflowTriggers).where(eq(workflowTriggers.id, id));
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'workflow.trigger_delete',
        targetType: 'workflow_trigger',
        targetId: id,
        metadata: { file: t.file, kind: t.kind },
      });
    },

    /**
     * A webhook call: the token must match the trigger's. Every failure looks the same (404), so
     * a caller learns nothing about which triggers exist.
     */
    async webhook(id: string, authorization: string | undefined, body: unknown) {
      const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1];
      const [t] = token
        ? await db
            .select()
            .from(workflowTriggers)
            .where(and(eq(workflowTriggers.id, id), eq(workflowTriggers.kind, 'webhook')))
        : [];
      const given = Buffer.from(token ? tokenHash(token) : '', 'hex');
      const stored = Buffer.from(t?.tokenHash ?? '', 'hex');
      if (!t?.enabled || given.length !== stored.length || !timingSafeEqual(given, stored)) {
        throw triggerNotFound();
      }
      const input = body ?? null;
      if (Buffer.byteLength(JSON.stringify(input)) > MAX_WORKFLOW_INPUT_BYTES) {
        throw new AppError(413, 'too_large', 'The input is too large');
      }
      await db
        .update(workflowTriggers)
        .set({ lastFiredAt: new Date() })
        .where(eq(workflowTriggers.id, id));
      const fired = await fire(t, input);
      await audit.record({
        actorType: 'system',
        actorId: null,
        ownerId: t.ownerId,
        action: 'workflow.webhook',
        targetType: 'workflow_trigger',
        targetId: id,
        metadata: { file: t.file, runId: fired.runId, skipped: fired.skipped },
      });
      return fired;
    },

    /** Checks for due schedules and retries; the server calls it every few seconds. */
    tick,

    startScheduler(intervalMs = 15_000) {
      if (timer) return;
      timer = setInterval(() => {
        if (ticking) return;
        ticking = true;
        tick()
          .catch((err: unknown) => deps.log.error({ err }, 'workflow scheduler failed'))
          .finally(() => {
            ticking = false;
          });
      }, intervalMs);
      timer.unref();
    },

    stopScheduler() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}

/** After a restart, runs that were running cannot report back: mark them. */
export async function recoverInterruptedWorkflowRuns(db: Database): Promise<number> {
  const rows = await db
    .update(workflowRuns)
    .set({
      status: 'interrupted',
      error: 'Interrupted because the server restarted. It may have finished on the computer.',
      finishedAt: new Date(),
    })
    .where(eq(workflowRuns.status, 'running'))
    .returning();
  // Runs with attempts left resume: they are tried again after their retry delay.
  for (const r of rows) {
    if (r.attempt >= r.maxAttempts) continue;
    await db
      .update(workflowRuns)
      .set({ nextRetryAt: new Date(Date.now() + retryDelayMs(r.retryDelaySec, r.attempt + 1)) })
      .where(eq(workflowRuns.id, r.id));
  }
  return rows.length;
}
