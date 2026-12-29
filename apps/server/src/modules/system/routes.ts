import type { FastifyPluginCallback } from 'fastify';
import { requireUser } from '../auth/guard.js';
import type { SystemService } from './service.js';

/** System health and maintenance (Phase 6 · M38, TDR 0044). */
export const systemRoutes: FastifyPluginCallback<{ system: SystemService }> = (app, opts, done) => {
  const { system } = opts;

  app.get('/api/v1/system/health', async (request) => {
    const user = requireUser(request);
    return system.health(user.id);
  });

  app.post('/api/v1/system/maintenance', async (request) => {
    const user = requireUser(request);
    return { run: await system.maintain(user.id, 'user') };
  });

  done();
};
