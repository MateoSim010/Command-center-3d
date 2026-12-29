import type { AttentionItem, ProjectOverview } from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import { periodStart } from '../usage/service.js';

const {
  agentRuns,
  approvals,
  knowledgeDocuments,
  plans,
  projectResources,
  projects,
  usageRecords,
  workflowRuns,
  decisions,
} = schema;

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_DAYS = 7;
const MAX_ATTENTION = 12;

/**
 * Project intelligence (Phase 5 · M22): what needs the owner, what is in progress, what the
 * project knows and what AI cost this month, all counted from existing records.
 */
export async function projectOverview(
  db: Database,
  ownerId: string,
  projectId: string,
  now = new Date(),
): Promise<ProjectOverview> {
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  if (!project) throw new AppError(404, 'not_found', 'Project not found');
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const attention: AttentionItem[] = [];

  // Waiting for the owner.
  const pending = await db
    .select({ id: approvals.id, summary: approvals.summary, createdAt: approvals.createdAt })
    .from(approvals)
    .where(
      and(
        eq(approvals.ownerId, ownerId),
        eq(approvals.projectId, projectId),
        eq(approvals.status, 'pending'),
        gt(approvals.expiresAt, now),
      ),
    )
    .orderBy(desc(approvals.createdAt))
    .limit(MAX_ATTENTION);
  for (const a of pending) {
    attention.push({ kind: 'approval', id: a.id, title: a.summary, at: a.createdAt.toISOString() });
  }

  // Decisions waiting to be decided (M32).
  const proposed = await db
    .select({ id: decisions.id, title: decisions.title, createdAt: decisions.createdAt })
    .from(decisions)
    .where(
      and(
        eq(decisions.ownerId, ownerId),
        eq(decisions.projectId, projectId),
        inArray(decisions.status, ['proposed', 'under_review']),
      ),
    )
    .orderBy(desc(decisions.createdAt))
    .limit(MAX_ATTENTION);
  for (const d of proposed) {
    attention.push({
      kind: 'proposed_decision',
      id: d.id,
      title: d.title,
      at: d.createdAt.toISOString(),
    });
  }

  // Agent runs.
  const runs = await db
    .select({ status: agentRuns.status, n: count() })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.ownerId, ownerId),
        eq(agentRuns.projectId, projectId),
        or(eq(agentRuns.status, 'running'), gte(agentRuns.createdAt, weekAgo)),
      ),
    )
    .groupBy(agentRuns.status);
  const runCount = (s: string) => runs.find((r) => r.status === s)?.n ?? 0;
  const failedRuns = await db
    .select({ id: agentRuns.id, task: agentRuns.task, at: agentRuns.finishedAt })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.ownerId, ownerId),
        eq(agentRuns.projectId, projectId),
        eq(agentRuns.status, 'failed'),
        gte(agentRuns.createdAt, weekAgo),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(5);
  for (const r of failedRuns) {
    attention.push({
      kind: 'failed_run',
      id: r.id,
      title: r.task,
      at: r.at?.toISOString() ?? null,
    });
  }

  const [activePlans] = await db
    .select({ n: count() })
    .from(plans)
    .where(
      and(
        eq(plans.ownerId, ownerId),
        eq(plans.projectId, projectId),
        inArray(plans.status, ['planning', 'draft', 'running']),
      ),
    );

  // Workflows: runs this week, and workflows whose latest run failed.
  const recent = await db
    .select({
      id: workflowRuns.id,
      resourceId: workflowRuns.resourceId,
      file: workflowRuns.file,
      status: workflowRuns.status,
      createdAt: workflowRuns.createdAt,
      finishedAt: workflowRuns.finishedAt,
    })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.ownerId, ownerId),
        eq(workflowRuns.projectId, projectId),
        gte(workflowRuns.createdAt, weekAgo),
      ),
    )
    .orderBy(desc(workflowRuns.createdAt))
    .limit(500);
  const latest = new Map<string, (typeof recent)[number]>();
  for (const r of recent) {
    const key = `${r.resourceId}/${r.file}`;
    if (!latest.has(key)) latest.set(key, r);
  }
  for (const r of latest.values()) {
    if (r.status === 'failed' || r.status === 'interrupted') {
      attention.push({
        kind: 'failed_workflow',
        id: r.id,
        title: r.file,
        at: (r.finishedAt ?? r.createdAt).toISOString(),
      });
    }
  }

  // Knowledge: linked folders and repositories, notes, and folders that need a sync.
  const resources = await db
    .select({
      id: projectResources.id,
      kind: projectResources.kind,
      label: projectResources.label,
      lastSyncedAt: projectResources.lastSyncedAt,
      syncStatus: projectResources.syncStatus,
    })
    .from(projectResources)
    .where(and(eq(projectResources.ownerId, ownerId), eq(projectResources.projectId, projectId)));
  const staleBefore = new Date(now.getTime() - STALE_DAYS * DAY_MS);
  for (const r of resources) {
    if (r.kind === 'repository') continue;
    if (r.syncStatus === 'error' || r.syncStatus === 'partial') {
      attention.push({
        kind: 'sync_error',
        id: r.id,
        title: r.label,
        at: r.lastSyncedAt?.toISOString() ?? null,
      });
    } else if (r.lastSyncedAt && r.lastSyncedAt < staleBefore) {
      attention.push({
        kind: 'stale_knowledge',
        id: r.id,
        title: r.label,
        at: r.lastSyncedAt.toISOString(),
      });
    }
  }
  const folderIds = resources.filter((r) => r.kind !== 'repository').map((r) => r.id);
  const [notes] = folderIds.length
    ? await db
        .select({ n: count() })
        .from(knowledgeDocuments)
        .where(inArray(knowledgeDocuments.resourceId, folderIds))
    : [{ n: 0 }];
  const lastSynced = resources
    .map((r) => r.lastSyncedAt)
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0];

  // AI costs this month, by what they were for.
  const since = periodStart(now);
  const sum = (filter: ReturnType<typeof and>) =>
    sql<number>`coalesce(sum(${usageRecords.costUsd}) filter (where ${filter}), 0)`.mapWith(Number);
  const [costs] = await db
    .select({
      chats: sum(and(isNotNull(usageRecords.conversationId))),
      agents: sum(and(isNotNull(usageRecords.agentRunId))),
      other: sum(and(isNull(usageRecords.conversationId), isNull(usageRecords.agentRunId))),
    })
    .from(usageRecords)
    .where(
      and(
        eq(usageRecords.ownerId, ownerId),
        eq(usageRecords.projectId, projectId),
        gte(usageRecords.createdAt, since),
      ),
    );
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  const chatsUsd = round(costs?.chats ?? 0);
  const agentsUsd = round(costs?.agents ?? 0);
  const otherUsd = round(costs?.other ?? 0);

  const order = {
    approval: 0,
    proposed_decision: 1,
    failed_run: 2,
    failed_workflow: 3,
    sync_error: 4,
    stale_knowledge: 5,
  };
  attention.sort((a, b) => order[a.kind] - order[b.kind]);
  return {
    attention: attention.slice(0, MAX_ATTENTION),
    work: {
      runsRunning: runCount('running'),
      runsSucceeded7d: runCount('succeeded'),
      runsFailed7d: runCount('failed'),
      plansActive: activePlans?.n ?? 0,
      workflowRuns7d: recent.length,
      workflowFailures7d: recent.filter((r) => r.status === 'failed').length,
    },
    knowledge: {
      folders: folderIds.length,
      repositories: resources.length - folderIds.length,
      notes: notes?.n ?? 0,
      lastSyncedAt: lastSynced?.toISOString() ?? null,
    },
    costs: {
      since: since.toISOString(),
      chatsUsd,
      agentsUsd,
      otherUsd,
      totalUsd: round(chatsUsd + agentsUsd + otherUsd),
    },
  };
}
