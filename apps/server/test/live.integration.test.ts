import type { AddressInfo } from 'node:net';
import { schema } from '@acc/db';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 5 · M20: database triggers announce changes; the server streams them to the owner's
 * screens over server-sent events, gathered, and only the owner's own.
 */

const database = createTestDatabase();
let app: FastifyInstance;
let base: string;

type Change = { topic: string; id: string };

/** Opens the live stream and collects its events until `close`. */
async function openStream(cookie: string) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/v1/live`, {
    headers: { cookie },
    signal: controller.signal,
  });
  const events: { event: string; data: unknown }[] = [];
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let at;
        while ((at = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) as unknown });
        }
      }
    } catch {
      // Aborted.
    }
  })();
  const changes = () =>
    events.filter((e) => e.event === 'change').flatMap((e) => e.data as Change[]);
  async function waitFor(check: () => boolean) {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(check()).toBe(true);
  }
  return { res, events, changes, waitFor, close: () => controller.abort() };
}

describe.skipIf(!TEST_DATABASE_URL)('live updates (integration)', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
  });

  it('streams changes to the owner’s work, gathered, and nothing of anyone else’s', async () => {
    const auth = await signedIn(app);
    const me = (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: auth })).json<{
      user: { id: string };
    }>().user;
    expect((await fetch(`${base}/api/v1/live`)).status).toBe(401);

    const stream = await openStream(auth.cookie);
    expect(stream.res.headers.get('content-type')).toContain('text/event-stream');
    await stream.waitFor(() => stream.events.some((e) => e.event === 'ready'));

    // A plan is created and changed twice: one change per plan reaches the screen.
    const [plan] = await database.db
      .insert(schema.plans)
      .values({ ownerId: me.id, goal: 'Ship it', status: 'planning' })
      .returning();
    await database.db
      .update(schema.plans)
      .set({ status: 'draft' })
      .where(eq(schema.plans.id, plan!.id));
    await stream.waitFor(() => stream.changes().some((c) => c.id === plan!.id));
    await new Promise((r) => setTimeout(r, 300));
    expect(stream.changes().filter((c) => c.id === plan!.id)).toEqual([
      { topic: 'plans', id: plan!.id },
    ]);

    // Someone else's notice never reaches this owner.
    const other = '00000000-0000-4000-8000-000000000001';
    await database.db.execute(
      `select pg_notify('acc_live', '{"owner":"${other}","topic":"plans","id":"${other}"}')` as never,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(stream.changes().some((c) => c.id === other)).toBe(false);
    stream.close();
  });
});
