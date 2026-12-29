import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { PushService } from './service.js';

const idParams = z.object({ id: z.uuid() });

/** Web Push (M62): the key a browser subscribes with, the owner's devices, and a test. */
export const pushRoutes: FastifyPluginCallback<{ push: PushService }> = (app, opts, done) => {
  const { push } = opts;
  app.get('/api/v1/push/key', async (request) => ({
    publicKey: await push.publicKey(requireUser(request).id),
  }));
  app.get('/api/v1/push/subscriptions', async (request) => ({
    subscriptions: await push.list(requireUser(request).id),
  }));
  app.post('/api/v1/push/subscriptions', async (request, reply) => {
    const subscription = await push.subscribe(requireUser(request).id, request.body);
    return reply.code(201).send({ subscription });
  });
  app.delete('/api/v1/push/subscriptions/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await push.unsubscribe(requireUser(request).id, id);
    return reply.code(204).send();
  });
  app.post('/api/v1/push/test', async (request) =>
    push.test(requireUser(request).id, request.body),
  );
  done();
};
