import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { UsageService } from './service.js';

const projectParams = z.object({ projectId: z.uuid() });

export const usageRoutes: FastifyPluginCallback<{ usage: UsageService }> = (app, opts, done) => {
  const { usage } = opts;

  /** Month-to-date spend, breakdowns and budgets. */
  app.get('/api/v1/usage', async (request) => {
    const user = requireUser(request);
    return { usage: await usage.summary(user.id) };
  });

  app.put('/api/v1/budgets/global', async (request) => {
    const user = requireUser(request);
    return { budget: await usage.setBudget(user.id, null, request.body) };
  });

  app.delete('/api/v1/budgets/global', async (request, reply) => {
    const user = requireUser(request);
    await usage.removeBudget(user.id, null);
    return reply.status(204).send();
  });

  app.put('/api/v1/budgets/projects/:projectId', async (request) => {
    const user = requireUser(request);
    const { projectId } = projectParams.parse(request.params);
    return { budget: await usage.setBudget(user.id, projectId, request.body) };
  });

  app.delete('/api/v1/budgets/projects/:projectId', async (request, reply) => {
    const user = requireUser(request);
    const { projectId } = projectParams.parse(request.params);
    await usage.removeBudget(user.id, projectId);
    return reply.status(204).send();
  });

  done();
};
