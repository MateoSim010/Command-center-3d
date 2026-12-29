import type { FastifyPluginCallback } from 'fastify';
import { requireUser } from '../auth/guard.js';
import type { SelfService } from './service.js';

/** Changing the Command Center itself (M53): setup, and asking for a change. */
export const selfRoutes: FastifyPluginCallback<{ self: SelfService }> = (app, opts, done) => {
  app.get('/api/v1/self', async (request) => opts.self.status(requireUser(request).id));
  app.put('/api/v1/self', async (request) =>
    opts.self.update(requireUser(request).id, request.body),
  );
  app.post('/api/v1/self/changes', async (request, reply) => {
    const run = await opts.self.change(requireUser(request).id, request.body);
    return reply.code(201).send({ run });
  });
  done();
};
