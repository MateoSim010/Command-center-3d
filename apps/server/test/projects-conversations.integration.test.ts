import {
  conversationResponseSchema,
  listConversationsResponseSchema,
  listProjectsResponseSchema,
  projectResponseSchema,
} from '@acc/contracts';
import { generateSessionToken, hashSessionToken } from '@acc/security';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

describe.skipIf(!TEST_DATABASE_URL)('projects and conversations (integration)', () => {
  const database = createTestDatabase();
  let app: FastifyInstance;
  let headers: Record<string, string>;

  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
    headers = await signedIn(app);
  });
  afterEach(() => app.close());

  const api = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, h = headers) =>
    app.inject({ method, url, headers: h, ...(payload && { payload }) });

  const createProject = async (name = 'Website relaunch', description = 'Q1 goal') => {
    const res = await api('POST', '/api/v1/projects', { name, description });
    expect(res.statusCode).toBe(201);
    return projectResponseSchema.parse(res.json()).project;
  };

  /** A second account, inserted directly because registration is single-user. */
  async function otherUserHeaders(): Promise<Record<string, string>> {
    const [user] = await database.sql<{ id: string }[]>`
      insert into users (email, password_hash, display_name)
      values ('other@example.com', 'x', 'Other') returning id`;
    const token = generateSessionToken();
    await database.sql`
      insert into sessions (id, user_id, expires_at)
      values (${hashSessionToken(token)}, ${user?.id ?? ''}, now() + interval '1 day')`;
    return { ...csrf, cookie: `acc_session=${token}` };
  }

  describe('projects', () => {
    it('creates, lists, reads and renames a project', async () => {
      const project = await createProject();
      expect(project).toMatchObject({ name: 'Website relaunch', conversationCount: 0 });

      const list = listProjectsResponseSchema.parse((await api('GET', '/api/v1/projects')).json());
      expect(list.projects.map((p) => p.id)).toEqual([project.id]);

      const renamed = await api('PATCH', `/api/v1/projects/${project.id}`, { name: 'Relaunch' });
      expect(projectResponseSchema.parse(renamed.json()).project.name).toBe('Relaunch');
    });

    it('archives and restores, keeping the data (archive is not delete)', async () => {
      const project = await createProject();
      await api('PATCH', `/api/v1/projects/${project.id}`, { archived: true });

      const active = listProjectsResponseSchema.parse(
        (await api('GET', '/api/v1/projects')).json(),
      );
      expect(active.projects).toHaveLength(0);
      const archived = listProjectsResponseSchema.parse(
        (await api('GET', '/api/v1/projects?archived=true')).json(),
      );
      expect(archived.projects.map((p) => p.id)).toEqual([project.id]);

      await api('PATCH', `/api/v1/projects/${project.id}`, { archived: false });
      const restored = listProjectsResponseSchema.parse(
        (await api('GET', '/api/v1/projects')).json(),
      );
      expect(restored.projects).toHaveLength(1);
    });

    it('validates input', async () => {
      expect((await api('POST', '/api/v1/projects', { name: '  ' })).statusCode).toBe(400);
      expect((await api('GET', '/api/v1/projects/not-a-uuid')).statusCode).toBe(400);
      const project = await createProject();
      expect((await api('PATCH', `/api/v1/projects/${project.id}`, {})).statusCode).toBe(400);
    });

    it('creates workstreams and rejects case-insensitive duplicates', async () => {
      const project = await createProject();
      const url = `/api/v1/projects/${project.id}/workstreams`;
      expect((await api('POST', url, { name: 'Frontend' })).statusCode).toBe(201);
      const dup = await api('POST', url, { name: 'frontend' });
      expect(dup.statusCode).toBe(409);
      const detail = projectResponseSchema.parse(
        (await api('GET', `/api/v1/projects/${project.id}`)).json(),
      );
      expect(detail.project.workstreams.map((w) => w.name)).toEqual(['Frontend']);
    });

    it("hides other users' projects (404, not 403)", async () => {
      const project = await createProject();
      const other = await otherUserHeaders();
      expect(
        (await api('GET', `/api/v1/projects/${project.id}`, undefined, other)).statusCode,
      ).toBe(404);
      expect(
        (await api('PATCH', `/api/v1/projects/${project.id}`, { name: 'x' }, other)).statusCode,
      ).toBe(404);
      const list = listProjectsResponseSchema.parse(
        (await api('GET', '/api/v1/projects', undefined, other)).json(),
      );
      expect(list.projects).toHaveLength(0);
    });

    it('requires authentication', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects' });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('conversations', () => {
    it('creates an inbox conversation and titles it from the first message', async () => {
      const created = await api('POST', '/api/v1/conversations', {});
      expect(created.statusCode).toBe(201);
      const { conversation } = conversationResponseSchema.parse(created.json());
      expect(conversation).toMatchObject({ projectId: null, title: 'New conversation' });

      const msg = await api('POST', `/api/v1/conversations/${conversation.id}/messages`, {
        content: '  Plan the   migration of our docs site to a static generator please  ',
      });
      expect(msg.statusCode).toBe(201);

      const detail = conversationResponseSchema.parse(
        (await api('GET', `/api/v1/conversations/${conversation.id}`)).json(),
      ).conversation;
      expect(detail.title).toBe('Plan the migration of our docs site to a static generator…');
      expect(detail.messages).toHaveLength(1);
      expect(detail.messages[0]).toMatchObject({ role: 'user', status: 'complete' });
    });

    it('keeps message order and does not retitle after the first message', async () => {
      const { conversation } = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', {})).json(),
      );
      const url = `/api/v1/conversations/${conversation.id}/messages`;
      for (const content of ['first', 'second', 'third']) await api('POST', url, { content });
      const detail = conversationResponseSchema.parse(
        (await api('GET', `/api/v1/conversations/${conversation.id}`)).json(),
      ).conversation;
      expect(detail.messages.map((m) => m.content)).toEqual(['first', 'second', 'third']);
      expect(detail.title).toBe('first');
    });

    it('filters by inbox and project, ordered by recent activity', async () => {
      const project = await createProject();
      const inbox = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', {})).json(),
      ).conversation;
      const inProject = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', { projectId: project.id })).json(),
      ).conversation;
      await api('POST', `/api/v1/conversations/${inbox.id}/messages`, { content: 'bump' });

      const all = listConversationsResponseSchema.parse(
        (await api('GET', '/api/v1/conversations')).json(),
      );
      expect(all.conversations.map((c) => c.id)).toEqual([inbox.id, inProject.id]);

      const onlyInbox = listConversationsResponseSchema.parse(
        (await api('GET', '/api/v1/conversations?inbox=true')).json(),
      );
      expect(onlyInbox.conversations.map((c) => c.id)).toEqual([inbox.id]);

      const byProject = listConversationsResponseSchema.parse(
        (await api('GET', `/api/v1/conversations?projectId=${project.id}`)).json(),
      );
      expect(byProject.conversations.map((c) => c.id)).toEqual([inProject.id]);

      const projects = listProjectsResponseSchema.parse(
        (await api('GET', '/api/v1/projects')).json(),
      );
      expect(projects.projects[0]?.conversationCount).toBe(1);
    });

    it('moves a conversation between inbox, project and workstream', async () => {
      const project = await createProject();
      const ws = (
        await api('POST', `/api/v1/projects/${project.id}/workstreams`, { name: 'Backend' })
      ).json<{ workstream: { id: string } }>().workstream;
      const { conversation } = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', {})).json(),
      );
      const url = `/api/v1/conversations/${conversation.id}`;

      const moved = conversationResponseSchema.parse(
        (await api('PATCH', url, { projectId: project.id, workstreamId: ws.id })).json(),
      ).conversation;
      expect(moved).toMatchObject({ projectId: project.id, workstreamId: ws.id });

      const back = conversationResponseSchema.parse(
        (await api('PATCH', url, { projectId: null })).json(),
      ).conversation;
      expect(back).toMatchObject({ projectId: null, workstreamId: null });
    });

    it('rejects a workstream from another project, or without a project', async () => {
      const a = await createProject('A');
      const b = await createProject('B');
      const wsB = (
        await api('POST', `/api/v1/projects/${b.id}/workstreams`, { name: 'Design' })
      ).json<{ workstream: { id: string } }>().workstream;
      const wrong = await api('POST', '/api/v1/conversations', {
        projectId: a.id,
        workstreamId: wsB.id,
      });
      expect(wrong.statusCode).toBe(400);
      const orphan = await api('POST', '/api/v1/conversations', { workstreamId: wsB.id });
      expect(orphan.statusCode).toBe(400);
    });

    it('refuses new conversations in archived projects and messages in archived conversations', async () => {
      const project = await createProject();
      await api('PATCH', `/api/v1/projects/${project.id}`, { archived: true });
      const res = await api('POST', '/api/v1/conversations', { projectId: project.id });
      expect(res.statusCode).toBe(409);

      const { conversation } = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', {})).json(),
      );
      await api('PATCH', `/api/v1/conversations/${conversation.id}`, { archived: true });
      const msg = await api('POST', `/api/v1/conversations/${conversation.id}/messages`, {
        content: 'hello',
      });
      expect(msg.statusCode).toBe(409);
      const archived = listConversationsResponseSchema.parse(
        (await api('GET', '/api/v1/conversations?archived=true')).json(),
      );
      expect(archived.conversations).toHaveLength(1);
    });

    it("hides other users' conversations and blocks assigning to their projects", async () => {
      const project = await createProject();
      const { conversation } = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', {})).json(),
      );
      const other = await otherUserHeaders();
      const url = `/api/v1/conversations/${conversation.id}`;
      expect((await api('GET', url, undefined, other)).statusCode).toBe(404);
      expect((await api('POST', `${url}/messages`, { content: 'hi' }, other)).statusCode).toBe(404);
      const steal = await api('POST', '/api/v1/conversations', { projectId: project.id }, other);
      expect(steal.statusCode).toBe(404);
    });

    it('rejects empty messages', async () => {
      const { conversation } = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', {})).json(),
      );
      const res = await api('POST', `/api/v1/conversations/${conversation.id}/messages`, {
        content: '   ',
      });
      expect(res.statusCode).toBe(400);
    });
  });
});
