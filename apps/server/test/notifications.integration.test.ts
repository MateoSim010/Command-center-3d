import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import {
  type Agent,
  listAgentsResponseSchema,
  listMemoriesResponseSchema,
  listNotificationsResponseSchema,
  NOTIFY_DEFAULTS,
  notifySettingsResponseSchema,
  type TaskDetail,
  taskDetailResponseSchema,
  taskResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 10 · M58: the notification inbox. Tasks that need the owner, fail or finish, and
 * proposals by agents, land in it with a priority; the owner's level per kind decides whether
 * they are stored and shown on devices; something dealt with elsewhere is marked read.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;
let planner: () => MockTurn;

const resultsOf = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  ).length;

describe.skipIf(!TEST_DATABASE_URL)('notifications (integration, mock Claude)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    planner = () => ({ text: 'No plan.' });
    mock = await startMockAnthropic({
      turn: (body) => {
        if (body.tools?.some((t) => t.name === 'propose_plan')) return planner();
        if (body.tools?.some((t) => t.name === 'propose_memory') && resultsOf(body) === 0) {
          return {
            toolUses: [
              { name: 'propose_memory', input: { text: 'The owner reads reports on Monday.' } },
            ],
          };
        }
        return { text: 'All done.' };
      },
    });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    projectId = (await call('POST', '/api/v1/projects', { name: 'Rondo' })).json<{
      project: { id: string };
    }>().project.id;
  });
  afterEach(async () => {
    await app.close();
    await mock.close();
  });

  function call(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: auth,
      ...(payload !== undefined && { payload: payload as object }),
    });
  }
  const byKey = async (key: string) =>
    listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === key) as Agent;
  const inbox = async (query = '') =>
    listNotificationsResponseSchema.parse(
      (await call('GET', `/api/v1/notifications${query}`)).json(),
    );
  async function until<T>(get: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
    for (let i = 0; i < 400; i++) {
      const v = await get();
      if (done(v)) return v;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`never got there: ${JSON.stringify(await get())}`);
  }
  const task = async (id: string) =>
    taskDetailResponseSchema.parse((await call('GET', `/api/v1/tasks/${id}`)).json());
  async function createTask(body: object) {
    const res = await call('POST', '/api/v1/tasks', { projectId, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return taskResponseSchema.parse(res.json()).task;
  }

  it('a finished and a failed task land in the inbox, with their priority', async () => {
    const researcher = await byKey('researcher');
    const done = await createTask({ description: 'Sum up the notes', agentId: researcher.id });
    await until(
      () => task(done.id),
      (d: TaskDetail) => d.task.status === 'completed',
    );
    let box = await until(inbox, (b) => b.notifications.length === 1);
    expect(box.notifications[0]).toMatchObject({
      kind: 'task_completed',
      priority: 'normal',
      title: 'Sum up the notes',
      body: 'All done.',
      link: `/activity/tasks/${done.id}`,
      alert: false,
      read: false,
    });

    // Not something that passes by itself: it fails at once, and that is worth an alert.
    mock.options.failWith = { status: 400, type: 'invalid_request_error', message: 'Bad input' };
    const broken = await createTask({
      description: 'Check the invoices',
      agentId: researcher.id,
      priority: 'urgent',
    });
    await until(
      () => task(broken.id),
      (d: TaskDetail) => d.task.status === 'failed',
    );
    box = await until(inbox, (b) => b.notifications.length === 2);
    expect(box.unread).toBe(2);
    expect(box.notifications[0]).toMatchObject({
      kind: 'task_failed',
      priority: 'urgent',
      title: 'Check the invoices',
      alert: true,
    });
    expect(box.notifications[0]?.body).toMatch(/could not process/);

    // Read, unread, all read, delete.
    const first = box.notifications[0]?.id ?? '';
    const read = await call('PATCH', `/api/v1/notifications/${first}`, { read: true });
    expect(read.json()).toMatchObject({ notification: { read: true } });
    expect((await inbox('?unread=true')).notifications).toHaveLength(1);
    await call('PATCH', `/api/v1/notifications/${first}`, { read: false });
    expect((await inbox()).unread).toBe(2);
    expect((await call('POST', '/api/v1/notifications/read-all')).json()).toEqual({ read: 2 });
    expect((await inbox()).unread).toBe(0);
    expect((await call('DELETE', `/api/v1/notifications/${first}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/v1/notifications/${first}`)).statusCode).toBe(404);
    expect((await inbox()).notifications).toHaveLength(1);
    // Two whole agent runs: slower on a busy CI machine than the default 5 seconds.
  }, 20_000);

  it('a plan that waits for approval asks once, and is read once dealt with', async () => {
    await call('PATCH', '/api/v1/settings', { autoStartPlans: false });
    const researcher = await byKey('researcher');
    planner = () => ({
      toolUses: [
        {
          name: 'propose_plan',
          input: {
            summary: 'Research.',
            steps: [
              { title: 'Research', agent_id: researcher.id, task: 'Find notes', depends_on: [] },
            ],
          },
        },
      ],
    });
    const plan = await createTask({ description: 'Prepare the launch' });
    await until(
      () => task(plan.id),
      (d: TaskDetail) => d.task.status === 'waiting_for_approval',
    );
    const box = await until(inbox, (b) => b.notifications.length === 1);
    expect(box.notifications[0]).toMatchObject({
      kind: 'approval_needed',
      priority: 'high',
      title: 'Prepare the launch',
      body: 'plan',
      alert: true,
      read: false,
    });

    await call('POST', `/api/v1/tasks/${plan.id}/cancel`);
    const after = await until(inbox, (b) => b.unread === 0);
    expect(after.notifications.map((n) => n.kind)).toEqual(['approval_needed']);
  });

  it('the owner chooses per kind; off stores nothing, and a wrong level is refused', async () => {
    const settings = notifySettingsResponseSchema.parse(
      (await call('GET', '/api/v1/notifications/settings')).json(),
    ).settings;
    expect(settings).toEqual(NOTIFY_DEFAULTS);

    const changed = notifySettingsResponseSchema.parse(
      (
        await call('PATCH', '/api/v1/notifications/settings', {
          task_completed: 'off',
          approval_needed: 'inbox',
        })
      ).json(),
    ).settings;
    expect(changed).toMatchObject({
      task_completed: 'off',
      approval_needed: 'inbox',
      task_failed: 'alert',
    });
    expect(
      (await call('PATCH', '/api/v1/notifications/settings', { task_failed: 'loud' })).statusCode,
    ).toBe(400);
    expect((await call('PATCH', '/api/v1/notifications/settings', {})).statusCode).toBe(400);

    const researcher = await byKey('researcher');
    const done = await createTask({ description: 'Quiet work', agentId: researcher.id });
    await until(
      () => task(done.id),
      (d: TaskDetail) => d.task.status === 'completed',
    );
    await new Promise((r) => setTimeout(r, 100));
    expect((await inbox()).notifications).toHaveLength(0);
  });

  it('an agent proposal lands in the inbox and is read once kept', async () => {
    const assistant = await byKey('assistant');
    const run = await createTask({ description: 'Look at my week', agentId: assistant.id });
    await until(
      () => task(run.id),
      (d: TaskDetail) => d.task.status === 'completed',
    );
    const box = await until(inbox, (b) =>
      b.notifications.some((n) => n.kind === 'memory_proposed'),
    );
    const proposal = box.notifications.find((n) => n.kind === 'memory_proposed');
    expect(proposal).toMatchObject({
      priority: 'low',
      title: 'The owner reads reports on Monday.',
      link: '/memory',
      read: false,
    });

    const [memory] = listMemoriesResponseSchema.parse(
      (await call('GET', '/api/v1/memories?status=proposed')).json(),
    ).memories;
    await call('PATCH', `/api/v1/memories/${memory?.id}`, { status: 'approved' });
    const after = await inbox();
    expect(after.notifications.find((n) => n.kind === 'memory_proposed')?.read).toBe(true);
  });
});
