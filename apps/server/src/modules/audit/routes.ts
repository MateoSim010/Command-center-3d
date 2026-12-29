import { listAuditEventsQuerySchema, type ListAuditEventsResponse } from '@acc/contracts';
import type { FastifyPluginCallback } from 'fastify';
import { requireUser } from '../auth/guard.js';
import type { AuditService } from './service.js';

export const auditRoutes: FastifyPluginCallback<{ audit: AuditService }> = (app, opts, done) => {
  app.get('/api/v1/audit-events', async (request): Promise<ListAuditEventsResponse> => {
    const user = requireUser(request);
    const q = listAuditEventsQuerySchema.parse(request.query);
    return { events: await opts.audit.listForUser(user.id, q) };
  });
  done();
};
