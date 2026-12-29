import { listProjectsQuerySchema } from '@acc/contracts';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { Database } from '@acc/db';
import { projectOverview } from './overview.js';
import type { ProjectsService } from './service.js';

const idParams = z.object({ id: z.uuid() });

export const projectRoutes: FastifyPluginCallback<{ projects: ProjectsService; db: Database }> = (
  app,
  opts,
  done,
) => {
  const { projects } = opts;

  app.get('/api/v1/projects', async (request) => {
    const user = requireUser(request);
    const { archived } = listProjectsQuerySchema.parse(request.query);
    return { projects: await projects.list(user.id, archived) };
  });

  app.post('/api/v1/projects', async (request, reply) => {
    const user = requireUser(request);
    const project = await projects.create(user.id, request.body);
    return reply.status(201).send({ project });
  });

  app.get('/api/v1/projects/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { project: await projects.get(user.id, id) };
  });

  app.patch('/api/v1/projects/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { project: await projects.update(user.id, id, request.body) };
  });

  app.get('/api/v1/projects/:id/overview', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { overview: await projectOverview(opts.db, user.id, id) };
  });

  app.post('/api/v1/projects/:id/workstreams', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    const workstream = await projects.createWorkstream(user.id, id, request.body);
    return reply.status(201).send({ workstream });
  });

  done();
};
