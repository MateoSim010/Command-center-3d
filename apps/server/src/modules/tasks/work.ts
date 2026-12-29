import { type ProjectOverview, type Task } from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { projectOverview } from '../projects/overview.js';
import type { TaskService } from './service.js';

const { projects } = schema;
/** Projects in one overview at most; the busiest come first anyway. */
const MAX_PROJECTS = 20;

const ATTENTION: Record<ProjectOverview['attention'][number]['kind'], string> = {
  approval: 'approval waiting',
  proposed_decision: 'decision to take',
  failed_run: 'failed run',
  failed_workflow: 'failed workflow',
  sync_error: 'folder that does not sync',
  stale_knowledge: 'notes not synced for a week',
};

export function describeTasks(tasks: Task[], now = new Date()): string {
  if (!tasks.length) return 'No tasks.';
  return tasks
    .map((t) => {
      const days = Math.floor((now.getTime() - new Date(t.createdAt).getTime()) / 86_400_000);
      const age = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
      return `- ${t.title} · ${t.status.replaceAll('_', ' ')} · priority ${t.priority} · ${t.projectName ?? 'no project'} · ${age}${t.error ? ` · error: ${t.error.slice(0, 200)}` : ''}`;
    })
    .join('\n');
}

export function describeOverview(name: string, o: ProjectOverview): string {
  const lines = [`## ${name}`];
  lines.push(
    o.attention.length
      ? `Needs the owner: ${o.attention.map((a) => `${ATTENTION[a.kind]} "${a.title}"`).join('; ')}`
      : 'Needs the owner: nothing.',
  );
  const w = o.work;
  lines.push(
    `Work, last 7 days: ${w.runsRunning} runs running, ${w.runsSucceeded7d} succeeded, ${w.runsFailed7d} failed; ${w.plansActive} plans active; ${w.workflowRuns7d} workflow runs, ${w.workflowFailures7d} failed.`,
  );
  lines.push(
    `Knowledge: ${o.knowledge.folders} folders, ${o.knowledge.repositories} repositories, ${o.knowledge.notes} notes${o.knowledge.lastSyncedAt ? `, last synced ${o.knowledge.lastSyncedAt.slice(0, 10)}` : ''}.`,
  );
  lines.push(`AI costs this month: $${o.costs.totalUsd.toFixed(2)}.`);
  return lines.join('\n');
}

/**
 * The owner's work across projects (M55), for the Personal assistant's tools. All of it is
 * counted from records (tasks, runs, approvals), as in the project overview (M22).
 */
export function createWorkTools(db: Database, tasks: () => TaskService | undefined) {
  return {
    async tasks(ownerId: string, open: boolean): Promise<string> {
      const service = tasks();
      if (!service) return 'Tasks are not available yet.';
      return describeTasks(
        await service.list(ownerId, { ...(open && { active: 'true' }), limit: 50 }),
      );
    },

    async overview(ownerId: string, projectId: string | null): Promise<string> {
      const rows = await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(
          and(
            eq(projects.ownerId, ownerId),
            isNull(projects.archivedAt),
            ...(projectId ? [eq(projects.id, projectId)] : []),
          ),
        )
        .orderBy(asc(projects.name))
        .limit(MAX_PROJECTS);
      if (!rows.length) return 'No projects.';
      const parts = [];
      for (const p of rows) {
        parts.push(describeOverview(p.name, await projectOverview(db, ownerId, p.id)));
      }
      return parts.join('\n\n');
    },
  };
}
