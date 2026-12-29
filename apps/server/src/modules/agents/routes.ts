import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { PlanService } from './plans.js';
import type { ReviewService } from './review.js';
import type { AgentService } from './service.js';

const idParams = z.object({ id: z.uuid() });

export const agentRoutes: FastifyPluginCallback<{
  agents: AgentService;
  plans: PlanService;
  reviews: ReviewService;
}> = (app, opts, done) => {
  const { agents, plans, reviews } = opts;

  // ── Plans (M14): the orchestrator drafts, the owner edits and approves, steps run ─────────
  app.post('/api/v1/plans', async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send({ plan: await plans.create(user.id, request.body) });
  });

  app.get('/api/v1/plans', async (request) => {
    const user = requireUser(request);
    return { plans: await plans.list(user.id) };
  });

  app.get('/api/v1/plans/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return plans.get(user.id, id);
  });

  app.put('/api/v1/plans/:id/steps', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return plans.updateSteps(user.id, id, request.body);
  });

  app.put('/api/v1/plans/:id/steps/:stepId/agent', async (request) => {
    const user = requireUser(request);
    const { id, stepId } = z.object({ id: z.uuid(), stepId: z.uuid() }).parse(request.params);
    return plans.reassignStep(user.id, id, stepId, request.body);
  });

  app.post('/api/v1/plans/:id/approve', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return plans.approve(user.id, id);
  });

  app.post('/api/v1/plans/:id/cancel', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return plans.cancel(user.id, id);
  });

  app.get('/api/v1/agents', async (request) => {
    const user = requireUser(request);
    return { agents: await agents.list(user.id) };
  });

  app.post('/api/v1/agents', async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send({ agent: await agents.create(user.id, request.body) });
  });

  app.get('/api/v1/agents/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { agent: await agents.get(user.id, id) };
  });

  app.patch('/api/v1/agents/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { agent: await agents.update(user.id, id, request.body) };
  });

  app.delete('/api/v1/agents/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    await agents.remove(user.id, id);
    return reply.status(204).send();
  });

  // Pause and resume (M55): a paused agent starts no new work; resumed, its plan steps go on.
  app.post('/api/v1/agents/:id/pause', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { agent: await agents.setPaused(user.id, id, true) };
  });
  app.post('/api/v1/agents/:id/resume', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    const agent = await agents.setPaused(user.id, id, false);
    await plans.wake(user.id);
    return { agent };
  });

  app.post('/api/v1/agents/:id/runs', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ run: await agents.startRun(user.id, id, request.body) });
  });

  app.get('/api/v1/runs', async (request) => {
    const user = requireUser(request);
    return { runs: await agents.listRuns(user.id, request.query) };
  });

  app.get('/api/v1/runs/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return agents.run(user.id, id);
  });

  app.post('/api/v1/runs/:id/stop', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { run: await agents.stop(user.id, id) };
  });

  // ── Quality (M15): independent review and the owner's rating ──────────────────────────────
  app.post('/api/v1/runs/:id/review', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ review: await reviews.request(user.id, id) });
  });

  app.put('/api/v1/runs/:id/feedback', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { run: await agents.feedback(user.id, id, request.body) };
  });

  done();
};
