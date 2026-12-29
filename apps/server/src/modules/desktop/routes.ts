import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { DesktopService } from './service.js';

const runParams = z.object({ runId: z.uuid() });
const deviceParams = z.object({ id: z.uuid() });

/** Desktop control (Phase 5 · M26, TDR 0037): sessions, their latest screen, the owner's controls. */
export const desktopRoutes: FastifyPluginCallback<{ desktop: DesktopService }> = (
  app,
  opts,
  done,
) => {
  const { desktop } = opts;

  app.get('/api/v1/desktop/sessions', (request) => {
    const user = requireUser(request);
    return { sessions: desktop.list(user.id) };
  });

  app.get('/api/v1/desktop/sessions/:runId', (request) => {
    const user = requireUser(request);
    const { runId } = runParams.parse(request.params);
    return { session: desktop.get(user.id, runId) };
  });

  /** The latest screenshot only: never cached, never stored. */
  app.get('/api/v1/desktop/sessions/:runId/frame', async (request, reply) => {
    const user = requireUser(request);
    const { runId } = runParams.parse(request.params);
    const frame = desktop.frame(user.id, runId);
    return reply
      .header('content-type', frame.mediaType)
      .header('cache-control', 'no-store')
      .send(frame.image);
  });

  app.post('/api/v1/desktop/sessions/:runId/control', async (request) => {
    const user = requireUser(request);
    const { runId } = runParams.parse(request.params);
    return { session: await desktop.control(user.id, runId, request.body) };
  });

  /** Whether a computer can be operated now, for the start form. */
  app.get('/api/v1/devices/:id/desktop', async (request) => {
    const user = requireUser(request);
    const { id } = deviceParams.parse(request.params);
    return { status: await desktop.check(user.id, id) };
  });

  done();
};
