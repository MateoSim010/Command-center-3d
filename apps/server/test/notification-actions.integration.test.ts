import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, type MockTurn, startMockAnthropic } from '@acc/ai/testing';
import {
  type Agent,
  listAgentsResponseSchema,
  listNotificationsResponseSchema,
  type Notification,
  type PushPayload,
  type TaskStatus,
  taskDetailResponseSchema,
  taskResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';
import { decryptOnDevice, fakeDevice } from './push-device.js';

/**
 * Phase 11 · M63: acting from a notification. A plan that waits can be approved or declined,
 * a failed task started again, straight from its notification; the server checks again that it
 * still fits, and the buttons go with the push message.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;
let researcher: Agent;
let planner: () => MockTurn;
let pushed: Buffer[];

describe.skipIf(!TEST_DATABASE_URL)('acting from a notification (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    pushed = [];
    planner = () => ({ text: 'No plan.' });
    mock = await startMockAnthropic({
      turn: (body) =>
        body.tools?.some((t) => t.name === 'propose_plan') ? planner() : { text: 'All done.' },
    });
    app = await buildTestApp(
      database.db,
      {},
      {
        adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })],
        push: {
          fetch: (_input, init) => {
            pushed.push(Buffer.from(init?.body as Uint8Array));
            return Promise.resolve(new Response(null, { status: 201 }));
          },
          allowEndpoint: (e) => e.startsWith('https://push.test/'),
        },
      },
    );
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    await call('PATCH', '/api/v1/settings', { autoStartPlans: false });
    projectId = (await call('POST', '/api/v1/projects', { name: 'Rondo' })).json<{
      project: { id: string };
    }>().project.id;
    researcher = listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'researcher') as Agent;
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
  });
  afterEach(async () => {
    await app.close();
    await mock.close();
  });

  function call(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
    headers = auth,
  ) {
    return app.inject({
      method,
      url,
      headers,
      ...(payload !== undefined && { payload: payload as object }),
    });
  }
  async function until<T>(get: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
    for (let i = 0; i < 400; i++) {
      const v = await get();
      if (done(v)) return v;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`never got there: ${JSON.stringify(await get())}`);
  }
  const status = async (id: string): Promise<TaskStatus> =>
    taskDetailResponseSchema.parse((await call('GET', `/api/v1/tasks/${id}`)).json()).task.status;
  const reach = (id: string, s: TaskStatus) =>
    until(
      () => status(id),
      (v) => v === s,
    );
  async function createTask(body: object) {
    const res = await call('POST', '/api/v1/tasks', { projectId, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return taskResponseSchema.parse(res.json()).task;
  }
  async function notificationFor(kind: string, title: string): Promise<Notification> {
    const box = await until(
      async () =>
        listNotificationsResponseSchema.parse((await call('GET', '/api/v1/notifications')).json()),
      (b) => b.notifications.some((n) => n.kind === kind && n.title === title),
    );
    return box.notifications.find((n) => n.kind === kind && n.title === title) as Notification;
  }
  const act = (id: string, action: string, headers = auth) =>
    call('POST', `/api/v1/notifications/${id}/act`, { action }, headers);

  it('approves a waiting plan from its notification, once; the buttons go with the push', async () => {
    const device = fakeDevice();
    await call('POST', '/api/v1/push/subscriptions', {
      endpoint: 'https://push.test/phone',
      keys: device.keys,
      lang: 'nl',
    });
    const plan = await createTask({ description: 'Prepare the launch' });
    await reach(plan.id, 'waiting_for_approval');
    const n = await notificationFor('approval_needed', 'Prepare the launch');
    expect(n.actions).toEqual(['approve', 'decline']);
    await until(
      () => Promise.resolve(pushed.length),
      (c) => c === 1,
    );
    expect(JSON.parse(decryptOnDevice(pushed[0] as Buffer, device)) as PushPayload).toMatchObject({
      id: n.id,
      kind: 'approval_needed',
      actions: ['approve', 'decline'],
    });

    // A button for another kind does nothing.
    expect((await act(n.id, 'retry')).statusCode).toBe(409);
    // Without the app's request header (CSRF), nothing happens either.
    const cookieOnly = Object.fromEntries(
      Object.entries(auth).filter(([k]) => k !== 'x-acc-request'),
    );
    expect((await act(n.id, 'approve', cookieOnly)).statusCode).toBe(403);
    expect((await act(n.id, 'approve', { 'x-acc-request': '1' })).statusCode).toBe(401);
    expect(await status(plan.id)).toBe('waiting_for_approval');

    const res = await act(n.id, 'approve');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ action: 'approve', taskId: plan.id });
    await reach(plan.id, 'completed');
    const after = await notificationFor('approval_needed', 'Prepare the launch');
    expect(after).toMatchObject({ read: true, actions: [] });
    // Pressed twice (two devices): the second finds nothing left to do.
    const again = await act(n.id, 'approve');
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { code: 'action_not_available' } });

    expect((await call('GET', '/api/v1/audit-events')).body).toContain('notification.act');
  }, 20_000);

  it('declines a waiting plan from its notification', async () => {
    const plan = await createTask({ description: 'Rewrite the site' });
    await reach(plan.id, 'waiting_for_approval');
    const n = await notificationFor('approval_needed', 'Rewrite the site');
    expect((await act(n.id, 'decline')).json()).toEqual({ action: 'decline', taskId: plan.id });
    await reach(plan.id, 'cancelled');
    // Dealt with in the app first: the button no longer fits.
    const other = await createTask({ description: 'Second plan' });
    await reach(other.id, 'waiting_for_approval');
    const m = await notificationFor('approval_needed', 'Second plan');
    await call('POST', `/api/v1/tasks/${other.id}/cancel`);
    await reach(other.id, 'cancelled');
    expect((await act(m.id, 'approve')).statusCode).toBe(409);
  }, 20_000);

  it('starts a failed task again from its notification', async () => {
    mock.options.failWith = { status: 400, type: 'invalid_request_error', message: 'Bad input' };
    const broken = await createTask({ description: 'Check the invoices', agentId: researcher.id });
    await reach(broken.id, 'failed');
    const n = await notificationFor('task_failed', 'Check the invoices');
    expect(n.actions).toEqual(['retry']);
    expect((await act(n.id, 'approve')).statusCode).toBe(409);

    mock.options.failWith = undefined;
    const res = await act(n.id, 'retry');
    expect(res.statusCode, res.body).toBe(200);
    const { taskId } = res.json<{ taskId: string }>();
    expect(taskId).not.toBe(broken.id);
    await reach(taskId, 'completed');
    expect((await notificationFor('task_failed', 'Check the invoices')).read).toBe(true);
    // Only for the owner, and only for a notification that exists.
    expect((await act(crypto.randomUUID(), 'retry')).statusCode).toBe(404);
    expect((await act(n.id, 'explode')).statusCode).toBe(400);
  }, 20_000);
});
