import type { AddressInfo } from 'node:net';
import { createAnthropicAdapter } from '@acc/ai';
import { startMockAnthropic } from '@acc/ai/testing';
import type { ApiToken } from '@acc/contracts';
import { schema } from '@acc/db';
import { AccApiError, createAccClient } from '@acc/sdk';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 6 · M40: personal access tokens and the typed client. */

type Failure = { error: { code: string } };

const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let base: string;

const make = async (body: Record<string, unknown>) =>
  (await app.inject({ method: 'POST', url: '/api/v1/tokens', headers: auth, payload: body })).json<{
    token: ApiToken;
    secret: string;
  }>();
const bearer = (secret: string) => ({ authorization: `Bearer ${secret}`, 'x-acc-request': '1' });

describe.skipIf(!TEST_DATABASE_URL)('API tokens (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    auth = await signedIn(app);
  });
  afterEach(() => app.close());

  it('creates a token shown once, stores only its hash, and lists it without the secret', async () => {
    const { token, secret } = await make({ name: 'Script', scope: 'read' });
    expect(secret).toMatch(/^acc_pat_[A-Za-z0-9_-]{43}$/);
    expect(token).toMatchObject({ name: 'Script', scope: 'read', lastUsedAt: null });
    expect(token.hint).toBe(secret.slice(0, 12));
    // 90 days by default.
    expect(Date.parse(token.expiresAt!) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    const [row] = await database.db.select().from(schema.apiTokens);
    expect(row!.tokenHash).not.toContain(secret.slice(8));
    const list = await app.inject({ method: 'GET', url: '/api/v1/tokens', headers: auth });
    expect(JSON.stringify(list.json())).not.toContain(secret);
  });

  it('a read token reads, cannot change, and never reaches tokens, keys or backups', async () => {
    const { secret } = await make({ name: 'Reader', scope: 'read' });
    const get = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: bearer(secret),
    });
    expect(get.statusCode).toBe(200);
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: bearer(secret),
      payload: { name: 'Nope' },
    });
    expect(post.json<Failure>().error.code).toBe('token_scope');
    for (const url of [
      '/api/v1/tokens',
      '/api/v1/auth/me',
      '/api/v1/backups',
      '/api/v1/providers',
    ]) {
      const res = await app.inject({ method: 'GET', url, headers: bearer(secret) });
      expect(res.json<Failure>().error.code, url).toBe('token_forbidden');
    }
    // Last use is noted.
    const [row] = await database.db.select().from(schema.apiTokens);
    expect(row!.lastUsedAt).not.toBeNull();
  });

  it('unknown, expired and removed tokens are refused; webhooks keep their own bearer', async () => {
    const bad = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: bearer('acc_pat_not-a-real-token'),
    });
    expect(bad.json<Failure>().error.code).toBe('invalid_token');

    const { token, secret } = await make({ name: 'Old', scope: 'write' });
    await database.db
      .update(schema.apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.apiTokens.id, token.id));
    const expired = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: bearer(secret),
    });
    expect(expired.statusCode).toBe(401);

    const fresh = await make({ name: 'Fresh', scope: 'write', expiresInDays: null });
    expect(fresh.token.expiresAt).toBeNull();
    await app.inject({ method: 'DELETE', url: `/api/v1/tokens/${fresh.token.id}`, headers: auth });
    const removed = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: bearer(fresh.secret),
    });
    expect(removed.statusCode).toBe(401);

    // A webhook's own bearer token is not taken for a personal token.
    const hook = await app.inject({
      method: 'POST',
      url: '/api/v1/hooks/workflows/00000000-0000-4000-8000-000000000000',
      headers: { authorization: 'Bearer whk_something' },
      payload: {},
    });
    expect(hook.json<Failure>().error.code).not.toBe('invalid_token');

    const { events } = (
      await app.inject({ method: 'GET', url: '/api/v1/audit-events', headers: auth })
    ).json<{ events: { action: string }[] }>();
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining(['token.create', 'token.delete']),
    );
  });

  it('the typed client works with a write token', async () => {
    const { secret } = await make({ name: 'SDK', scope: 'write' });
    const acc = createAccClient({ baseUrl: `${base}/`, token: secret });
    expect((await acc.health()).status).toBe('ok');
    const project = await acc.projects.create({ name: 'From the SDK' });
    expect(project.name).toBe('From the SDK');
    expect((await acc.projects.list()).map((p) => p.name)).toContain('From the SDK');
    expect(await acc.decisions.list(project.id)).toEqual([]);
    expect((await acc.agents.list()).length).toBeGreaterThan(0);
    expect((await acc.system.health()).checks.length).toBe(8);
    await expect(acc.projects.get('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    const reader = createAccClient({ baseUrl: base, token: (await make({ name: 'R' })).secret });
    await expect(reader.projects.create({ name: 'x' })).rejects.toBeInstanceOf(AccApiError);
    expect(() => createAccClient({ baseUrl: base, token: 'sk-wrong' })).toThrow(/acc_pat_/);
  });

  it('the typed client creates, lists and reads a task', async () => {
    const mock = await startMockAnthropic({ turn: () => ({ text: 'Done.' }) });
    await app.close();
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    try {
      await app.inject({
        method: 'PUT',
        url: '/api/v1/providers/anthropic/connection',
        headers: auth,
        payload: { apiKey: 'sk-ant-test-valid' },
      });
      const { secret } = await make({ name: 'Tasks', scope: 'write' });
      const acc = createAccClient({ baseUrl: base, token: secret });
      const project = await acc.projects.create({ name: 'Scripts' });
      const [agent] = await acc.agents.list();
      const task = await acc.tasks.create({
        projectId: project.id,
        agentId: agent!.id,
        title: 'From a script',
        description: 'Summarise the project',
      });
      expect(task).toMatchObject({ title: 'From a script', kind: 'run', projectId: project.id });
      await expect
        .poll(async () => (await acc.tasks.get(task.id)).task.status, { timeout: 10_000 })
        .toBe('completed');
      expect((await acc.tasks.get(task.id)).events.length).toBeGreaterThan(0);
      expect((await acc.tasks.list({ limit: 10 })).map((x) => x.id)).toEqual([task.id]);
      expect(await acc.tasks.list({ active: 'true' })).toEqual([]);
    } finally {
      await mock.close();
    }
  });
});
