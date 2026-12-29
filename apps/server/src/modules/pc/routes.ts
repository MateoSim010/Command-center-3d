import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { PcService } from './service.js';

const query = z.object({
  deviceId: z.uuid().optional(),
  source: z.enum(['chat', 'button']).default('chat'),
});

/** Quick actions on the owner's computer (M51). */
export const pcRoutes: FastifyPluginCallback<{ pc: PcService }> = (app, opts, done) => {
  app.post('/api/v1/pc/act', async (request) => {
    const user = requireUser(request);
    const q = query.parse(request.query);
    return opts.pc.act(user.id, request.body, { deviceId: q.deviceId, source: q.source });
  });
  done();
};
