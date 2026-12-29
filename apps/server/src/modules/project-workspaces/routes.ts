import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { WorkspaceService } from './service.js';

const projectParams = z.object({ projectId: z.uuid() });
const idParams = z.object({ id: z.uuid() });

/** Adaptive project workspace (Phase 5 · M33, TDR 0039). */
export const workspaceRoutes: FastifyPluginCallback<{ workspaces: WorkspaceService }> = (
  app,
  opts,
  done,
) => {
  const { workspaces } = opts;

  app.get('/api/v1/projects/:projectId/workspace', async (request) => {
    const user = requireUser(request);
    const { projectId } = projectParams.parse(request.params);
    return workspaces.get(user.id, projectId);
  });

  app.put('/api/v1/projects/:projectId/workspace', async (request) => {
    const user = requireUser(request);
    const { projectId } = projectParams.parse(request.params);
    return workspaces.set(user.id, projectId, request.body);
  });

  app.get('/api/v1/workspace-layouts', async (request) => {
    const user = requireUser(request);
    return { layouts: await workspaces.layouts(user.id) };
  });

  app.post('/api/v1/workspace-layouts', async (request) => {
    const user = requireUser(request);
    return { layout: await workspaces.saveLayout(user.id, request.body) };
  });

  app.delete('/api/v1/workspace-layouts/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await workspaces.deleteLayout(user.id, id);
    return reply.status(204).send();
  });

  done();
};
