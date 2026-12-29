import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { ConversationsService } from './service.js';

const idParams = z.object({ id: z.uuid() });

export const conversationRoutes: FastifyPluginCallback<{
  conversations: ConversationsService;
}> = (app, opts, done) => {
  const { conversations } = opts;

  app.get('/api/v1/conversations', async (request) => {
    const user = requireUser(request);
    return { conversations: await conversations.list(user.id, request.query) };
  });

  app.post('/api/v1/conversations', async (request, reply) => {
    const user = requireUser(request);
    const conversation = await conversations.create(user.id, request.body ?? {});
    return reply.status(201).send({ conversation });
  });

  app.get('/api/v1/conversations/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { conversation: await conversations.get(user.id, id) };
  });

  app.patch('/api/v1/conversations/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { conversation: await conversations.update(user.id, id, request.body) };
  });

  app.post('/api/v1/conversations/:id/messages', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    const message = await conversations.addUserMessage(user.id, id, request.body);
    return reply.status(201).send({ message });
  });

  done();
};
