import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import { researchMarkdown } from './markdown.js';
import type { ResearchService } from './service.js';

const idParams = z.object({ id: z.uuid() });
const exportQuery = z.object({ format: z.enum(['md', 'json']).default('md') });

/** A file name from a title: letters, digits and dashes only. */
const fileName = (title: string) =>
  title
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60)
    .toLowerCase() || 'research';

/** Research (Phase 5 · M27, TDR 0036). */
export const researchRoutes: FastifyPluginCallback<{ research: ResearchService }> = (
  app,
  opts,
  done,
) => {
  const { research } = opts;

  app.get('/api/v1/research/search-settings', async (request) => {
    const user = requireUser(request);
    return { settings: await research.settings(user.id) };
  });

  app.put('/api/v1/research/search-settings', async (request) => {
    const user = requireUser(request);
    return { settings: await research.setSettings(user.id, request.body) };
  });

  app.delete('/api/v1/research/search-settings', async (request, reply) => {
    const user = requireUser(request);
    await research.removeSettings(user.id);
    return reply.status(204).send();
  });

  app.get('/api/v1/research', async (request) => {
    const user = requireUser(request);
    return { research: await research.list(user.id, request.query) };
  });

  app.post('/api/v1/research', async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send({ research: await research.start(user.id, request.body) });
  });

  app.get('/api/v1/research/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return research.detail(user.id, id);
  });

  app.post('/api/v1/research/:id/note', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { research: await research.saveNote(user.id, id, request.body) };
  });

  app.put('/api/v1/research/:id/monitor', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { monitor: await research.setMonitor(user.id, id, request.body) };
  });

  app.get('/api/v1/research-monitors', async (request) => {
    const user = requireUser(request);
    return { monitors: await research.monitors(user.id) };
  });

  app.delete('/api/v1/research-monitors/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await research.stopMonitor(user.id, id);
    return reply.status(204).send();
  });

  app.get('/api/v1/research/:id/export', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    const { format } = exportQuery.parse(request.query);
    const detail = await research.detail(user.id, id);
    const name = fileName(detail.research.report?.title ?? detail.research.question);
    if (format === 'json') {
      return reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="${name}.json"`)
        .send(JSON.stringify(await research.record(user.id, id), null, 2));
    }
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', `attachment; filename="${name}.md"`)
      .send(researchMarkdown(detail));
  });

  done();
};
