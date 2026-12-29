import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { TokenService } from './service.js';

const idParams = z.object({ id: z.uuid() });

/** Personal access tokens (Phase 6 · M40, TDR 0046). Never reachable with a token. */
export const tokenRoutes: FastifyPluginCallback<{ tokens: TokenService }> = (app, opts, done) => {
  const { tokens } = opts;

  app.get('/api/v1/tokens', async (request) => {
    const user = requireUser(request);
    return { tokens: await tokens.list(user.id) };
  });

  app.post('/api/v1/tokens', async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send(await tokens.create(user.id, request.body));
  });

  app.delete('/api/v1/tokens/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await tokens.remove(user.id, id);
    return reply.status(204).send();
  });

  done();
};
