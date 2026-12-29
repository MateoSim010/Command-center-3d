import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { NotificationService } from './service.js';

const idParams = z.object({ id: z.uuid() });

/** Notifications (M58): the inbox, read/unread, what each kind does, and quiet hours (M65). */
export const notificationRoutes: FastifyPluginCallback<{
  notifications: NotificationService;
}> = (app, opts, done) => {
  const { notifications } = opts;
  app.get('/api/v1/notifications', async (request) =>
    notifications.list(requireUser(request).id, request.query),
  );
  app.post('/api/v1/notifications/read-all', async (request) => ({
    read: await notifications.readAll(requireUser(request).id),
  }));
  app.get('/api/v1/notifications/settings', async (request) => ({
    settings: await notifications.settings(requireUser(request).id),
  }));
  app.patch('/api/v1/notifications/settings', async (request) => ({
    settings: await notifications.updateSettings(requireUser(request).id, request.body),
  }));
  app.get('/api/v1/notifications/quiet', async (request) => ({
    quiet: await notifications.quietHours(requireUser(request).id),
  }));
  app.patch('/api/v1/notifications/quiet', async (request) => ({
    quiet: await notifications.updateQuietHours(requireUser(request).id, request.body),
  }));
  app.patch('/api/v1/notifications/:id', async (request) => {
    const { id } = idParams.parse(request.params);
    return {
      notification: await notifications.setRead(requireUser(request).id, id, request.body),
    };
  });
  app.delete('/api/v1/notifications/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await notifications.remove(requireUser(request).id, id);
    return reply.code(204).send();
  });
  done();
};
