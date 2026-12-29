import { inspectPluginRequestSchema } from '@acc/contracts';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { PluginService } from './service.js';

const idParams = z.object({ id: z.uuid() });

/** Plugins (Phase 6 · M41, TDR 0047). */
export const pluginRoutes: FastifyPluginCallback<{ plugins: PluginService }> = (
  app,
  opts,
  done,
) => {
  const { plugins } = opts;

  app.get('/api/v1/plugins', async (request) => {
    const user = requireUser(request);
    return { plugins: await plugins.list(user.id) };
  });

  app.post('/api/v1/plugins/inspect', { bodyLimit: 4 * 1024 * 1024 }, async (request) => {
    const user = requireUser(request);
    const { plugin } = inspectPluginRequestSchema.parse(request.body);
    return { preview: await plugins.preview(user.id, plugin) };
  });

  app.post('/api/v1/plugins', { bodyLimit: 4 * 1024 * 1024 }, async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send({ plugin: await plugins.install(user.id, request.body) });
  });

  app.post('/api/v1/plugins/export', async (request) => {
    const user = requireUser(request);
    return { plugin: await plugins.make(user.id, request.body) };
  });

  app.delete('/api/v1/plugins/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return plugins.remove(user.id, id);
  });

  done();
};
