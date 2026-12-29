import {
  type ProjectWorkspace,
  saveWorkspaceLayoutRequestSchema,
  setProjectWorkspaceRequestSchema,
  type Workspace,
  type WorkspaceLayout,
  workspaceSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import { projectNotFound } from '../projects/service.js';

const { projects, projectWorkspaces, workspaceLayouts } = schema;

const layoutNotFound = () => new AppError(404, 'not_found', 'Layout not found');

/** Stored arrangements are checked on the way out too, so an old or broken row never breaks the page. */
function readWorkspace(value: unknown): Workspace | null {
  const parsed = workspaceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>;

/**
 * Adaptive project workspace (Phase 5 · M33, TDR 0039): each project's arrangement of panels,
 * and layouts saved by the owner to apply to any project. Layout only: no content, no audit.
 */
export function createWorkspaceService(deps: { db: Database }) {
  const { db } = deps;

  async function ownedProject(ownerId: string, projectId: string) {
    const [p] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!p) throw projectNotFound();
  }

  function layoutView(r: typeof workspaceLayouts.$inferSelect): WorkspaceLayout | null {
    const workspace = readWorkspace(r.workspace);
    if (!workspace) return null;
    return {
      id: r.id,
      name: r.name,
      workspace,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async function get(ownerId: string, projectId: string): Promise<ProjectWorkspace> {
    await ownedProject(ownerId, projectId);
    const [row] = await db
      .select()
      .from(projectWorkspaces)
      .where(eq(projectWorkspaces.projectId, projectId))
      .limit(1);
    const workspace = row ? readWorkspace(row.workspace) : null;
    return { workspace, layoutId: workspace ? (row?.layoutId ?? null) : null };
  }

  async function set(ownerId: string, projectId: string, input: unknown) {
    await ownedProject(ownerId, projectId);
    const body = setProjectWorkspaceRequestSchema.parse(input);
    let workspace: Workspace | null;
    let layoutId: string | null = null;
    if ('layoutId' in body) {
      const [layout] = await db
        .select()
        .from(workspaceLayouts)
        .where(and(eq(workspaceLayouts.id, body.layoutId), eq(workspaceLayouts.ownerId, ownerId)))
        .limit(1);
      const view = layout && layoutView(layout);
      if (!view) throw layoutNotFound();
      workspace = view.workspace;
      layoutId = view.id;
    } else {
      workspace = body.workspace;
    }
    if (workspace === null) {
      await db.delete(projectWorkspaces).where(eq(projectWorkspaces.projectId, projectId));
    } else {
      await db
        .insert(projectWorkspaces)
        .values({ projectId, ownerId, workspace, layoutId })
        .onConflictDoUpdate({
          target: projectWorkspaces.projectId,
          set: { workspace, layoutId, updatedAt: new Date() },
        });
    }
    return { workspace, layoutId };
  }

  async function layouts(ownerId: string): Promise<WorkspaceLayout[]> {
    const rows = await db
      .select()
      .from(workspaceLayouts)
      .where(eq(workspaceLayouts.ownerId, ownerId))
      .orderBy(asc(workspaceLayouts.name));
    return rows.map(layoutView).filter((l): l is WorkspaceLayout => l !== null);
  }

  /** Saving under an existing name replaces that layout; projects that used it keep their copy. */
  async function saveLayout(ownerId: string, input: unknown): Promise<WorkspaceLayout> {
    const { name, workspace } = saveWorkspaceLayoutRequestSchema.parse(input);
    const [row] = await db
      .insert(workspaceLayouts)
      .values({ ownerId, name, workspace })
      .onConflictDoUpdate({
        target: [workspaceLayouts.ownerId, workspaceLayouts.name],
        set: { workspace, updatedAt: sql`now()` },
      })
      .returning();
    return layoutView(row!)!;
  }

  async function deleteLayout(ownerId: string, id: string) {
    const deleted = await db
      .delete(workspaceLayouts)
      .where(and(eq(workspaceLayouts.id, id), eq(workspaceLayouts.ownerId, ownerId)))
      .returning({ id: workspaceLayouts.id });
    if (deleted.length === 0) throw layoutNotFound();
  }

  return { get, set, layouts, saveLayout, deleteLayout };
}
