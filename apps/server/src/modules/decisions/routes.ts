import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { DecisionService } from './service.js';

const projectParams = z.object({ projectId: z.uuid() });
const idParams = z.object({ id: z.uuid() });

/** Decision Registry (Phase 5 · M32, TDR 0038). */
export const decisionRoutes: FastifyPluginCallback<{ decisions: DecisionService }> = (
  app,
  opts,
  done,
) => {
  const { decisions } = opts;

  app.get('/api/v1/projects/:projectId/decisions', async (request) => {
    const user = requireUser(request);
    const { projectId } = projectParams.parse(request.params);
    return { decisions: await decisions.list(user.id, projectId, request.query) };
  });

  app.post('/api/v1/projects/:projectId/decisions', async (request, reply) => {
    const user = requireUser(request);
    const { projectId } = projectParams.parse(request.params);
    return reply
      .status(201)
      .send({ decision: await decisions.create(user.id, projectId, request.body) });
  });

  app.get('/api/v1/decisions/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return decisions.detail(user.id, id);
  });

  app.patch('/api/v1/decisions/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { decision: await decisions.update(user.id, id, request.body) };
  });

  app.post('/api/v1/decisions/:id/status', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { decision: await decisions.setStatus(user.id, id, request.body) };
  });

  app.post('/api/v1/decisions/:id/supersede', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply
      .status(201)
      .send({ decision: await decisions.supersede(user.id, id, request.body) });
  });

  done();
};
