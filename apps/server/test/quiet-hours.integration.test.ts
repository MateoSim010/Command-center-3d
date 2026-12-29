import { listNotificationsResponseSchema, type PushPayload } from '@acc/contracts';
import { schema } from '@acc/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DailyBriefingService } from '../src/modules/briefing/daily.js';
import type { NewNotification, NotificationService } from '../src/modules/notifications/service.js';
import { localParts } from '../src/time.js';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';
import { decryptOnDevice, fakeDevice } from './push-device.js';

/**
 * Phase 11 · M65: quiet hours and bundling. At night only urgent alerts go to devices; what waits,
 * and what comes in one burst, goes out as one message.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let ownerId: string;
let notifications: NotificationService;
let daily: DailyBriefingService;
let device: ReturnType<typeof fakeDevice>;
let sent: PushPayload[];

const fakeFetch: typeof fetch = (_input, init) => {
  sent.push(
    JSON.parse(decryptOnDevice(Buffer.from(init?.body as Uint8Array), device)) as PushPayload,
  );
  return Promise.resolve(new Response(null, { status: 201 }));
};

describe.skipIf(!TEST_DATABASE_URL)('quiet hours and bundling (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    sent = [];
    device = fakeDevice();
    app = await buildTestApp(
      database.db,
      {},
      {
        push: { fetch: fakeFetch, allowEndpoint: () => true },
        onNotifications: (n) => (notifications = n),
        onDailyBriefing: (d) => (daily = d),
      },
    );
    auth = await signedIn(app);
    ownerId = (await database.db.select({ id: schema.users.id }).from(schema.users))[0]!.id;
    const res = await call('POST', '/api/v1/push/subscriptions', {
      endpoint: 'https://push.test/phone',
      keys: device.keys,
      lang: 'en',
    });
    expect(res.statusCode, res.body).toBe(201);
  });
  afterEach(() => app.close());

  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
    app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  const inbox = async () =>
    listNotificationsResponseSchema.parse((await call('GET', '/api/v1/notifications')).json())
      .notifications;
  const failed = (title: string, extra: Partial<NewNotification> = {}) =>
    notifications.notify(ownerId, { kind: 'task_failed', title, ...extra });
  /** Pushes are sent on their own; give them a moment, also to see that none comes. */
  async function pushes(n: number) {
    for (let i = 0; i < 200 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(n);
    return sent;
  }
  const clock = (offset: number) => localParts(new Date(Date.now() + offset), 'UTC').time;
  const quietNow = () =>
    call('PATCH', '/api/v1/notifications/quiet', {
      from: clock(-HOUR),
      until: clock(HOUR),
      timeZone: 'UTC',
    });

  it('is off until chosen; wrong times are refused', async () => {
    expect((await call('GET', '/api/v1/notifications/quiet')).json()).toEqual({
      quiet: { from: null, until: '07:00', timeZone: 'UTC' },
    });
    for (const bad of [
      { from: '24:00' },
      { timeZone: 'Mars/Olympus' },
      { from: '07:00', until: '07:00' },
      {},
    ]) {
      expect((await call('PATCH', '/api/v1/notifications/quiet', bad)).statusCode).toBe(400);
    }
    const quiet = { from: '22:00', until: '07:00', timeZone: 'Europe/Amsterdam' };
    expect((await call('PATCH', '/api/v1/notifications/quiet', quiet)).json()).toEqual({ quiet });
    expect((await call('GET', '/api/v1/audit-events')).body).toContain('settings.quiet_hours');
  });

  it('sends one alert at once, and a burst after it as one', async () => {
    for (const title of ['A', 'B', 'C', 'D', 'E']) await failed(title);
    const [first] = await pushes(1);
    expect(first).toMatchObject({ kind: 'task_failed', actions: ['retry'] });
    expect((await inbox()).filter((n) => n.held)).toHaveLength(4);

    // Within the minute nothing more; then the other four together, the important one first.
    await failed('Important', { priority: 'high' });
    expect(await notifications.runWaiting(new Date(Date.now() + MINUTE / 2))).toBe(0);
    expect(await notifications.runWaiting(new Date(Date.now() + MINUTE + 1000))).toBe(1);
    const bundle = (await pushes(2))[1]!;
    expect(bundle).toMatchObject({ kind: 'bundle', link: '/notifications', actions: [] });
    expect(bundle.bundle?.count).toBe(5);
    expect(bundle.bundle?.items).toHaveLength(3);
    expect(bundle.bundle?.items[0]).toEqual({ kind: 'task_failed', title: 'Important' });
    expect((await inbox()).some((n) => n.held)).toBe(false);
    expect(await notifications.runWaiting(new Date(Date.now() + HOUR))).toBe(0);
  });

  it('many at the very same moment: each goes out once, in two messages at most', async () => {
    await Promise.all(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((t) => failed(t)));
    await notifications.runWaiting(new Date(Date.now() + MINUTE + 1000));
    await new Promise((r) => setTimeout(r, 200));
    expect(sent.length).toBeLessThanOrEqual(2);
    expect(sent.reduce((n, p) => n + (p.bundle?.count ?? 1), 0)).toBe(8);
  });

  it('holds alerts in quiet hours, except urgent ones, and sends them afterwards', async () => {
    expect((await quietNow()).statusCode).toBe(200);
    await failed('Report');
    await failed('Invoices', { priority: 'high' });
    await failed('Read already');
    await failed('Server down', { priority: 'urgent' });
    expect((await pushes(1))[0]).toMatchObject({ title: 'Server down' });
    // Everything is in the inbox at once.
    const all = await inbox();
    expect(all).toHaveLength(4);
    const read = all.find((n) => n.title === 'Read already')!;
    await call('PATCH', `/api/v1/notifications/${read.id}`, { read: true });

    expect(await notifications.runWaiting(new Date(Date.now() + 30 * MINUTE))).toBe(0);
    expect(await notifications.runWaiting(new Date(Date.now() + 2 * HOUR))).toBe(1);
    expect((await pushes(2))[1]?.bundle).toEqual({
      count: 2,
      items: [
        { kind: 'task_failed', title: 'Invoices' },
        { kind: 'task_failed', title: 'Report' },
      ],
    });
  });

  it('one alert that waited comes as itself; turning quiet hours off lets it go', async () => {
    await quietNow();
    await failed('Report');
    await call('PATCH', '/api/v1/notifications/quiet', { from: null });
    expect(await notifications.runWaiting()).toBe(1);
    expect((await pushes(1))[0]).toMatchObject({ title: 'Report', actions: ['retry'] });
  });

  it('a daily briefing chosen inside quiet hours comes; a late start waits', async () => {
    await quietNow();
    const at = new Date(Date.now() + 10 * MINUTE);
    const set = (time: string) =>
      call('PATCH', '/api/v1/briefing/daily', { time, timeZone: 'UTC' });
    const reset = () => database.db.update(schema.userSettings).set({ dailyBriefingLast: null });

    await set(localParts(at, 'UTC').time);
    await reset();
    // Near midnight the chosen time may fall on the next day; look right at it.
    expect(await daily.runDue(at)).toBe(1);
    expect((await pushes(1))[0]).toMatchObject({ kind: 'daily_briefing' });

    // Chosen for 00:00 with quiet hours around noon: at noon it is late, and quiet.
    await call('PATCH', '/api/v1/notifications/quiet', { from: '11:00', until: '13:00' });
    await set('00:00');
    await reset();
    expect(await daily.runDue(new Date('2030-01-05T12:00:00Z'))).toBe(0);
    expect(await daily.runDue(new Date('2030-01-05T13:00:00Z'))).toBe(1);
    await pushes(2);
  });
});
