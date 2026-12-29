import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { MarketingService } from './service.js';

const idParams = z.object({ id: z.uuid() });
const statsQuery = z.object({ refresh: z.enum(['0', '1']).default('0') });

/** Marketing page (Phase 5 · M29, TDR 0032). The pause switch is PATCH /projects/:id { paused }. */
export const marketingRoutes: FastifyPluginCallback<{ marketing: MarketingService }> = (
  app,
  opts,
  done,
) => {
  const { marketing } = opts;

  app.get('/api/v1/marketing/settings', async (request) => {
    const user = requireUser(request);
    return { settings: await marketing.settings(user.id) };
  });

  app.patch('/api/v1/marketing/settings', async (request) => {
    const user = requireUser(request);
    return { settings: await marketing.updateSettings(user.id, request.body) };
  });

  app.post('/api/v1/marketing/connection', async (request) => {
    const user = requireUser(request);
    return { settings: await marketing.connect(user.id) };
  });

  app.delete('/api/v1/marketing/connection', async (request) => {
    const user = requireUser(request);
    return { settings: await marketing.disconnect(user.id) };
  });

  app.get('/api/v1/marketing/stats', async (request) => {
    const user = requireUser(request);
    const { refresh } = statsQuery.parse(request.query);
    return marketing.stats(user.id, refresh === '1');
  });

  app.get('/api/v1/marketing/items', async (request) => {
    const user = requireUser(request);
    return { items: await marketing.listItems(user.id) };
  });

  app.post('/api/v1/marketing/items', async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send({ item: await marketing.createItem(user.id, request.body) });
  });

  app.patch('/api/v1/marketing/items/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { item: await marketing.updateItem(user.id, id, request.body) };
  });

  app.delete('/api/v1/marketing/items/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await marketing.deleteItem(user.id, id);
    return reply.status(204).send();
  });

  done();
};
