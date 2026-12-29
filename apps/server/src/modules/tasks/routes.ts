import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { TaskService } from './service.js';

const idParams = z.object({ id: z.uuid() });

/** Tasks (M54): one lifecycle for plans and runs, with priority and history. */
export const taskRoutes: FastifyPluginCallback<{ tasks: TaskService }> = (app, opts, done) => {
  const { tasks } = opts;
  app.get('/api/v1/tasks', async (request) => ({
    tasks: await tasks.list(requireUser(request).id, request.query),
  }));
  app.post('/api/v1/tasks', async (request, reply) => {
    const task = await tasks.create(requireUser(request).id, request.body);
    return reply.code(201).send({ task });
  });
  app.get('/api/v1/tasks/:id', async (request) => {
    const { id } = idParams.parse(request.params);
    return tasks.get(requireUser(request).id, id);
  });
  app.patch('/api/v1/tasks/:id', async (request) => {
    const { id } = idParams.parse(request.params);
    return tasks.update(requireUser(request).id, id, request.body);
  });
  app.post('/api/v1/tasks/:id/retry', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const task = await tasks.retry(requireUser(request).id, id, request.body ?? {});
    return reply.code(201).send({ task });
  });
  app.post('/api/v1/tasks/:id/cancel', async (request) => {
    const { id } = idParams.parse(request.params);
    return tasks.cancel(requireUser(request).id, id);
  });
  // Schedules (M56): work that comes back.
  app.get('/api/v1/task-schedules', async (request) => ({
    schedules: await tasks.schedules.list(requireUser(request).id),
  }));
  app.post('/api/v1/task-schedules', async (request, reply) => {
    const schedule = await tasks.schedules.create(requireUser(request).id, request.body);
    return reply.code(201).send({ schedule });
  });
  app.patch('/api/v1/task-schedules/:id', async (request) => {
    const { id } = idParams.parse(request.params);
    return { schedule: await tasks.schedules.update(requireUser(request).id, id, request.body) };
  });
  app.delete('/api/v1/task-schedules/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await tasks.schedules.remove(requireUser(request).id, id);
    return reply.code(204).send();
  });
  done();
};
