import type { FastifyPluginCallback } from 'fastify';
import { requireUser } from '../auth/guard.js';
import type { SettingsService } from './service.js';

export const settingsRoutes: FastifyPluginCallback<{ settings: SettingsService }> = (
  app,
  opts,
  done,
) => {
  app.get('/api/v1/settings', async (request) => {
    const user = requireUser(request);
    return { settings: await opts.settings.get(user.id) };
  });

  app.patch('/api/v1/settings', async (request) => {
    const user = requireUser(request);
    return { settings: await opts.settings.update(user.id, request.body) };
  });

  done();
};
