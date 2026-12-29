import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { MemoryService } from './service.js';

const idParams = z.object({ id: z.uuid() });
const clearBody = z.object({ confirm: z.literal(true) });

/** Memory (M57): see, add, change and delete what the assistant remembers. */
export const memoryRoutes: FastifyPluginCallback<{ memory: MemoryService }> = (app, opts, done) => {
  const { memory } = opts;
  app.get('/api/v1/memories', async (request) => ({
    memories: await memory.list(requireUser(request).id, request.query),
  }));
  app.post('/api/v1/memories', async (request, reply) => {
    const created = await memory.create(requireUser(request).id, request.body);
    return reply.code(201).send({ memory: created });
  });
  app.patch('/api/v1/memories/:id', async (request) => {
    const { id } = idParams.parse(request.params);
    return { memory: await memory.update(requireUser(request).id, id, request.body) };
  });
  app.delete('/api/v1/memories/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await memory.remove(requireUser(request).id, id);
    return reply.code(204).send();
  });
  /** Forget everything; the body must say so. */
  app.post('/api/v1/memories/clear', async (request) => {
    clearBody.parse(request.body);
    return { deleted: await memory.clear(requireUser(request).id) };
  });
  done();
};
