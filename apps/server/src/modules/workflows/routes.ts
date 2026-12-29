import { WEBHOOK_PATH_PREFIX, WORKFLOW_FILE_PATTERN } from '@acc/contracts';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { WorkflowService } from './service.js';

const idParams = z.object({ id: z.uuid() });
const fileParams = z.object({ id: z.uuid(), file: z.string().regex(WORKFLOW_FILE_PATTERN) });
const listQuery = z.object({ repositoryId: z.uuid().optional() });
const runsQuery = z.object({
  repositoryId: z.uuid().optional(),
  file: z.string().regex(WORKFLOW_FILE_PATTERN).optional(),
});

/** Workflows (Phase 4 · M16): list, read, run, follow and stop. */
export const workflowRoutes: FastifyPluginCallback<{
  workflows: WorkflowService;
  webhookRateLimit: { max: number; timeWindowMs: number };
}> = (app, opts, done) => {
  const { workflows } = opts;

  app.get('/api/v1/workflows', async (request) => {
    const user = requireUser(request);
    const { repositoryId } = listQuery.parse(request.query);
    return workflows.list(user.id, repositoryId);
  });

  app.get('/api/v1/resources/:id/workflows/:file', async (request) => {
    const user = requireUser(request);
    const { id, file } = fileParams.parse(request.params);
    return workflows.source(user.id, id, file);
  });

  app.put('/api/v1/resources/:id/workflows/:file', async (request) => {
    const user = requireUser(request);
    const { id, file } = fileParams.parse(request.params);
    return workflows.save(user.id, id, file, request.body);
  });

  app.get('/api/v1/resources/:id/workflows/:file/export', async (request, reply) => {
    const user = requireUser(request);
    const { id, file } = fileParams.parse(request.params);
    const pkg = await workflows.exportWorkflow(user.id, id, file);
    const name = `${file.replace(/\.[^.]+$/, '')}.workflow.json`;
    return reply.header('content-disposition', `attachment; filename="${name}"`).send(pkg);
  });

  app.get('/api/v1/resources/:id/workflows/:file/versions', async (request) => {
    const user = requireUser(request);
    const { id, file } = fileParams.parse(request.params);
    return { versions: await workflows.versions(user.id, id, file) };
  });

  app.post('/api/v1/resources/:id/workflows/import', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send(await workflows.importWorkflow(user.id, id, request.body));
  });

  app.post('/api/v1/resources/:id/workflows/drafts', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { draft: await workflows.draft(user.id, id, request.body) };
  });

  app.post('/api/v1/resources/:id/workflows/runs', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ run: await workflows.start(user.id, id, request.body) });
  });

  app.get('/api/v1/workflow-runs', async (request) => {
    const user = requireUser(request);
    return { runs: await workflows.runs(user.id, runsQuery.parse(request.query)) };
  });

  app.get('/api/v1/workflow-runs/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { run: await workflows.run(user.id, id) };
  });

  app.post('/api/v1/workflow-runs/:id/cancel', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { run: await workflows.cancel(user.id, id) };
  });

  app.post('/api/v1/workflow-runs/:id/again', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ run: await workflows.again(user.id, id) });
  });

  // ── Triggers (M17) ─────────────────────────────────────────────────────────────────────────
  app.get('/api/v1/workflow-triggers', async (request) => {
    const user = requireUser(request);
    return { triggers: await workflows.triggers(user.id, runsQuery.parse(request.query)) };
  });

  app.post('/api/v1/resources/:id/workflows/triggers', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send(await workflows.createTrigger(user.id, id, request.body));
  });

  app.patch('/api/v1/workflow-triggers/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return workflows.updateTrigger(user.id, id, request.body);
  });

  app.delete('/api/v1/workflow-triggers/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await workflows.deleteTrigger(user.id, id);
    return reply.status(204).send();
  });

  // Called by other systems: no session, the trigger's token in the Authorization header.
  // Rate-limited against guessing; every refusal is the same 404.
  app.post(
    `${WEBHOOK_PATH_PREFIX}:id`,
    {
      config: {
        rateLimit: {
          max: opts.webhookRateLimit.max,
          timeWindow: opts.webhookRateLimit.timeWindowMs,
        },
      },
    },
    async (request, reply) => {
      const parsed = idParams.safeParse(request.params);
      if (!parsed.success) return reply.status(404).send();
      const fired = await workflows.webhook(
        parsed.data.id,
        request.headers.authorization,
        request.body,
      );
      return reply.status(202).send(fired);
    },
  );

  done();
};
