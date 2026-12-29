import { listAuditEventsResponseSchema, settingsResponseSchema } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAuditService } from '../src/modules/audit/service.js';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

describe.skipIf(!TEST_DATABASE_URL)('settings and audit log (integration)', () => {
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

  const api = (method: 'GET' | 'PATCH', url: string, payload?: object) =>
    app.inject({ method, url, headers, ...(payload && { payload }) });
  const events = async (query = '') =>
    listAuditEventsResponseSchema.parse((await api('GET', `/api/v1/audit-events${query}`)).json())
      .events;
  const userId = async () =>
    (await api('GET', '/api/v1/auth/me')).json<{ user: { id: string } }>().user.id;

  describe('settings', () => {
    it('returns defaults, then persists and audits changes', async () => {
      const initial = settingsResponseSchema.parse((await api('GET', '/api/v1/settings')).json());
      expect(initial.settings).toEqual({
        theme: 'dark',
        language: 'en',
        assistantName: 'Jarvis',
        personality: 'butler',
        personaNotes: '',
        autoStartPlans: true,
        useMemory: true,
      });

      const updated = await api('PATCH', '/api/v1/settings', { language: 'nl' });
      expect(updated.json()).toEqual({
        settings: {
          theme: 'dark',
          language: 'nl',
          assistantName: 'Jarvis',
          personality: 'butler',
          personaNotes: '',
          autoStartPlans: true,
          useMemory: true,
        },
      });
      await api('PATCH', '/api/v1/settings', { theme: 'light' });
      expect((await api('GET', '/api/v1/settings')).json()).toEqual({
        settings: {
          theme: 'light',
          language: 'nl',
          assistantName: 'Jarvis',
          personality: 'butler',
          personaNotes: '',
          autoStartPlans: true,
          useMemory: true,
        },
      });
      const settingEvents = await events('?category=settings');
      expect(settingEvents.map((e) => e.metadata)).toEqual([
        { theme: 'light' },
        { language: 'nl' },
      ]);
    });

    it('rejects unknown values and empty updates', async () => {
      expect((await api('PATCH', '/api/v1/settings', { theme: 'neon' })).statusCode).toBe(400);
      expect((await api('PATCH', '/api/v1/settings', { language: 'de' })).statusCode).toBe(400);
      expect((await api('PATCH', '/api/v1/settings', {})).statusCode).toBe(400);
      expect((await api('PATCH', '/api/v1/settings', { personality: 'grumpy' })).statusCode).toBe(
        400,
      );
      expect((await api('PATCH', '/api/v1/settings', { assistantName: '  ' })).statusCode).toBe(
        400,
      );
      expect(
        (await api('PATCH', '/api/v1/settings', { personaNotes: 'x'.repeat(601) })).statusCode,
      ).toBe(400);
    });

    it('keeps the assistant personality (M49)', async () => {
      const res = await api('PATCH', '/api/v1/settings', {
        assistantName: ' Friday ',
        personality: 'plain',
        personaNotes: 'Call me boss.',
      });
      expect(res.json()).toMatchObject({
        settings: { assistantName: 'Friday', personality: 'plain', personaNotes: 'Call me boss.' },
      });
      expect((await api('GET', '/api/v1/settings')).json()).toMatchObject({
        settings: { theme: 'dark', assistantName: 'Friday' },
      });
    });
  });

  describe('audit log', () => {
    it('filters by category and pages with a cursor', async () => {
      for (const language of ['nl', 'en', 'nl'] as const) {
        await api('PATCH', '/api/v1/settings', { language });
      }
      const all = await events();
      expect(all.map((e) => e.action)).toEqual([
        'settings.update',
        'settings.update',
        'settings.update',
        'auth.register',
      ]);
      expect((await events('?category=auth')).map((e) => e.action)).toEqual(['auth.register']);

      const firstPage = await events('?limit=2');
      const next = await events(`?limit=2&before=${encodeURIComponent(firstPage[1]!.createdAt)}`);
      expect([...firstPage, ...next].map((e) => e.id)).toEqual(all.map((e) => e.id));
      expect((await api('GET', '/api/v1/audit-events?category=nope')).statusCode).toBe(400);
    });

    it("shows system events about the user's data, such as budget alerts", async () => {
      const audit = createAuditService(database.db);
      await audit.record({
        actorType: 'system',
        action: 'budget.alert',
        targetType: 'budget',
        targetId: '00000000-0000-4000-8000-000000000000',
        ownerId: await userId(),
      });
      await audit.record({ actorType: 'system', action: 'budget.alert', ownerId: null });
      expect((await events('?category=budget')).map((e) => e.action)).toEqual(['budget.alert']);
    });
  });
});
