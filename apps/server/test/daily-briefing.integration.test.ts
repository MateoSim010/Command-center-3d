import type { AddressInfo } from 'node:net';
import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, startMockAnthropic } from '@acc/ai/testing';
import {
  type Agent,
  dailyBriefingResponseSchema,
  listAgentsResponseSchema,
  listNotificationsResponseSchema,
  parseDailySummary,
  taskDetailResponseSchema,
  taskResponseSchema,
  VOICE_PROTOCOL_VERSION,
  type VoiceServerFrame,
  voiceServerFrameSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DailyBriefingService } from '../src/modules/briefing/daily.js';
import { localParts } from '../src/time.js';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 11 · M64: the daily briefing. At the owner's time in their time zone, once a day, a
 * notification counts what happened since yesterday; a voice satellite that runs says it.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let daily: DailyBriefingService;
let wsBase: string;
const sockets: WebSocket[] = [];

describe.skipIf(!TEST_DATABASE_URL)('daily briefing (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    mock = await startMockAnthropic({ turn: () => ({ text: 'All done.' }) });
    app = await buildTestApp(
      database.db,
      {},
      {
        adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })],
        onDailyBriefing: (d) => {
          daily = d;
        },
      },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    wsBase = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    auth = await signedIn(app);
  });
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.close();
    await app.close();
    await mock.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) =>
    app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  const inbox = async () =>
    listNotificationsResponseSchema.parse((await call('GET', '/api/v1/notifications')).json())
      .notifications;

  /** A paired voice satellite, and the frames it gets. */
  async function satellite() {
    const { code } = (await call('POST', '/api/v1/devices/pairing-codes')).json<{
      code: string;
    }>();
    const { token } = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name: 'Desk', platform: 'win32', kind: 'voice' },
      })
    ).json<{ token: string }>();
    const socket = new WebSocket(`${wsBase}/api/v1/voice/connect`);
    sockets.push(socket);
    const frames: VoiceServerFrame[] = [];
    socket.addEventListener('open', () =>
      socket.send(
        JSON.stringify({
          type: 'hello',
          protocol: VOICE_PROTOCOL_VERSION,
          token,
          version: '0.1.0',
          platform: 'win32',
        }),
      ),
    );
    socket.addEventListener('message', (e) =>
      frames.push(voiceServerFrameSchema.parse(JSON.parse(String(e.data)))),
    );
    for (let i = 0; i < 200 && !frames.some((f) => f.type === 'welcome'); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    return frames;
  }

  it('is off until chosen; a wrong time or time zone is refused', async () => {
    expect((await call('GET', '/api/v1/briefing/daily')).json()).toEqual({
      daily: { time: null, timeZone: 'UTC', speak: true },
    });
    expect((await call('PATCH', '/api/v1/briefing/daily', { time: '25:00' })).statusCode).toBe(400);
    expect(
      (await call('PATCH', '/api/v1/briefing/daily', { timeZone: 'Mars/Olympus' })).statusCode,
    ).toBe(400);
    const res = await call('PATCH', '/api/v1/briefing/daily', {
      time: '07:30',
      timeZone: 'Europe/Amsterdam',
    });
    expect(dailyBriefingResponseSchema.parse(res.json()).daily).toEqual({
      time: '07:30',
      timeZone: 'Europe/Amsterdam',
      speak: true,
    });
    // Off: nothing is due, ever.
    await call('PATCH', '/api/v1/briefing/daily', { time: null });
    expect(await daily.runDue(new Date('2030-01-05T12:00:00Z'))).toBe(0);
  });

  async function finished(projectId: string, agent: Agent, description: string, status: string) {
    const task = taskResponseSchema.parse(
      (await call('POST', '/api/v1/tasks', { projectId, agentId: agent.id, description })).json(),
    ).task;
    for (let i = 0; i < 400; i++) {
      const d = taskDetailResponseSchema.parse(
        (await call('GET', `/api/v1/tasks/${task.id}`)).json(),
      );
      if (d.task.status === status) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`${description} never became ${status}`);
  }

  it('comes once at the owner’s time, counts the real work, and voice says it', async () => {
    const projectId = (await call('POST', '/api/v1/projects', { name: 'Rondo' })).json<{
      project: { id: string };
    }>().project.id;
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    const researcher = listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'researcher') as Agent;
    await finished(projectId, researcher, 'Sum up the notes', 'completed');
    mock.options.failWith = { status: 400, type: 'invalid_request_error', message: 'Bad' };
    await finished(projectId, researcher, 'Check the invoices', 'failed');
    await call('PATCH', '/api/v1/settings', { language: 'nl' });
    const frames = await satellite();

    // The owner's time is an hour from now; the server looks then.
    const then = new Date(Date.now() + 3_600_000);
    const time = localParts(then, 'UTC').time;
    await call('PATCH', '/api/v1/briefing/daily', { time, timeZone: 'UTC' });
    expect(await daily.runDue(then)).toBe(1);
    expect(await daily.runDue(new Date(then.getTime() + 60_000))).toBe(0);

    const [n] = (await inbox()).filter((x) => x.kind === 'daily_briefing');
    expect(n).toMatchObject({
      title: localParts(then, 'UTC').date,
      link: '/',
      alert: true,
      // Something failed: worth a look.
      priority: 'high',
    });
    expect(parseDailySummary(n?.body ?? '')).toEqual({
      completed: 1,
      failed: 1,
      waiting: 0,
      running: 0,
      queued: 0,
    });
    for (let i = 0; i < 200 && !frames.some((f) => f.type === 'announce'); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(frames.filter((f) => f.type === 'announce')).toEqual([
      expect.objectContaining({
        language: 'nl',
        text: 'Je dagelijkse briefing. Sinds gisteren: 1 klaar en 1 mislukt.',
      }),
    ]);
    expect((await call('GET', '/api/v1/audit-events')).body).toContain('briefing.daily');

    // The next day, without voice: the work is older than a day, so it counts nothing.
    await call('PATCH', '/api/v1/briefing/daily', { speak: false });
    expect(await daily.runDue(new Date(then.getTime() + 24 * 3_600_000 + 60_000))).toBe(1);
    const both = (await inbox()).filter((x) => x.kind === 'daily_briefing');
    expect(both).toHaveLength(2);
    expect(parseDailySummary(both[0]?.body ?? '')).toMatchObject({ completed: 0, failed: 0 });
    expect(both[0]?.priority).toBe('normal');
    await new Promise((r) => setTimeout(r, 100));
    expect(frames.filter((f) => f.type === 'announce')).toHaveLength(1);
  }, 30_000);
});
