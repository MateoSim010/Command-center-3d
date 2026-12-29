import type { Project, ProjectDetail, Workstream } from '@acc/contracts';
import {
  createProjectRequestSchema,
  createWorkstreamRequestSchema,
  updateProjectRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';

const { projects, workstreams, conversations } = schema;

export const projectNotFound = () => new AppError(404, 'not_found', 'Project not found');
/** A paused project starts no agent or workflow runs (TDR 0032). */
export const projectPaused = () =>
  new AppError(409, 'project_paused', 'This project is paused. Resume it to start runs again.');

export type ProjectsService = ReturnType<typeof createProjectsService>;

/**
 * Projects and workstreams. Every query is scoped to the owner; another user's project is
 * reported as "not found" so its existence is not revealed.
 */
export function createProjectsService(deps: {
  db: Database;
  audit: AuditService;
  /** Whether a model id may be used as a project default. */
  isKnownModel?: (id: string) => boolean;
}) {
  const { db, audit } = deps;

  // Columns are written fully qualified: Drizzle renders `${column}` unqualified inside raw
  // SQL, and an unqualified "id" in this subquery would resolve to conversations.id.
  const conversationCount = sql<number>`(
    select count(*)::int from ${conversations} c
    where c.project_id = "projects"."id" and c.archived_at is null
  )`.mapWith(Number);

  async function getOwnedRow(ownerId: string, projectId: string) {
    const [row] = await db
      .select({ project: projects, conversationCount })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!row) throw projectNotFound();
    return row;
  }

  async function detail(ownerId: string, projectId: string): Promise<ProjectDetail> {
    const row = await getOwnedRow(ownerId, projectId);
    const ws = await db
      .select()
      .from(workstreams)
      .where(eq(workstreams.projectId, projectId))
      .orderBy(asc(workstreams.createdAt));
    return { ...toProject(row.project, row.conversationCount), workstreams: ws.map(toWorkstream) };
  }

  return {
    async list(ownerId: string, archived: boolean): Promise<Project[]> {
      const rows = await db
        .select({ project: projects, conversationCount })
        .from(projects)
        .where(
          and(
            eq(projects.ownerId, ownerId),
            archived ? isNotNull(projects.archivedAt) : isNull(projects.archivedAt),
          ),
        )
        .orderBy(desc(projects.updatedAt));
      return rows.map((r) => toProject(r.project, r.conversationCount));
    },

    get: detail,

    async create(ownerId: string, input: unknown): Promise<ProjectDetail> {
      const data = createProjectRequestSchema.parse(input);
      const [row] = await db
        .insert(projects)
        .values({ ownerId, name: data.name, description: data.description })
        .returning();
      if (!row) throw new Error('insert returned no row');
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'project.create',
        targetType: 'project',
        targetId: row.id,
        metadata: { name: row.name },
      });
      return { ...toProject(row, 0), workstreams: [] };
    },

    async update(ownerId: string, projectId: string, input: unknown): Promise<ProjectDetail> {
      const data = updateProjectRequestSchema.parse(input);
      const { project: current } = await getOwnedRow(ownerId, projectId);
      if (data.defaultModel && deps.isKnownModel && !deps.isKnownModel(data.defaultModel)) {
        throw new AppError(400, 'unknown_model', 'Unknown model');
      }
      await db
        .update(projects)
        .set({
          ...(data.defaultModel !== undefined && { defaultModel: data.defaultModel }),
          ...(data.name !== undefined && { name: data.name }),
          ...(data.description !== undefined && { description: data.description }),
          ...(data.archived !== undefined && { archivedAt: data.archived ? new Date() : null }),
          ...(data.paused !== undefined &&
            data.paused !== (current.pausedAt !== null) && {
              pausedAt: data.paused ? new Date() : null,
            }),
          updatedAt: new Date(),
        })
        .where(eq(projects.id, projectId));

      const wasArchived = current.archivedAt !== null;
      if (data.archived !== undefined && data.archived !== wasArchived) {
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: data.archived ? 'project.archive' : 'project.unarchive',
          targetType: 'project',
          targetId: projectId,
        });
      }
      if (data.paused !== undefined && data.paused !== (current.pausedAt !== null)) {
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: data.paused ? 'project.pause' : 'project.resume',
          targetType: 'project',
          targetId: projectId,
        });
      }
      return detail(ownerId, projectId);
    },

    async createWorkstream(
      ownerId: string,
      projectId: string,
      input: unknown,
    ): Promise<Workstream> {
      const data = createWorkstreamRequestSchema.parse(input);
      await getOwnedRow(ownerId, projectId);
      const [row] = await db
        .insert(workstreams)
        .values({ projectId, name: data.name })
        .onConflictDoNothing()
        .returning();
      if (!row) {
        throw new AppError(409, 'conflict', `A workstream named "${data.name}" already exists`);
      }
      return toWorkstream(row);
    },

    /**
     * Checks that a project (and optionally a workstream in it) belongs to the owner and can
     * receive new conversations. Used by the conversations module.
     */
    async assertAssignable(
      ownerId: string,
      projectId: string,
      workstreamId: string | null,
    ): Promise<void> {
      const { project } = await getOwnedRow(ownerId, projectId);
      if (project.archivedAt) {
        throw new AppError(409, 'project_archived', 'This project is archived');
      }
      if (workstreamId) {
        const [ws] = await db
          .select({ id: workstreams.id })
          .from(workstreams)
          .where(and(eq(workstreams.id, workstreamId), eq(workstreams.projectId, projectId)))
          .limit(1);
        if (!ws) throw new AppError(400, 'bad_request', 'Workstream does not belong to project');
      }
    },
  };
}

function toProject(row: typeof projects.$inferSelect, conversationCount: number): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    defaultModel: row.defaultModel,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    pausedAt: row.pausedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    conversationCount,
  };
}

function toWorkstream(row: typeof workstreams.$inferSelect): Workstream {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
  };
}
