import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { GitService } from './service.js';

const idParams = z.object({ id: z.uuid() });
const commitParams = idParams.extend({ commit: z.string().max(64) });
const taskParams = idParams.extend({ name: z.string().max(64) });

/**
 * Git for linked repositories, local tasks, and the approvals that gate every change.
 * POSTs that change something on the computer only create a pending approval (201).
 */
export const gitRoutes: FastifyPluginCallback<{ git: GitService }> = (app, opts, done) => {
  const { git } = opts;

  app.get('/api/v1/resources/:id/git/status', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { status: await git.status(user.id, id) };
  });

  app.get('/api/v1/resources/:id/git/log', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return git.log(user.id, id, request.query);
  });

  app.get('/api/v1/resources/:id/git/commits/:commit', async (request) => {
    const user = requireUser(request);
    const { id, commit } = commitParams.parse(request.params);
    return { commit: await git.commit(user.id, id, commit) };
  });

  app.get('/api/v1/resources/:id/git/diff', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { diff: await git.diff(user.id, id, request.query) };
  });

  app.post('/api/v1/resources/:id/git/commit', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ approval: await git.requestCommit(user.id, id, request.body) });
  });

  app.post('/api/v1/resources/:id/git/switch', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ approval: await git.requestSwitch(user.id, id, request.body) });
  });

  app.post('/api/v1/resources/:id/git/pull', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ approval: await git.requestPull(user.id, id) });
  });

  app.post('/api/v1/resources/:id/git/push', async (request, reply) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return reply.status(201).send({ approval: await git.requestPush(user.id, id, request.body) });
  });

  app.get('/api/v1/resources/:id/tasks', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return git.tasks(user.id, id);
  });

  app.post('/api/v1/resources/:id/tasks/:name/run', async (request, reply) => {
    const user = requireUser(request);
    const { id, name } = taskParams.parse(request.params);
    return reply.status(201).send({ approval: await git.requestTask(user.id, id, name) });
  });

  app.get('/api/v1/approvals', async (request) => {
    const user = requireUser(request);
    return { approvals: await git.list(user.id, request.query) };
  });

  app.get('/api/v1/approvals/:id', async (request) => {
    const user = requireUser(request);
    const { id } = idParams.parse(request.params);
    return { approval: await git.get(user.id, id) };
  });

  for (const action of ['approve', 'reject', 'cancel'] as const) {
    app.post(`/api/v1/approvals/:id/${action}`, async (request) => {
      const user = requireUser(request);
      const { id } = idParams.parse(request.params);
      return {
        approval:
          action === 'approve'
            ? await git.approve(user.id, id, request.body)
            : await git[action](user.id, id),
      };
    });
  }

  done();
};
