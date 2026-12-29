import {
  actOnNotificationRequestSchema,
  type NotificationAction,
  notificationActions,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { PlanService } from '../agents/plans.js';
import type { AuditService } from '../audit/service.js';
import { requireUser } from '../auth/guard.js';
import type { TaskService } from '../tasks/service.js';

const { notifications } = schema;

const notAvailable = () =>
  new AppError(409, 'action_not_available', 'This can no longer be done from the notification');

/**
 * Acting from a notification (Phase 11 · M63, TDR 0069). The device sends only the notification
 * and the action; the server looks up what it is about and checks again that the action still
 * fits (the plan still waits, the task still failed) before it does what the app's own button
 * does. Afterwards the notification is read.
 */
export function createNotificationActions(deps: {
  db: Database;
  tasks: TaskService;
  plans: Pick<PlanService, 'approve'>;
  audit: AuditService;
}) {
  const { db, tasks, plans, audit } = deps;
  return async function act(
    ownerId: string,
    id: string,
    input: unknown,
  ): Promise<{ action: NotificationAction; taskId: string }> {
    const { action } = actOnNotificationRequestSchema.parse(input);
    const [n] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.id, id), eq(notifications.ownerId, ownerId)))
      .limit(1);
    if (!n) throw new AppError(404, 'not_found', 'Notification not found');
    if (
      !notificationActions({ kind: n.kind, body: n.body }).includes(action) ||
      n.sourceType !== 'task' ||
      !n.sourceId
    ) {
      throw notAvailable();
    }
    const { task } = await tasks.get(ownerId, n.sourceId);
    let taskId = task.id;
    if (action === 'retry') {
      if (task.status !== 'failed') throw notAvailable();
      // The failed task stays failed, so reading the notification is what makes this happen once,
      // also when it is pressed on two devices at the same moment.
      const [claimed] = await db
        .update(notifications)
        .set({ readAt: new Date(), alertWaiting: false })
        .where(and(eq(notifications.id, n.id), isNull(notifications.readAt)))
        .returning({ id: notifications.id });
      if (!claimed) throw notAvailable();
      try {
        taskId = (await tasks.retry(ownerId, task.id, {})).id;
      } catch (err) {
        await db.update(notifications).set({ readAt: null }).where(eq(notifications.id, n.id));
        throw err;
      }
    } else {
      if (task.status !== 'waiting_for_approval' || task.kind !== 'plan' || !task.planId) {
        throw notAvailable();
      }
      if (action === 'approve') await plans.approve(ownerId, task.planId);
      else await tasks.cancel(ownerId, task.id);
    }
    await db
      .update(notifications)
      .set({ readAt: new Date(), alertWaiting: false })
      .where(eq(notifications.id, n.id));
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      action: 'notification.act',
      targetType: 'task',
      targetId: task.id,
      metadata: { action, notificationId: n.id },
    });
    return { action, taskId };
  };
}

export const notificationActionRoutes: FastifyPluginCallback<{
  act: ReturnType<typeof createNotificationActions>;
}> = (app, opts, done) => {
  app.post('/api/v1/notifications/:id/act', async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return opts.act(requireUser(request).id, id, request.body);
  });
  done();
};
