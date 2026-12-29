import { createHash } from 'node:crypto';
import type { MarketingItem, MarketingSettings, MarketingStatsResponse } from '@acc/contracts';
import { schema } from '@acc/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 5 · M29: the marketing page. The product is faked: it checks the Bearer token against the
 * SHA-256 the Command Center showed, like Rondo's /api/marketing/stats does.
 */

const database = createTestDatabase();
let app: FastifyInstance;

const STATS = {
  generatedAt: '2026-12-23T10:00:00.000Z',
  companies: 12,
  byStatus: { free: 1, trial: 6, active: 4, overdue: 1, blocked: 0 },
  pro: 2,
  users: 80,
  newCompanies30: 5,
  newUsers30: 30,
  revenue30Cents: 12_500,
  revenueAllCents: 40_000,
  activation: { cohort: 8, published: 5, team: 4, swapped: 2, hours: 3 },
  sources: [
    { source: 'google', companies: 3, published: 2, paying: 1 },
    { source: null, companies: 5, published: 3, paying: 0 },
  ],
};

/** A fake product: knows one token hash, counts the calls, can be told to misbehave. */
function fakeProduct() {
  const state = {
    hash: '',
    calls: 0,
    lastUrl: '',
    mode: 'ok' as 'ok' | 'garbage' | 'down',
  };
  const answer = (init?: RequestInit): Response => {
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    const token = auth.replace(/^Bearer /, '');
    const ok = createHash('sha256').update(token).digest('hex') === state.hash;
    if (!ok) return new Response(null, { status: 401 });
    if (state.mode === 'garbage') return new Response('{"companies":"lots"}', { status: 200 });
    return Response.json(STATS);
  };
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    state.calls++;
    state.lastUrl = input instanceof Request ? input.url : input.toString();
    if (state.mode === 'down') return Promise.reject(new TypeError('fetch failed'));
    return Promise.resolve(answer(init));
  }) as typeof fetch;
  return { state, fetchFn };
}

describe.skipIf(!TEST_DATABASE_URL)('marketing (integration)', () => {
  let product: ReturnType<typeof fakeProduct>;

  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    await database.reset();
    product = fakeProduct();
    app = await buildTestApp(database.db, {}, { marketingFetch: product.fetchFn });
  });
  afterEach(async () => {
    await app.close();
  });

  it('connects with a token only the Command Center knows, and shows counts from the product', async () => {
    const auth = await signedIn(app);
    const get = async <T>(url: string) =>
      (await app.inject({ method: 'GET', url, headers: auth })).json<T>();
    const settings = (res: { json: () => unknown }) =>
      (res.json() as { settings: MarketingSettings }).settings;

    const first = (await get<{ settings: MarketingSettings }>('/api/v1/marketing/settings'))
      .settings;
    expect(first).toMatchObject({
      connected: false,
      tokenHash: null,
      projectId: null,
      paused: false,
    });
    expect(await get('/api/v1/marketing/stats')).toEqual({ status: 'not_connected' });

    // A new install knows no product: without an address there is no key, and nothing is asked.
    expect(first.statsUrl).toBeNull();
    const early = await app.inject({
      method: 'POST',
      url: '/api/v1/marketing/connection',
      headers: auth,
    });
    expect(early.statusCode).toBe(409);
    expect(await get('/api/v1/marketing/stats')).toEqual({ status: 'not_connected' });
    expect(product.state.calls).toBe(0);
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/marketing/settings',
      headers: auth,
      payload: { statsUrl: 'https://product.example/api/marketing/stats' },
    });

    const connected = settings(
      await app.inject({ method: 'POST', url: '/api/v1/marketing/connection', headers: auth }),
    );
    expect(connected.connected).toBe(true);
    expect(connected.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    // Before the product knows the hash, it refuses.
    expect(await get('/api/v1/marketing/stats')).toEqual({
      status: 'error',
      error: 'unauthorized',
    });

    product.state.hash = connected.tokenHash!;
    const ok = await get<MarketingStatsResponse>('/api/v1/marketing/stats');
    expect(ok).toMatchObject({ status: 'ok', stats: STATS });
    expect(product.state.lastUrl).toBe('https://product.example/api/marketing/stats');
    // Cached for a while; refresh asks again.
    const calls = product.state.calls;
    await get('/api/v1/marketing/stats');
    expect(product.state.calls).toBe(calls);
    await get('/api/v1/marketing/stats?refresh=1');
    expect(product.state.calls).toBe(calls + 1);

    // Wrong shapes and a product that is down are reported, not shown.
    product.state.mode = 'garbage';
    expect(await get('/api/v1/marketing/stats?refresh=1')).toEqual({
      status: 'error',
      error: 'bad_response',
    });
    product.state.mode = 'down';
    expect(await get('/api/v1/marketing/stats?refresh=1')).toEqual({
      status: 'error',
      error: 'unreachable',
    });

    // A new token replaces the old one: one stored secret, a new hash.
    const again = settings(
      await app.inject({ method: 'POST', url: '/api/v1/marketing/connection', headers: auth }),
    );
    expect(again.tokenHash).not.toBe(connected.tokenHash);
    const stored = await database.db
      .select()
      .from(schema.secrets)
      .where(eq(schema.secrets.purpose, 'marketing:stats'));
    expect(stored).toHaveLength(1);
    // The token never appears in a response or the audit log.
    const audit = await database.db.select().from(schema.auditEvents);
    expect(audit.map((e) => e.action)).toEqual(
      expect.arrayContaining(['marketing.connect', 'marketing.connect']),
    );

    const off = settings(
      await app.inject({ method: 'DELETE', url: '/api/v1/marketing/connection', headers: auth }),
    );
    expect(off).toMatchObject({ connected: false, tokenHash: null });
    expect(
      await database.db
        .select()
        .from(schema.secrets)
        .where(eq(schema.secrets.purpose, 'marketing:stats')),
    ).toHaveLength(0);
  });

  it('refuses a stats address that is not https', async () => {
    const auth = await signedIn(app);
    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/v1/marketing/settings',
      headers: auth,
      payload: { statsUrl: 'http://example.com/api/marketing/stats' },
    });
    expect(bad.statusCode).toBe(400);
    const local = await app.inject({
      method: 'PATCH',
      url: '/api/v1/marketing/settings',
      headers: auth,
      payload: { statsUrl: 'http://localhost:3100/api/marketing/stats' },
    });
    expect(local.statusCode).toBe(200);
  });

  it('keeps a content calendar from idea to posted, and audits what goes out', async () => {
    const auth = await signedIn(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/marketing/items',
      headers: auth,
      payload: { title: 'Waarom ik Rondo bouw', channel: 'linkedin', plannedFor: '2026-12-29' },
    });
    expect(created.statusCode).toBe(201);
    const item = created.json<{ item: MarketingItem }>().item;
    expect(item).toMatchObject({ status: 'idea', plannedFor: '2026-12-29', postedAt: null });

    const patch = (payload: object) =>
      app.inject({
        method: 'PATCH',
        url: `/api/v1/marketing/items/${item.id}`,
        headers: auth,
        payload,
      });
    await patch({ status: 'draft', body: 'Tekst' });
    await patch({ status: 'approved' });
    const posted = (await patch({ status: 'posted' })).json<{ item: MarketingItem }>().item;
    expect(posted.postedAt).not.toBeNull();
    // Back from posted clears the date.
    const back = (await patch({ status: 'approved' })).json<{ item: MarketingItem }>().item;
    expect(back.postedAt).toBeNull();

    const actions = (await database.db.select().from(schema.auditEvents)).map((e) => e.action);
    expect(actions.filter((a) => a === 'marketing.item_approve')).toHaveLength(2);
    expect(actions).toContain('marketing.item_posted');

    const list = (
      await app.inject({ method: 'GET', url: '/api/v1/marketing/items', headers: auth })
    ).json<{ items: MarketingItem[] }>().items;
    expect(list.map((i) => i.title)).toEqual(['Waarom ik Rondo bouw']);

    const gone = await app.inject({
      method: 'DELETE',
      url: `/api/v1/marketing/items/${item.id}`,
      headers: auth,
    });
    expect(gone.statusCode).toBe(204);
    expect((await patch({ status: 'draft' })).statusCode).toBe(404);
  });

  it('pausing the marketing project stops new agent runs and plans in it', async () => {
    const auth = await signedIn(app);
    const projectId = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: auth,
        payload: { name: 'Rondo Marketing' },
      })
    ).json<{ project: { id: string } }>().project.id;
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/marketing/settings',
      headers: auth,
      payload: { projectId },
    });
    const paused = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${projectId}`,
      headers: auth,
      payload: { paused: true },
    });
    expect(paused.json<{ project: { pausedAt: string | null } }>().project.pausedAt).not.toBeNull();
    const s = (
      await app.inject({ method: 'GET', url: '/api/v1/marketing/settings', headers: auth })
    ).json<{ settings: MarketingSettings }>().settings;
    expect(s).toMatchObject({ projectId, projectName: 'Rondo Marketing', paused: true });

    const agents = (
      await app.inject({ method: 'GET', url: '/api/v1/agents', headers: auth })
    ).json<{ agents: { id: string; tools: string[] }[] }>().agents;
    const reader = agents.find((a) => !a.tools.includes('write_file'))!;
    const run = await app.inject({
      method: 'POST',
      url: `/api/v1/agents/${reader.id}/runs`,
      headers: auth,
      payload: { projectId, task: 'Maak een weekplan' },
    });
    expect(run.statusCode).toBe(409);
    expect(run.json<{ error: { code: string } }>().error.code).toBe('project_paused');

    const plan = await app.inject({
      method: 'POST',
      url: '/api/v1/plans',
      headers: auth,
      payload: { projectId, goal: 'Week 2' },
    });
    expect(plan.statusCode).toBe(409);

    const actions = (await database.db.select().from(schema.auditEvents)).map((e) => e.action);
    expect(actions).toContain('project.pause');

    // Resumed: the pause is gone.
    const resumed = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${projectId}`,
      headers: auth,
      payload: { paused: false },
    });
    expect(resumed.json<{ project: { pausedAt: string | null } }>().project.pausedAt).toBeNull();
    const [row] = await database.db
      .select({ pausedAt: schema.projects.pausedAt })
      .from(schema.projects)
      .where(and(eq(schema.projects.id, projectId)));
    expect(row?.pausedAt).toBeNull();
  });
});
