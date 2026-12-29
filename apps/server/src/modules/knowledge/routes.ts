import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { EmbeddingService } from './embeddings.js';
import type { KnowledgeService } from './service.js';

const idParams = z.object({ id: z.uuid() });

export const knowledgeRoutes: FastifyPluginCallback<{
  knowledge: KnowledgeService;
  embeddings: EmbeddingService;
}> = (app, opts, done) => {
  const { knowledge, embeddings } = opts;

  app.get('/api/v1/projects/:id/resources', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { resources: await knowledge.list(user.id, id) };
  });

  app.post('/api/v1/projects/:id/resources', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ resource: await knowledge.create(user.id, id, request.body) });
  });

  app.delete('/api/v1/resources/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await knowledge.remove(user.id, id);
    return reply.status(204).send();
  });

  app.post('/api/v1/resources/:id/sync', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return knowledge.sync(user.id, id);
  });

  app.get('/api/v1/resources/:id/documents', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { documents: await knowledge.documents(user.id, id) };
  });

  app.get('/api/v1/resources/:id/document', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { document: await knowledge.document(user.id, id, request.query) };
  });

  app.get('/api/v1/knowledge/search', async (request) => {
    const user = requireUser(request);
    return { results: await knowledge.search(user.id, request.query) };
  });

  // Meaning-based search (M11): status, choice of local model, and retry after a failure.
  app.get('/api/v1/knowledge/semantic', async (request) => {
    const user = requireUser(request);
    return { semanticSearch: await embeddings.status(user.id) };
  });

  app.put('/api/v1/knowledge/semantic', async (request) => {
    const user = requireUser(request);
    return { semanticSearch: await embeddings.setModel(user.id, request.body) };
  });

  app.post('/api/v1/knowledge/semantic/retry', async (request) => {
    const user = requireUser(request);
    return { semanticSearch: await embeddings.retry(user.id) };
  });

  done();
};
