import type { FastifyPluginCallback } from 'fastify';
import { requireUser } from '../auth/guard.js';
import type { DailyBriefingService } from './daily.js';
import type { BriefingService } from './service.js';

/** The briefing and agent monitoring (M59), and the daily briefing (M64). */
export const briefingRoutes: FastifyPluginCallback<{
  briefing: BriefingService;
  daily: DailyBriefingService;
}> = (app, opts, done) => {
  const { briefing } = opts;
  app.get('/api/v1/briefing', async (request) => ({
    briefing: await briefing.briefing(requireUser(request).id, request.query),
  }));
  app.post('/api/v1/briefing/seen', async (request) => ({
    seenAt: await briefing.markSeen(requireUser(request).id),
  }));
  app.get('/api/v1/briefing/daily', async (request) => ({
    daily: await opts.daily.get(requireUser(request).id),
  }));
  app.patch('/api/v1/briefing/daily', async (request) => ({
    daily: await opts.daily.update(requireUser(request).id, request.body),
  }));
  app.get('/api/v1/monitor', async (request) => ({
    monitor: await briefing.monitor(requireUser(request).id),
  }));
  done();
};
