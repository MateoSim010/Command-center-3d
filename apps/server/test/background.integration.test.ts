import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, type MockRequestBody, startMockAnthropic } from '@acc/ai/testing';
import {
  type Agent,
  listAgentsResponseSchema,
  listTaskSchedulesResponseSchema,
  runResponseSchema,
  type TaskDetail,
  taskDetailResponseSchema,
  taskResponseSchema,
  taskScheduleResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recoverInterruptedRuns } from '../src/modules/agents/service.js';
import type { TaskService } from '../src/modules/tasks/service.js';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 10 · M56: background work. Run tasks wait in a queue for a free slot, the most urgent
 * first; a busy model or a restart makes a task try again after a wait; a task ends at its time
 * limit or budget; schedules make tasks. Mock Claude; the worker runs by hand.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let tasks: TaskService;
let auth: Record<string, string>;
let projectId: string;

const firstUserText = (body: MockRequestBody) => {
  const first = body.messages[0]?.content;
  if (typeof first === 'string') return first;
  return (first ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => String(b.text))
    .join('\n');
};
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const OVERLOADED = { status: 529, type: 'overloaded_error', message: 'Overloaded' };

describe.skipIf(!TEST_DATABASE_URL)('background work (integration, mock Claude)', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });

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
    mock = await startMockAnthropic({
      turn: (body) => {
        const text = firstUserText(body).split('\n')[0] ?? '';
        return { text: `Result for: ${text}`, ...(text.startsWith('Slow') && { delayMs: 1500 }) };
      },
    });
    await start();
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    projectId = (await call('POST', '/api/v1/projects', { name: 'Relaunch' })).json<{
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
  ) {
    return app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  }
  const byKey = async (key: string) =>
    listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === key) as Agent;
  const get = async (id: string) =>
    taskDetailResponseSchema.parse((await call('GET', `/api/v1/tasks/${id}`)).json());

  async function until(id: string, done: (d: TaskDetail) => boolean): Promise<TaskDetail> {
    for (let i = 0; i < 400; i++) {
      const d = await get(id);
      if (done(d)) return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`task did not get there: ${JSON.stringify(await get(id))}`);
  }
  async function createTask(body: object) {
    const res = await call('POST', '/api/v1/tasks', { projectId, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return taskResponseSchema.parse(res.json()).task;
  }

  it('queues run tasks while every slot is busy and starts the most urgent first', async () => {
    const researcher = await byKey('researcher');
    const busy = [];
    for (const n of [1, 2, 3]) {
      busy.push(await createTask({ description: `Slow work ${n}`, agentId: researcher.id }));
    }
    expect(busy.every((t) => t.status === 'running' && t.runId)).toBe(true);
    const low = await createTask({
      description: 'Tidy the notes',
      agentId: researcher.id,
      priority: 'low',
    });
    const urgent = await createTask({
      description: 'Answer the customer',
      agentId: researcher.id,
      priority: 'urgent',
    });
    expect(low).toMatchObject({ status: 'pending', runId: null });
    expect(urgent).toMatchObject({ status: 'pending', runId: null });

    // Slots free up as the slow runs end: both start, the urgent one first.
    const doneUrgent = await until(urgent.id, (d) => d.task.status === 'completed');
    const doneLow = await until(low.id, (d) => d.task.status === 'completed');
    expect(doneUrgent.task.result).toContain('Answer the customer');
    expect(Date.parse(doneUrgent.task.startedAt ?? '')).toBeLessThanOrEqual(
      Date.parse(doneLow.task.startedAt ?? ''),
    );
    expect(doneLow.events.map((e) => e.status)).toEqual(['pending', 'running', 'completed']);

    // A queued task can be cancelled before it starts.
    for (const n of [4, 5, 6]) {
      await createTask({ description: `Slow work ${n}`, agentId: researcher.id });
    }
    const waiting = await createTask({ description: 'Later', agentId: researcher.id });
    expect(waiting.status).toBe('pending');
    const cancelled = taskDetailResponseSchema.parse(
      (await call('POST', `/api/v1/tasks/${waiting.id}/cancel`)).json(),
    );
    expect(cancelled.task.status).toBe('cancelled');
  });

  it('a busy model makes the task try again after a wait, up to its limit', async () => {
    const researcher = await byKey('researcher');
    mock.options.failWith = OVERLOADED;
    const task = await createTask({ description: 'Find the notes', agentId: researcher.id });
    const waiting = await until(task.id, (d) => d.task.attempt === 2);
    expect(waiting.task).toMatchObject({ status: 'pending', runId: null });
    expect(waiting.task.earlierRuns).toHaveLength(1);
    expect(Date.parse(waiting.task.notBefore ?? '')).toBeGreaterThan(Date.now());
    expect(waiting.events.at(-1)).toMatchObject({ kind: 'retry', status: 'pending' });
    expect(waiting.events.at(-1)?.reason).toMatch(/overloaded/i);

    // Not before its time.
    await tasks.tick();
    expect((await get(task.id)).task.runId).toBeNull();

    // The model is back: the next try succeeds.
    mock.options.failWith = undefined;
    await tasks.tick(later(1));
    const done = await until(task.id, (d) => d.task.status === 'completed');
    expect(done.task.attempt).toBe(2);
    expect(done.task.result).toContain('Find the notes');
    expect(done.events.map((e) => e.kind)).toContain('retry');

    // Always busy: after the last try it fails.
    mock.options.failWith = OVERLOADED;
    const stuck = await createTask({ description: 'Busy all day', agentId: researcher.id });
    await until(stuck.id, (d) => d.task.attempt === 2 && d.task.status === 'pending');
    await tasks.tick(later(1));
    await until(stuck.id, (d) => d.task.attempt === 3 && d.task.status === 'pending');
    await tasks.tick(later(2));
    const failed = await until(stuck.id, (d) => d.task.status === 'failed');
    expect(failed.task.earlierRuns).toHaveLength(2);
    expect(failed.task.error).toMatch(/overloaded/i);
  });

  it('a task that runs past its time limit is stopped and says why', async () => {
    const researcher = await byKey('researcher');
    const task = await createTask({
      description: 'Slow research',
      agentId: researcher.id,
      timeoutMin: 1,
    });
    expect(task).toMatchObject({ status: 'running', timeoutMin: 1 });
    await tasks.tick();
    expect((await get(task.id)).task.status).toBe('running');
    await tasks.tick(later(2));
    const done = await until(task.id, (d) => d.task.status === 'failed');
    expect(done.task.endedBy).toBe('timeout');
    expect(done.task.error).toBe('Stopped: it ran longer than its time limit (1 minutes).');
    expect(done.events.at(-1)).toMatchObject({ kind: 'status', status: 'failed' });
  });

  it('a run task gets what is left of its budget', async () => {
    const researcher = await byKey('researcher');
    const task = await createTask({
      description: 'Cheap work',
      agentId: researcher.id,
      budgetUsd: 0.25,
    });
    expect(task.budgetUsd).toBe(0.25);
    const run = runResponseSchema.parse(
      (await call('GET', `/api/v1/runs/${task.runId}`)).json(),
    ).run;
    expect(run.budgetUsd).toBe(0.25);
    expect(
      (await call('POST', '/api/v1/tasks', { projectId, description: 'x', budgetUsd: 0 }))
        .statusCode,
    ).toBe(400);
  });

  it('a run cut off by a restart starts again from the queue', async () => {
    const researcher = await byKey('researcher');
    const task = await createTask({ description: 'Slow overnight work', agentId: researcher.id });
    expect(task.status).toBe('running');
    // The server stops while the run is busy, and starts again.
    await app.close();
    // As the server's start does (index.ts): runs left running were cut off.
    expect(await recoverInterruptedRuns(database.db)).toBe(1);
    await start();
    const waiting = await until(task.id, (d) => d.task.attempt === 2);
    expect(waiting.task.status).toBe('pending');
    expect(waiting.events.at(-1)?.reason).toBe('Interrupted because the server restarted.');
    await tasks.tick(later(1));
    const done = await until(task.id, (d) => d.task.status === 'completed');
    expect(done.task.result).toContain('Slow overnight work');
    // The run of the first try did not become a task of its own.
    const all = (await call('GET', '/api/v1/tasks')).json<{ tasks: unknown[] }>().tasks;
    expect(all).toHaveLength(1);
  });

  it('a schedule makes its task when it is due', async () => {
    const researcher = await byKey('researcher');
    const res = await call('POST', '/api/v1/task-schedules', {
      title: 'Morning notes',
      description: 'Sum up the notes',
      projectId,
      agentId: researcher.id,
      cron: '0 7 * * *',
      priority: 'high',
    });
    expect(res.statusCode, res.body).toBe(201);
    const schedule = taskScheduleResponseSchema.parse(res.json()).schedule;
    expect(schedule).toMatchObject({ agentName: researcher.name, enabled: true, lastRunAt: null });
    const next = new Date(schedule.nextRunAt ?? '');
    expect(next.getHours()).toBe(7);
    expect(next.getMinutes()).toBe(0);

    await tasks.tick();
    expect((await call('GET', '/api/v1/tasks')).json<{ tasks: unknown[] }>().tasks).toHaveLength(0);

    await tasks.tick(new Date(next.getTime() + 1000));
    const [made] = (await call('GET', '/api/v1/tasks')).json<{ tasks: { id: string }[] }>().tasks;
    expect(made).toBeDefined();
    const done = await until(made?.id ?? '', (d) => d.task.status === 'completed');
    expect(done.task).toMatchObject({
      title: 'Morning notes',
      priority: 'high',
      scheduleId: schedule.id,
    });
    expect(done.events[0]).toMatchObject({ kind: 'scheduled', status: 'pending' });
    const [after] = listTaskSchedulesResponseSchema.parse(
      (await call('GET', '/api/v1/task-schedules')).json(),
    ).schedules;
    expect(after?.lastRunAt).not.toBeNull();
    expect(Date.parse(after?.nextRunAt ?? '')).toBeGreaterThan(next.getTime());

    // Off: it is not due any more; a wrong cron is refused; it can be deleted.
    const off = taskScheduleResponseSchema.parse(
      (await call('PATCH', `/api/v1/task-schedules/${schedule.id}`, { enabled: false })).json(),
    ).schedule;
    expect(off.nextRunAt).toBeNull();
    expect(
      (await call('PATCH', `/api/v1/task-schedules/${schedule.id}`, { cron: 'every day' }))
        .statusCode,
    ).toBe(400);
    expect((await call('DELETE', `/api/v1/task-schedules/${schedule.id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/v1/task-schedules/${schedule.id}`)).statusCode).toBe(404);
  });
});
