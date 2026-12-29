import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { IntegrationService } from './service.js';

const idParams = z.object({ id: z.uuid() });
const callParams = z.object({ id: z.uuid(), callId: z.uuid() });

/** Integrations (Phase 5 · M35, TDR 0041). */
export const integrationRoutes: FastifyPluginCallback<{ integrations: IntegrationService }> = (
  app,
  opts,
  done,
) => {
  const { integrations } = opts;

  app.get('/api/v1/integrations', async (request) => {
    const user = requireUser(request);
    return { integrations: await integrations.list(user.id) };
  });

  app.post('/api/v1/integrations', async (request, reply) => {
    const user = requireUser(request);
    return reply
      .status(201)
      .send({ integration: await integrations.create(user.id, request.body) });
  });

  app.get('/api/v1/integrations/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { integration: await integrations.get(user.id, id) };
  });

  app.patch('/api/v1/integrations/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { integration: await integrations.update(user.id, id, request.body) };
  });

  app.post('/api/v1/integrations/:id/refresh', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { integration: await integrations.refresh(user.id, id) };
  });

  app.delete('/api/v1/integrations/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await integrations.remove(user.id, id);
    return reply.status(204).send();
  });

  /** Calls of a run waiting for the owner's yes. */
  app.get('/api/v1/runs/:id/integration-calls', (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return Promise.resolve({ calls: integrations.calls(user.id, id) });
  });

  app.post('/api/v1/runs/:id/integration-calls/:callId', async (request, reply) => {
    const user = requireUser(request);
    const { id, callId } = callParams.parse(request.params);
    integrations.decide(user.id, id, callId, request.body);
    return reply.status(204).send();
  });

  done();
};
