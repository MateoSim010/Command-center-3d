import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { AiService } from './service.js';

const providerParams = z.object({ provider: z.string().min(1).max(50) });
const nameBody = z.object({ name: z.string().min(1).max(200) });

export const aiRoutes: FastifyPluginCallback<{ ai: AiService }> = (app, opts, done) => {
  const { ai } = opts;

  app.get('/api/v1/providers', async (request) => {
    const user = requireUser(request);
    return { providers: await ai.listProviders(user.id) };
  });

  // PUT: connecting again replaces the stored key.
  app.put('/api/v1/providers/:provider/connection', async (request) => {
    const user = requireUser(request);
    const { provider } = providerParams.parse(request.params);
    return { provider: await ai.connect(user.id, provider, request.body) };
  });

  app.post('/api/v1/providers/:provider/connection/test', async (request) => {
    const user = requireUser(request);
    const { provider } = providerParams.parse(request.params);
    return { provider: await ai.test(user.id, provider) };
  });

  app.delete('/api/v1/providers/:provider/connection', async (request, reply) => {
    const user = requireUser(request);
    const { provider } = providerParams.parse(request.params);
    await ai.disconnect(user.id, provider);
    return reply.status(204).send();
  });

  // Local models: download (only with confirmed: true), follow progress, cancel, remove.
  app.post('/api/v1/providers/:provider/models/pull', async (request, reply) => {
    const user = requireUser(request);
    const { provider } = providerParams.parse(request.params);
    return reply.status(202).send({ pull: await ai.startPull(user.id, provider, request.body) });
  });

  app.get('/api/v1/providers/:provider/models/pulls', (request) => {
    const user = requireUser(request);
    providerParams.parse(request.params);
    return { pulls: ai.listPulls(user.id) };
  });

  app.post('/api/v1/providers/:provider/models/pull/cancel', (request, reply) => {
    const user = requireUser(request);
    providerParams.parse(request.params);
    ai.cancelPull(user.id, nameBody.parse(request.body).name);
    return reply.status(204).send();
  });

  app.delete('/api/v1/providers/:provider/models', async (request, reply) => {
    const user = requireUser(request);
    const { provider } = providerParams.parse(request.params);
    await ai.deleteModel(user.id, provider, nameBody.parse(request.query).name);
    return reply.status(204).send();
  });

  done();
};
