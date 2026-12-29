import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, type MockRequestBody, startMockAnthropic } from '@acc/ai/testing';
import {
  type AgentMonitor,
  agentMonitorSchema,
  type Agent,
  type Briefing,
  briefingSchema,
  listAgentsResponseSchema,
  listNotificationsResponseSchema,
  listTasksResponseSchema,
  type Task,
  taskIsDone,
  taskResponseSchema,
} from '@acc/contracts';
import { schema } from '@acc/db';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_ACTIVE_RUNS, recoverInterruptedRuns } from '../src/modules/agents/service.js';
import type { TaskService } from '../src/modules/tasks/service.js';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 10 · M61: the test round. The parts of Jarvis OS together, under load: many tasks at
 * once with agents that fail, a restart in the middle of busy work, and the owner's work kept
 * apart from anyone else's on every Phase 10 route. Tasks, notifications, the briefing and the
 * monitor must tell the same story. Mock Claude; the worker runs by hand.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let tasks: TaskService;
let auth: Record<string, string>;
let projectId: string;

const firstLine = (body: MockRequestBody) => {
  const first = body.messages[0]?.content;
  const text =
    typeof first === 'string'
      ? first
      : (first ?? [])
          .filter((b) => b.type === 'text')
          .map((b) => String(b.text))
          .join('\n');
  return text.split('\n')[0] ?? '';
};
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
/** Descriptions that were already turned away once as "overloaded". */
const busyOnce = new Set<string>();

describe.skipIf(!TEST_DATABASE_URL)('Phase 10 acceptance (integration, mock Claude)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  async function start() {
    app = await buildTestApp(
      database.db,
      {},
      {
        adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })],
        onTasks: (t) => {
          tasks = t;
        },
      },
    );
    await app.ready();
  }

  beforeEach(async () => {
    await database.reset();
    busyOnce.clear();
    mock = await startMockAnthropic({
      turn: (body) => {
        const text = firstLine(body);
        // Not something that passes: the task fails at once.
        if (text.startsWith('Broken')) {
          return {
            error: { status: 400, type: 'invalid_request_error', message: 'Bad input' },
          };
        }
        // A busy model, once: the task tries again later.
        if (text.startsWith('Busy') && !busyOnce.has(text)) {
          busyOnce.add(text);
          return { error: { status: 529, type: 'overloaded_error', message: 'Overloaded' } };
        }
        return { text: `Result for: ${text}`, delayMs: text.startsWith('Slow') ? 1200 : 150 };
      },
    });
    await start();
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    projectId = (await call('POST', '/api/v1/projects', { name: 'Launch week' })).json<{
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
    payload?: object,
    headers: Record<string, string> = auth,
  ) {
    return app.inject({ method, url, headers, ...(payload && { payload }) });
  }
  const researcher = async () =>
    listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'researcher') as Agent;
  const allTasks = async (): Promise<Task[]> =>
    listTasksResponseSchema.parse((await call('GET', '/api/v1/tasks?limit=200')).json()).tasks;
  const monitor = async (): Promise<AgentMonitor> =>
    agentMonitorSchema.parse(
      (await call('GET', '/api/v1/monitor')).json<{ monitor: unknown }>().monitor,
    );
  const briefing = async (): Promise<Briefing> =>
    briefingSchema.parse(
      (await call('GET', '/api/v1/briefing')).json<{ briefing: unknown }>().briefing,
    );
  const inbox = async () =>
    listNotificationsResponseSchema.parse(
      (await call('GET', '/api/v1/notifications?limit=100')).json(),
    );
  async function createTask(body: object) {
    const res = await call('POST', '/api/v1/tasks', { projectId, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return taskResponseSchema.parse(res.json()).task;
  }

  /**
   * Waits until every task is done. Meanwhile it checks that the run slots are never
   * overfilled, and lets the worker start tasks whose wait for a retry is over.
   */
  async function settle(): Promise<{ tasks: Task[]; mostRunning: number }> {
    let mostRunning = 0;
    for (let i = 0; i < 600; i++) {
      const m = await monitor();
      mostRunning = Math.max(mostRunning, m.totals.running);
      const list = await allTasks();
      if (list.every((t) => taskIsDone(t.status))) return { tasks: list, mostRunning };
      // A task that waits to try again: its wait is over a minute from now.
      if (list.some((t) => t.status === 'pending' && t.notBefore)) await tasks.tick(later(1));
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`work did not settle: ${JSON.stringify(await allTasks())}`);
  }

  it('twelve tasks at once: a queue, failing agents and one that tries again', async () => {
    const agent = await researcher();
    const created: Task[] = [];
    for (let n = 1; n <= 7; n++) {
      created.push(await createTask({ description: `Work ${n}`, agentId: agent.id }));
    }
    for (let n = 1; n <= 3; n++) {
      created.push(await createTask({ description: `Broken ${n}`, agentId: agent.id }));
    }
    created.push(await createTask({ description: 'Busy one', agentId: agent.id }));
    created.push(
      await createTask({
        description: 'Work urgent',
        agentId: agent.id,
        priority: 'urgent',
      }),
    );
    // While it all runs, the monitor never shows more runs than there are slots.
    const { tasks: done, mostRunning } = await settle();
    expect(mostRunning).toBeLessThanOrEqual(MAX_ACTIVE_RUNS);
    expect(done).toHaveLength(12);
    const by = (prefix: string) => done.filter((t) => t.title.startsWith(prefix));
    expect(by('Work').every((t) => t.status === 'completed')).toBe(true);
    expect(by('Broken').every((t) => t.status === 'failed' && t.attempt === 1)).toBe(true);
    expect(by('Broken')[0]?.error).toMatch(/could not process/);
    expect(by('Busy')[0]).toMatchObject({ status: 'completed', attempt: 2 });
    expect(by('Busy')[0]?.result).toContain('Busy one');

    // Notifications: one per outcome, failures as alerts, nothing twice.
    const box = await inbox();
    const kinds = (kind: string) => box.notifications.filter((n) => n.kind === kind);
    expect(kinds('task_completed')).toHaveLength(9);
    expect(kinds('task_failed').map((n) => n.title)).toHaveLength(3);
    expect(kinds('task_failed').every((n) => n.alert)).toBe(true);
    expect(new Set(box.notifications.map((n) => n.link)).size).toBe(box.notifications.length);

    // The briefing and the monitor count the same work.
    const b = await briefing();
    expect(b.tasks).toMatchObject({ completed: 9, failed: 3, running: 0, queued: 0, waiting: 0 });
    expect(b.runs).toMatchObject({ total: 13, succeeded: 9, failed: 4 });
    const m = await monitor();
    expect(m.totals).toMatchObject({ running: 0, queued: 0 });
    const row = m.agents.find((a) => a.id === agent.id);
    expect(row?.day).toMatchObject({ runs: 13, succeeded: 9, failed: 4 });
    expect(row?.day.costUsd).toBeCloseTo(b.runs.costUsd);
  }, 60_000);

  it('starts at the same moment never take more slots than there are', async () => {
    const agent = await researcher();
    const start = (body: object) => call('POST', `/api/v1/agents/${agent.id}/runs`, body);
    const all = await Promise.all(
      Array.from({ length: 8 }, (_, n) => start({ projectId, task: `Slow start ${n}` })),
    );
    expect(all.filter((r) => r.statusCode < 300)).toHaveLength(MAX_ACTIVE_RUNS);
    expect(all.filter((r) => r.statusCode === 409)).toHaveLength(8 - MAX_ACTIVE_RUNS);
    expect((await monitor()).totals.running).toBe(MAX_ACTIVE_RUNS);
    await settle();
    // Refused starts keep no slot: a new run can start again.
    const again = await start({ projectId, task: 'Work after' });
    expect(again.statusCode, again.body).toBeLessThan(300);
    await settle();
  }, 60_000);

  it('a restart in the middle of busy work loses nothing and repeats nothing', async () => {
    const agent = await researcher();
    for (let n = 1; n <= 5; n++) {
      await createTask({ description: `Slow job ${n}`, agentId: agent.id });
    }
    const before = await allTasks();
    expect(before.filter((t) => t.status === 'running')).toHaveLength(MAX_ACTIVE_RUNS);
    expect(before.filter((t) => t.status === 'pending')).toHaveLength(5 - MAX_ACTIVE_RUNS);

    // The server stops while three runs are busy, and starts again.
    await app.close();
    expect(await recoverInterruptedRuns(database.db)).toBe(MAX_ACTIVE_RUNS);
    await start();

    const { tasks: done } = await settle();
    // Every task finished once; the restart made no tasks of its own.
    expect(done).toHaveLength(5);
    expect(done.every((t) => t.status === 'completed')).toBe(true);
    expect(done.filter((t) => t.attempt === 2)).toHaveLength(MAX_ACTIVE_RUNS);
    for (const t of done) expect(t.result).toContain(t.title);
    const box = await inbox();
    expect(box.notifications.map((n) => n.kind).sort()).toEqual(
      Array<string>(5).fill('task_completed'),
    );
    const b = await briefing();
    expect(b.tasks).toMatchObject({ completed: 5, failed: 0, running: 0, queued: 0 });
    // The cut-off runs count as runs that did not succeed.
    expect(b.runs).toMatchObject({ total: 5 + MAX_ACTIVE_RUNS, succeeded: 5 });
  }, 60_000);

  it("keeps the owner's work apart from anyone else's on every Phase 10 route", async () => {
    const [stranger] = await database.db
      .insert(schema.users)
      .values({ email: 'stranger@example.com', passwordHash: 'x', displayName: 'Stranger' })
      .returning();
    const strangerId = stranger!.id;
    const [project] = await database.db
      .insert(schema.projects)
      .values({ ownerId: strangerId, name: 'Not yours' })
      .returning();
    const [task] = await database.db
      .insert(schema.tasks)
      .values({
        ownerId: strangerId,
        kind: 'run',
        title: 'Their task',
        description: 'Their task',
        projectId: project!.id,
        status: 'failed',
      })
      .returning();
    const [memory] = await database.db
      .insert(schema.memories)
      .values({ ownerId: strangerId, kind: 'fact', text: 'Their secret.', sourceKind: 'user' })
      .returning();
    const [notification] = await database.db
      .insert(schema.notifications)
      .values({ ownerId: strangerId, kind: 'task_failed', title: 'Their alert' })
      .returning();
    const [taskSchedule] = await database.db
      .insert(schema.taskSchedules)
      .values({
        ownerId: strangerId,
        title: 'Their schedule',
        description: 'Every day',
        projectId: project!.id,
        cron: '0 9 * * *',
      })
      .returning();

    // Nothing of theirs can be read, changed or deleted: it is simply not there.
    const notFound: [Parameters<typeof call>[0], string, object?][] = [
      ['GET', `/api/v1/tasks/${task!.id}`],
      ['POST', `/api/v1/tasks/${task!.id}/cancel`],
      ['POST', `/api/v1/tasks/${task!.id}/retry`, {}],
      ['PATCH', `/api/v1/tasks/${task!.id}`, { priority: 'urgent' }],
      ['PATCH', `/api/v1/memories/${memory!.id}`, { text: 'Mine now.' }],
      ['DELETE', `/api/v1/memories/${memory!.id}`],
      ['PATCH', `/api/v1/notifications/${notification!.id}`, { read: true }],
      ['DELETE', `/api/v1/notifications/${notification!.id}`],
      ['PATCH', `/api/v1/task-schedules/${taskSchedule!.id}`, { enabled: false }],
    ];
    for (const [method, url, body] of notFound) {
      const res = await call(method, url, body);
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(404);
    }
    // Their project cannot be used for work either.
    const agent = await researcher();
    const borrowed = await call('POST', '/api/v1/tasks', {
      projectId: project!.id,
      description: 'Use their project',
      agentId: agent.id,
    });
    expect(borrowed.statusCode, borrowed.body).toBe(404);

    // Lists and counts show none of it; clearing and reading all touch only the owner's.
    expect(JSON.stringify((await call('GET', '/api/v1/tasks')).json())).not.toContain('Their');
    expect(JSON.stringify((await call('GET', '/api/v1/memories')).json())).not.toContain('Their');
    expect(JSON.stringify((await call('GET', '/api/v1/task-schedules')).json())).not.toContain(
      'Their',
    );
    expect((await inbox()).notifications).toHaveLength(0);
    expect((await briefing()).tasks.failed).toBe(0);
    expect((await call('POST', '/api/v1/memories/clear', { confirm: true })).statusCode).toBe(200);
    expect((await call('POST', '/api/v1/notifications/read-all')).json()).toEqual({ read: 0 });
    const [theirMemory] = await database.db
      .select()
      .from(schema.memories)
      .where(eq(schema.memories.id, memory!.id));
    expect(theirMemory?.text).toBe('Their secret.');
    const [theirNotification] = await database.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.id, notification!.id));
    expect(theirNotification?.readAt).toBeNull();
    const [theirTask] = await database.db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.id, task!.id));
    expect(theirTask).toMatchObject({ status: 'failed', priority: 'normal' });

    // Without a session nothing answers; without the CSRF header nothing changes.
    const reads = [
      '/api/v1/tasks',
      '/api/v1/task-schedules',
      '/api/v1/memories',
      '/api/v1/notifications',
      '/api/v1/notifications/settings',
      '/api/v1/briefing',
      '/api/v1/monitor',
    ];
    for (const url of reads) {
      expect((await call('GET', url, undefined, {})).statusCode, url).toBe(401);
    }
    const writes: [Parameters<typeof call>[0], string, object][] = [
      ['POST', '/api/v1/tasks', { projectId, description: 'Sneaky', agentId: agent.id }],
      ['POST', '/api/v1/memories', { kind: 'fact', text: 'Sneaky.' }],
      ['POST', '/api/v1/memories/clear', { confirm: true }],
      ['POST', '/api/v1/briefing/seen', {}],
      ['POST', '/api/v1/notifications/read-all', {}],
      ['PATCH', '/api/v1/notifications/settings', { task_completed: 'off' }],
    ];
    const cookieOnly = { cookie: auth.cookie ?? '' };
    for (const [method, url, body] of writes) {
      expect((await call(method, url, body, cookieOnly)).statusCode, url).toBe(403);
      expect((await call(method, url, body, csrf)).statusCode, url).toBe(401);
    }
    expect(await allTasks()).toHaveLength(0);
    expect((await briefing()).seenAt).toBeNull();
  });
});
