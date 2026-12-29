import type { ProjectWorkspace, Workspace, WorkspaceLayout } from '@acc/contracts';
import { schema } from '@acc/db';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 5 · M33: each project's arrangement of panels, and saved layouts. */

const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;

const coding: Workspace = {
  panels: [
    { id: 'runs', size: 'full', pinned: true, hidden: false },
    { id: 'chats', size: 'half', pinned: false, hidden: false },
    { id: 'settings', size: 'full', pinned: false, hidden: true },
  ],
  adaptive: false,
};

describe.skipIf(!TEST_DATABASE_URL)('project workspaces (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
    auth = await signedIn(app);
    projectId = (await call('POST', '/api/v1/projects', { name: 'Shop' })).json<{
      project: { id: string };
    }>().project.id;
  });
  afterEach(() => app.close());

  function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      headers: auth,
      ...(payload !== undefined && { payload: payload as Record<string, unknown> }),
    });
  }
  const workspace = async () =>
    (await call('GET', `/api/v1/projects/${projectId}/workspace`)).json<ProjectWorkspace>();

  it('keeps a project arrangement, and goes back to the default', async () => {
    expect(await workspace()).toEqual({ workspace: null, layoutId: null });

    const set = await call('PUT', `/api/v1/projects/${projectId}/workspace`, {
      workspace: coding,
    });
    expect(set.statusCode).toBe(200);
    expect(await workspace()).toEqual({ workspace: coding, layoutId: null });

    // A panel twice, an unknown panel or an unknown size is refused.
    for (const panels of [
      [coding.panels[0], coding.panels[0]],
      [{ ...coding.panels[0], id: 'games' }],
      [{ ...coding.panels[0], size: 'huge' }],
    ]) {
      const bad = await call('PUT', `/api/v1/projects/${projectId}/workspace`, {
        workspace: { panels, adaptive: true },
      });
      expect(bad.statusCode).toBe(400);
    }

    await call('PUT', `/api/v1/projects/${projectId}/workspace`, { workspace: null });
    expect(await workspace()).toEqual({ workspace: null, layoutId: null });

    const missing = await call(
      'GET',
      '/api/v1/projects/00000000-0000-4000-8000-000000000000/workspace',
    );
    expect(missing.statusCode).toBe(404);
  });

  it('saves layouts by name, applies a copy, and survives deleting the layout', async () => {
    const saved = (
      await call('POST', '/api/v1/workspace-layouts', { name: 'Coding', workspace: coding })
    ).json<{ layout: WorkspaceLayout }>().layout;
    expect(saved).toMatchObject({ name: 'Coding', workspace: coding });

    const applied = await call('PUT', `/api/v1/projects/${projectId}/workspace`, {
      layoutId: saved.id,
    });
    expect(applied.json()).toEqual({ workspace: coding, layoutId: saved.id });

    // Saving under the same name replaces the layout; the project keeps its own copy.
    const changed: Workspace = { ...coding, adaptive: true };
    const again = (
      await call('POST', '/api/v1/workspace-layouts', { name: 'Coding', workspace: changed })
    ).json<{ layout: WorkspaceLayout }>().layout;
    expect(again.id).toBe(saved.id);
    const list = (await call('GET', '/api/v1/workspace-layouts')).json<{
      layouts: WorkspaceLayout[];
    }>().layouts;
    expect(list).toHaveLength(1);
    expect(list[0]!.workspace.adaptive).toBe(true);
    expect((await workspace()).workspace).toEqual(coding);

    // Changing the project's arrangement forgets which layout it came from.
    await call('PUT', `/api/v1/projects/${projectId}/workspace`, { workspace: changed });
    expect((await workspace()).layoutId).toBeNull();

    await call('PUT', `/api/v1/projects/${projectId}/workspace`, { layoutId: saved.id });
    expect((await call('DELETE', `/api/v1/workspace-layouts/${saved.id}`)).statusCode).toBe(204);
    expect(await workspace()).toEqual({ workspace: changed, layoutId: null });
    expect((await call('DELETE', `/api/v1/workspace-layouts/${saved.id}`)).statusCode).toBe(404);

    const unknown = await call('PUT', `/api/v1/projects/${projectId}/workspace`, {
      layoutId: saved.id,
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('falls back to the default when a stored arrangement no longer fits', async () => {
    await call('PUT', `/api/v1/projects/${projectId}/workspace`, { workspace: coding });
    await database.db
      .update(schema.projectWorkspaces)
      .set({ workspace: { panels: [{ id: 'gone' }] } })
      .where(eq(schema.projectWorkspaces.projectId, projectId));
    expect(await workspace()).toEqual({ workspace: null, layoutId: null });
  });
});
