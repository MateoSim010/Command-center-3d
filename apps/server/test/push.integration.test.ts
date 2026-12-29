import { createPublicKey, verify } from 'node:crypto';
import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, startMockAnthropic } from '@acc/ai/testing';
import {
  type Agent,
  listAgentsResponseSchema,
  listPushSubscriptionsResponseSchema,
  type PushPayload,
  pushKeyResponseSchema,
  pushSubscriptionResponseSchema,
  taskDetailResponseSchema,
  taskResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PUSH_CONTACT } from '../src/modules/push/service.js';
import { b64url, fromB64url } from '../src/modules/push/webpush.js';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';
import { decryptOnDevice, fakeDevice } from './push-device.js';

/**
 * Phase 11 · M62: Web Push. A device subscribes; alerts from the inbox reach it encrypted, signed
 * with the server's VAPID key; an address the push service no longer knows is removed.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;

interface Sent {
  endpoint: string;
  headers: Record<string, string>;
  body: Buffer;
}
let sent: Sent[];
/** The status the stand-in push service answers with, per endpoint. */
let answer: (endpoint: string) => number;

const fakeFetch: typeof fetch = (input, init) => {
  const endpoint = input as string;
  sent.push({
    endpoint,
    headers: init?.headers as Record<string, string>,
    body: Buffer.from(init?.body as Uint8Array),
  });
  return Promise.resolve(new Response(null, { status: answer(endpoint) }));
};

describe.skipIf(!TEST_DATABASE_URL)('web push (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    sent = [];
    answer = () => 201;
    mock = await startMockAnthropic({ turn: () => ({ text: 'All done.' }) });
    app = await buildTestApp(
      database.db,
      {},
      {
        adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })],
        push: {
          fetch: fakeFetch,
          allowEndpoint: (e) => e.startsWith('https://push.test/'),
        },
      },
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
  async function subscribe(name: string, lang: 'en' | 'nl' = 'en') {
    const device = fakeDevice();
    const res = await call('POST', '/api/v1/push/subscriptions', {
      endpoint: `https://push.test/${name}`,
      keys: device.keys,
      label: `Chrome on ${name}`,
      lang,
    });
    expect(res.statusCode, res.body).toBe(201);
    return { device, id: pushSubscriptionResponseSchema.parse(res.json()).subscription.id };
  }
  const devices = async () =>
    listPushSubscriptionsResponseSchema.parse(
      (await call('GET', '/api/v1/push/subscriptions')).json<unknown>(),
    ).subscriptions;
  async function until(done: () => Promise<boolean> | boolean) {
    for (let i = 0; i < 400; i++) {
      if (await done()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('never got there');
  }

  it('a test message arrives encrypted, in the device language, signed by the server', async () => {
    const key = pushKeyResponseSchema.parse((await call('GET', '/api/v1/push/key')).json());
    // The key stays the same: browsers subscribed with it would otherwise stop getting messages.
    expect((await call('GET', '/api/v1/push/key')).json()).toEqual(key);

    const { device, id } = await subscribe('laptop', 'nl');
    expect(await devices()).toMatchObject([
      { id, label: 'Chrome on laptop', service: 'push.test', lang: 'nl', lastSentAt: null },
    ]);

    const res = await call('POST', '/api/v1/push/test', {});
    expect(res.json()).toEqual({ sent: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    const [msg] = sent as [Sent];
    expect(msg.endpoint).toBe('https://push.test/laptop');
    expect(msg.headers).toMatchObject({
      'content-encoding': 'aes128gcm',
      ttl: '86400',
      urgency: 'normal',
    });
    const payload = JSON.parse(decryptOnDevice(msg.body, device)) as PushPayload;
    expect(payload).toMatchObject({ kind: 'test', lang: 'nl', link: '/notifications' });

    // VAPID: the token is for this push service and signed with the key the browser was given.
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(msg.headers.authorization ?? '');
    expect(match?.[2]).toBe(key.publicKey);
    const [header, claims, signature] = (match?.[1] ?? '').split('.') as [string, string, string];
    expect(JSON.parse(fromB64url(claims).toString())).toMatchObject({
      aud: 'https://push.test',
      sub: PUSH_CONTACT,
    });
    const point = fromB64url(key.publicKey);
    const publicKey = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: b64url(point.subarray(1, 33)),
        y: b64url(point.subarray(33)),
      },
      format: 'jwk',
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        fromB64url(signature),
      ),
    ).toBe(true);
    expect((await devices())[0]?.lastSentAt).not.toBeNull();
  });

  it('an alert goes to every device; inbox-only kinds stay in the inbox', async () => {
    const phone = await subscribe('phone');
    const pc = await subscribe('pc');
    const researcher = listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'researcher') as Agent;
    const create = async (body: object) => {
      const res = await call('POST', '/api/v1/tasks', {
        projectId,
        agentId: researcher.id,
        ...body,
      });
      expect(res.statusCode, res.body).toBe(201);
      return taskResponseSchema.parse(res.json()).task;
    };
    const status = async (id: string) =>
      taskDetailResponseSchema.parse((await call('GET', `/api/v1/tasks/${id}`)).json()).task.status;

    // Done: "inbox only" by default, so nothing is sent.
    const done = await create({ description: 'Sum up the notes' });
    await until(async () => (await status(done.id)) === 'completed');
    // Failed: an alert, urgent, to both devices.
    mock.options.failWith = { status: 400, type: 'invalid_request_error', message: 'Bad input' };
    const broken = await create({ description: 'Check the invoices', priority: 'urgent' });
    await until(async () => (await status(broken.id)) === 'failed');
    await until(() => sent.length === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toHaveLength(2);
    expect(sent.map((s) => s.endpoint).sort()).toEqual([
      'https://push.test/pc',
      'https://push.test/phone',
    ]);
    for (const msg of sent) {
      expect(msg.headers.urgency).toBe('high');
      const device = msg.endpoint.endsWith('phone') ? phone.device : pc.device;
      expect(JSON.parse(decryptOnDevice(msg.body, device))).toMatchObject({
        kind: 'task_failed',
        title: 'Check the invoices',
        link: `/activity/tasks/${broken.id}`,
      });
    }
  }, 20_000);

  it('removes a device the push service no longer knows, or that keeps failing', async () => {
    const gone = await subscribe('gone');
    const flaky = await subscribe('flaky');
    answer = (e) => (e.endsWith('gone') ? 410 : 500);
    expect((await call('POST', '/api/v1/push/test', {})).json()).toEqual({ sent: 0, failed: 2 });
    let list = await devices();
    expect(list.map((d) => d.id)).toEqual([flaky.id]);
    expect(list[0]?.failures).toBe(1);
    for (let i = 0; i < 4; i++) await call('POST', '/api/v1/push/test', { id: flaky.id });
    list = await devices();
    expect(list).toEqual([]);
    expect(gone.id).toBeTruthy();
  });

  it('refuses unknown services and bad keys; only the owner sees and removes devices', async () => {
    const device = fakeDevice();
    const bad = async (body: object) =>
      (await call('POST', '/api/v1/push/subscriptions', body)).json<{ error: { code: string } }>()
        .error.code;
    expect(await bad({ endpoint: 'https://evil.test/x', keys: device.keys })).toBe(
      'push_service_unknown',
    );
    expect(
      await bad({
        endpoint: 'https://push.test/x',
        keys: { p256dh: device.keys.p256dh, auth: b64url(Buffer.alloc(3)) },
      }),
    ).toBe('push_keys_invalid');

    const { id } = await subscribe('mine');
    // The same browser subscribing again replaces its entry.
    const again = await call('POST', '/api/v1/push/subscriptions', {
      endpoint: 'https://push.test/mine',
      keys: fakeDevice().keys,
      lang: 'nl',
    });
    expect(pushSubscriptionResponseSchema.parse(again.json()).subscription.id).toBe(id);
    expect(await devices()).toHaveLength(1);

    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/push/subscriptions' })).statusCode,
    ).toBe(401);
    expect(
      (await call('DELETE', `/api/v1/push/subscriptions/${crypto.randomUUID()}`)).statusCode,
    ).toBe(404);
    expect((await call('POST', '/api/v1/push/test', { id: crypto.randomUUID() })).statusCode).toBe(
      404,
    );
    expect((await call('DELETE', `/api/v1/push/subscriptions/${id}`)).statusCode).toBe(204);
    expect(await devices()).toEqual([]);
  });
});
