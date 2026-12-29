import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { ResultService } from './service.js';

const idParams = z.object({ id: z.uuid() });
const versionParams = idParams.extend({ version: z.coerce.number().int().positive() });
const listQuery = z.object({ projectId: z.uuid().optional(), kind: z.string().max(20).optional() });

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

/** Result workspace (Phase 7 · M45, TDR 0051). */
export const resultRoutes: FastifyPluginCallback<{ results: ResultService }> = (
  app,
  opts,
  done,
) => {
  const { results } = opts;

  app.get('/api/v1/results', async (request) => {
    const user = requireUser(request);
    return { results: await results.list(user.id, listQuery.parse(request.query)) };
  });

  app.post('/api/v1/results', async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send({ result: await results.save(user.id, request.body) });
  });

  app.get('/api/v1/results/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { result: await results.detail(user.id, id) };
  });

  app.patch('/api/v1/results/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { result: await results.update(user.id, id, request.body) };
  });

  app.post('/api/v1/results/:id/versions', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ result: await results.edit(user.id, id, request.body) });
  });

  app.put('/api/v1/results/:id/versions/:version/approval', async (request) => {
    const user = requireUser(request);
    const { id, version } = versionParams.parse(request.params);
    return { result: await results.approve(user.id, id, version, true) };
  });

  app.delete('/api/v1/results/:id/versions/:version/approval', async (request) => {
    const user = requireUser(request);
    const { id, version } = versionParams.parse(request.params);
    return { result: await results.approve(user.id, id, version, false) };
  });

  app.delete('/api/v1/results/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await results.remove(user.id, id);
    return reply.status(204).send();
  });

  /**
   * A version's bytes. `preview=1` shows a file even if it changed on the computer since the
   * version was saved (the x-acc-changed header says so); without it, that is refused.
   */
  app.get('/api/v1/results/:id/versions/:version/content', async (request, reply) => {
    const user = requireUser(request);
    const { id, version } = versionParams.parse(request.params);
    const preview = (request.query as { preview?: string }).preview === '1';
    const file = await results.content(user.id, id, version, { allowChanged: preview });
    const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
    return reply
      .header('content-type', TYPES[ext] ?? 'application/octet-stream')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "sandbox; default-src 'none'")
      .header('cache-control', 'private, no-store')
      .header('x-acc-changed', file.changed ? '1' : '0')
      .header(
        'content-disposition',
        `attachment; filename="${file.name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      )
      .send(file.bytes);
  });

  done();
};
