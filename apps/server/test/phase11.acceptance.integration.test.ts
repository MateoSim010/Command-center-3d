import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, startMockAnthropic } from '@acc/ai/testing';
import {
  type Agent,
  listAgentsResponseSchema,
  listNotificationsResponseSchema,
  listPushSubscriptionsResponseSchema,
  listTasksResponseSchema,
  type PushPayload,
  taskResponseSchema,
} from '@acc/contracts';
import { schema } from '@acc/db';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NotificationService } from '../src/modules/notifications/service.js';
import { localParts } from '../src/time.js';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';
import { decryptOnDevice, fakeDevice } from './push-device.js';

/**
 * Phase 11 · M66: the test round. Alerts on the way to real devices when things go wrong (no
 * connection, a restart, the longest texts), buttons pressed twice, and another user's devices,
 * alerts and quiet hours kept apart. Mock Claude and a stand-in push service.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let ownerId: string;
let notifications: NotificationService;
let devices: Record<string, ReturnType<typeof fakeDevice>>;
let sent: { to: string; size: number; payload: PushPayload }[];
/** This computer has no internet: nothing answers. */
let offline: boolean;

const fakeFetch: typeof fetch = (input, init) => {
  if (offline) return Promise.reject(new TypeError('fetch failed'));
  const to = (input as string).split('/').at(-1)!;
  const body = Buffer.from(init?.body as Uint8Array);
  sent.push({
    to,
    size: body.length,
    payload: JSON.parse(decryptOnDevice(body, devices[to]!)) as PushPayload,
  });
  return Promise.resolve(new Response(null, { status: 201 }));
};

describe.skipIf(!TEST_DATABASE_URL)('Phase 11 acceptance (integration, mock Claude)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  async function start() {
    app = await buildTestApp(
      database.db,
      {},
      {
        adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })],
        push: { fetch: fakeFetch, allowEndpoint: (e) => e.startsWith('https://push.test/') },
        onNotifications: (n) => (notifications = n),
      },
    );
  }
  beforeEach(async () => {
    await database.reset();
    sent = [];
    devices = {};
    offline = false;
    mock = await startMockAnthropic({ turn: () => ({ text: 'All done.' }) });
    await start();
    auth = await signedIn(app);
    ownerId = (await database.db.select({ id: schema.users.id }).from(schema.users))[0]!.id;
  });
  afterEach(async () => {
    await app.close();
    await mock.close();
  });

  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    headers = auth,
  ) => app.inject({ method, url, headers, ...(payload && { payload }) });
  async function subscribe(name: string) {
    devices[name] = fakeDevice();
    const res = await call('POST', '/api/v1/push/subscriptions', {
      endpoint: `https://push.test/${name}`,
      keys: devices[name].keys,
      lang: 'en',
    });
    expect(res.statusCode, res.body).toBe(201);
  }
  const subscriptions = async () =>
    listPushSubscriptionsResponseSchema.parse(
      (await call('GET', '/api/v1/push/subscriptions')).json(),
    ).subscriptions;
  const inbox = async () =>
    listNotificationsResponseSchema.parse((await call('GET', '/api/v1/notifications')).json())
      .notifications;
  async function until(done: () => Promise<boolean> | boolean) {
    for (let i = 0; i < 400; i++) {
      if (await done()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('never got there');
  }
  const settle = () => new Promise((r) => setTimeout(r, 100));
  const later = (ms: number) => new Date(Date.now() + ms);
  const clock = (offset: number) => localParts(later(offset), 'UTC').time;
  const quietNow = () =>
    call('PATCH', '/api/v1/notifications/quiet', {
      from: clock(-HOUR),
      until: clock(HOUR),
      timeZone: 'UTC',
    });

  it('without a connection no device is lost, and the alerts come when it is back', async () => {
    await subscribe('phone');
    offline = true;
    for (let i = 1; i <= 7; i++) {
      await notifications.notify(ownerId, {
        kind: 'task_failed',
        title: `Task ${i}`,
        priority: 'urgent',
      });
    }
    await until(async () => (await inbox()).filter((n) => n.held).length === 7);
    // More failures than the limit for a device that refuses: it is still there, not blamed.
    expect(await subscriptions()).toMatchObject([{ failures: 0 }]);
    expect((await call('POST', '/api/v1/push/test', {})).json()).toEqual({ sent: 0, failed: 1 });

    offline = false;
    expect(await notifications.runWaiting(later(2 * MINUTE))).toBe(1);
    await until(() => sent.length === 1);
    expect(sent[0]?.payload).toMatchObject({ kind: 'bundle', bundle: { count: 7 } });
    expect((await inbox()).some((n) => n.held)).toBe(false);
  });

  it('an urgent alert that met no connection still comes in quiet hours', async () => {
    await subscribe('phone');
    await quietNow();
    offline = true;
    await notifications.notify(ownerId, {
      kind: 'task_failed',
      title: 'Server down',
      priority: 'urgent',
    });
    await notifications.notify(ownerId, { kind: 'task_failed', title: 'Can wait' });
    await until(async () => (await inbox()).every((n) => n.held));
    offline = false;
    expect(await notifications.runWaiting()).toBe(1);
    await until(() => sent.length === 1);
    expect(sent[0]?.payload.title).toBe('Server down');
    await notifications.runWaiting();
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('what waits for the morning survives a restart and reaches every device once', async () => {
    await subscribe('phone');
    await subscribe('pc');
    await quietNow();
    await notifications.notify(ownerId, { kind: 'task_failed', title: 'One' });
    await notifications.notify(ownerId, { kind: 'approval_needed', title: 'Two', body: 'plan' });
    await app.close();
    await start();
    expect(await notifications.runWaiting(later(2 * HOUR))).toBe(1);
    // Looks at the same moment, as two server processes would.
    await Promise.all([1, 2, 3].map(() => notifications.runWaiting(later(2 * HOUR))));
    await until(() => sent.length >= 2);
    await settle();
    expect(sent.map((s) => [s.to, s.payload.bundle?.count]).sort()).toEqual([
      ['pc', 2],
      ['phone', 2],
    ]);
  });

  it('the longest texts still fit in one message (4096 bytes)', async () => {
    await subscribe('phone');
    const texts = ['日'.repeat(200), '"\\'.repeat(100), '\u0001'.repeat(200), '🎉'.repeat(100)];
    for (const title of texts) {
      await notifications.notify(ownerId, {
        kind: 'task_failed',
        title,
        body: title.repeat(3),
        priority: 'urgent',
      });
    }
    await until(() => sent.length === texts.length);
    for (const title of texts) {
      await notifications.notify(ownerId, { kind: 'task_failed', title: `${title}!`, now: false });
    }
    await notifications.runWaiting(later(2 * MINUTE));
    await until(() => sent.reduce((n, s) => n + (s.payload.bundle?.count ?? 1), 0) === 8);
    for (const s of sent) expect(s.size).toBeLessThanOrEqual(4096);
  });

  it('"try again" pressed on two devices, or twice, starts one new task', async () => {
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    const projectId = (await call('POST', '/api/v1/projects', { name: 'Rondo' })).json<{
      project: { id: string };
    }>().project.id;
    const agent = listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'researcher') as Agent;
    mock.options.failWith = { status: 400, type: 'invalid_request_error', message: 'Bad' };
    const { task } = taskResponseSchema.parse(
      (
        await call('POST', '/api/v1/tasks', {
          projectId,
          agentId: agent.id,
          description: 'Check the invoices',
        })
      ).json(),
    );
    await until(async () => (await inbox()).length === 1);
    mock.options.failWith = undefined;
    const press = () =>
      call('POST', `/api/v1/notifications/${id}/act`, { action: 'retry' }).then(
        (r) => r.statusCode,
      );
    const id = (await inbox())[0]!.id;
    const codes = await Promise.all([press(), press(), press()]);
    expect(codes.sort()).toEqual([200, 409, 409]);
    expect(await press()).toBe(409);
    const tasks = listTasksResponseSchema.parse((await call('GET', '/api/v1/tasks')).json()).tasks;
    expect(tasks.filter((t) => t.id !== task.id)).toHaveLength(1);
    await until(async () =>
      listTasksResponseSchema
        .parse((await call('GET', '/api/v1/tasks')).json())
        .tasks.some((t) => t.status === 'completed'),
    );
  }, 20_000);

  it('keeps another user apart: devices, alerts, buttons, quiet hours and briefing', async () => {
    await subscribe('phone');
    const [stranger] = await database.db
      .insert(schema.users)
      .values({ email: 'other@example.com', passwordHash: 'x', displayName: 'Other' })
      .returning();
    const theirs = stranger!.id;
    devices.theirs = fakeDevice();
    const [device] = await database.db
      .insert(schema.pushSubscriptions)
      .values({
        ownerId: theirs,
        endpoint: 'https://push.test/theirs',
        p256dh: devices.theirs.keys.p256dh,
        auth: devices.theirs.keys.auth,
        label: 'Their phone',
        lang: 'en',
      })
      .returning();
    await quietNow();
    // It is quiet for the owner, not for them; each alert goes to its own devices.
    await notifications.notify(theirs, { kind: 'task_failed', title: 'Theirs' });
    await notifications.notify(ownerId, { kind: 'task_failed', title: 'Mine' });
    await until(() => sent.length === 1);
    await settle();
    expect(sent.map((s) => [s.to, s.payload.title])).toEqual([['theirs', 'Theirs']]);

    const [alert] = await database.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.ownerId, theirs));
    expect(
      (await call('POST', `/api/v1/notifications/${alert!.id}/act`, { action: 'retry' }))
        .statusCode,
    ).toBe(404);
    expect((await call('DELETE', `/api/v1/push/subscriptions/${device!.id}`)).statusCode).toBe(404);
    expect((await call('POST', '/api/v1/push/test', { id: device!.id })).statusCode).toBe(404);
    expect((await subscriptions()).map((d) => d.label)).not.toContain('Their phone');
    // What comes back never holds a device's address or keys, only which service it is.
    const listed = (await call('GET', '/api/v1/push/subscriptions')).body;
    expect(listed).not.toContain('https://push.test/');
    expect(listed).not.toContain(devices.phone!.keys.auth);
    expect((await call('GET', '/api/v1/audit-events')).body).not.toContain('https://push.test/');
  });

  it('every route of this phase needs a session, and a change also the app’s header', async () => {
    for (const url of [
      '/api/v1/push/key',
      '/api/v1/push/subscriptions',
      '/api/v1/notifications/quiet',
      '/api/v1/briefing/daily',
    ]) {
      expect((await call('GET', url, undefined, {})).statusCode, url).toBe(401);
    }
    const id = crypto.randomUUID();
    const writes: [Parameters<typeof call>[0], string, object?][] = [
      ['POST', '/api/v1/push/subscriptions', { endpoint: 'https://push.test/x' }],
      ['DELETE', `/api/v1/push/subscriptions/${id}`],
      ['POST', '/api/v1/push/test', {}],
      ['POST', `/api/v1/notifications/${id}/act`, { action: 'approve' }],
      ['PATCH', '/api/v1/notifications/quiet', { from: '22:00' }],
      ['PATCH', '/api/v1/briefing/daily', { time: '07:30' }],
    ];
    const cookieOnly = { cookie: auth.cookie ?? '' };
    for (const [method, url, body] of writes) {
      expect((await call(method, url, body, cookieOnly)).statusCode, url).toBe(403);
      expect((await call(method, url, body, csrf)).statusCode, url).toBe(401);
    }
    expect((await call('GET', '/api/v1/notifications/quiet')).json()).toMatchObject({
      quiet: { from: null },
    });
    expect((await call('GET', '/api/v1/briefing/daily')).json()).toMatchObject({
      daily: { time: null },
    });
  });
});
