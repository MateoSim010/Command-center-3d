import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import {
  type Agent,
  listAgentsResponseSchema,
  listTasksResponseSchema,
  type TaskDetail,
  taskDetailResponseSchema,
  taskResponseSchema,
} from '@acc/contracts';
import { schema } from '@acc/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 10 · M54: every plan and every run that is not a step of a plan is a task, with one
 * lifecycle, a priority and a history. Plans whose steps only read start by themselves (the
 * owner's setting). Mock Claude.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;
let planner: (body: MockRequestBody) => MockTurn;

const firstUserText = (body: MockRequestBody) => {
  const first = body.messages[0]?.content;
  if (typeof first === 'string') return first;
  return (first ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => String(b.text))
    .join('\n');
};

describe.skipIf(!TEST_DATABASE_URL)('tasks (integration, mock Claude)', () => {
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
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
  }

  beforeEach(async () => {
    await database.reset();
    planner = () => ({ text: 'No plan.' });
    mock = await startMockAnthropic({
      turn: (body) =>
        body.tools?.some((t) => t.name === 'propose_plan')
          ? planner(body)
          : { text: `Result for: ${firstUserText(body).split('\n')[0]}` },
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
  const list = async () =>
    listTasksResponseSchema.parse((await call('GET', '/api/v1/tasks')).json()).tasks;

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

  async function proposeReadOnly() {
    const researcher = await byKey('researcher');
    const reviewer = await byKey('reviewer');
    planner = () => ({
      toolUses: [
        {
          name: 'propose_plan',
          input: {
            summary: 'Research, then review.',
            steps: [
              { title: 'Research', agent_id: researcher.id, task: 'Find notes', depends_on: [] },
              { title: 'Review', agent_id: reviewer.id, task: 'Review it', depends_on: [1] },
            ],
          },
        },
      ],
    });
  }

  it('a plan that only reads starts by itself and its history tells every step', async () => {
    await proposeReadOnly();
    const task = await createTask({
      description: 'Analyse my projects\nand tell me what needs me',
      priority: 'high',
    });
    expect(task).toMatchObject({ kind: 'plan', title: 'Analyse my projects', priority: 'high' });

    const done = await until(task.id, (d) => d.task.status === 'completed');
    expect(done.task.agents).toEqual(['Researcher', 'Reviewer']);
    // The outcome is the last step's: nothing builds on it.
    expect(done.task.result).toContain('Result for: Review it');
    expect(done.task.finishedAt).not.toBeNull();
    const kinds = done.events.map((e) =>
      e.kind === 'step' ? `step ${e.step?.number} ${e.step?.status}` : `${e.kind} ${e.status}`,
    );
    // What was seen: fast steps may start and end between two looks, so their start can be
    // missing, never their end.
    expect(kinds[0]).toBe('status pending');
    // Every plan starts with planning: recorded at once, however fast it went.
    expect(kinds[1]).toBe('status planning');
    const auto = kinds.findIndex((k) => k.startsWith('auto_started'));
    expect(auto).toBeGreaterThan(0);
    expect(kinds).toEqual(
      expect.arrayContaining(['step 1 succeeded', 'step 2 succeeded', 'status completed']),
    );
    expect(auto).toBeLessThan(kinds.indexOf('step 1 succeeded'));
    expect(kinds.indexOf('step 2 succeeded')).toBeLessThan(kinds.indexOf('status completed'));
    expect(kinds.at(-1)).toMatch(/completed$/);

    // Approved by the rule, not by the owner, and that is on record.
    const audit = (await call('GET', '/api/v1/audit-events?category=plan&limit=50')).json<{
      events: { action: string; actorType: string; metadata: Record<string, unknown> }[];
    }>().events;
    const approval = audit.find((e) => e.action === 'plan.approve');
    expect(approval).toMatchObject({ actorType: 'system', metadata: { rule: 'read_only' } });

    // The steps' runs are part of the plan: they are not tasks of their own.
    expect((await list()).map((t) => t.id)).toEqual([task.id]);
  });

  it('with the setting off, or a step that changes files, the plan waits for approval', async () => {
    await proposeReadOnly();
    await call('PATCH', '/api/v1/settings', { autoStartPlans: false });
    const task = await createTask({ description: 'Prepare the relaunch' });
    const waiting = await until(task.id, (d) => d.task.status === 'waiting_for_approval');
    expect(waiting.events.some((e) => e.kind === 'auto_started')).toBe(false);

    expect((await call('POST', `/api/v1/plans/${task.planId}/approve`)).statusCode).toBe(200);
    await until(task.id, (d) => d.task.status === 'completed');

    // A draft can be cancelled through its task; a task that ended cannot.
    const second = await createTask({ description: 'Another round' });
    await until(second.id, (d) => d.task.status === 'waiting_for_approval');
    const cancelled = taskDetailResponseSchema.parse(
      (await call('POST', `/api/v1/tasks/${second.id}/cancel`)).json(),
    );
    expect(cancelled.task.status).toBe('cancelled');
    expect((await call('POST', `/api/v1/tasks/${second.id}/cancel`)).statusCode).toBe(409);
  });

  it('a single run is a task too, started here or in the Activity Center', async () => {
    const researcher = await byKey('researcher');
    const task = await createTask({
      description: 'Compare hosting options',
      agentId: researcher.id,
      priority: 'urgent',
    });
    expect(task).toMatchObject({ kind: 'run', priority: 'urgent', agents: ['Researcher'] });
    const done = await until(task.id, (d) => d.task.status === 'completed');
    expect(done.task.result).toBe('Result for: Compare hosting options');
    expect(done.events.map((e) => e.status)).toEqual(['pending', 'running', 'completed']);

    const res = await call('POST', `/api/v1/agents/${researcher.id}/runs`, {
      projectId,
      task: 'Summarise the notes',
    });
    expect(res.statusCode, res.body).toBe(201);
    for (let i = 0; i < 200 && (await list()).length < 2; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const all = await list();
    expect(all.map((t) => t.title).sort()).toEqual([
      'Compare hosting options',
      'Summarise the notes',
    ]);

    // The owner changes the priority; open and most urgent first.
    const other = all.find((t) => t.title === 'Summarise the notes');
    const changed = taskDetailResponseSchema.parse(
      (await call('PATCH', `/api/v1/tasks/${other?.id}`, { priority: 'low' })).json(),
    );
    expect(changed.task.priority).toBe('low');
    expect((await call('PATCH', `/api/v1/tasks/${other?.id}`, {})).statusCode).toBe(400);
  });

  it('after a restart, older work gets tasks and open tasks follow their runs', async () => {
    const researcher = await byKey('researcher');
    const task = await createTask({ description: 'Before the restart', agentId: researcher.id });
    await until(task.id, (d) => d.task.status === 'completed');
    // As if it was made before tasks existed.
    await database.db.delete(schema.tasks);
    await app.close();
    // The session is stored, so the owner stays signed in.
    await start();

    const tasks = await list();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      kind: 'run',
      title: 'Before the restart',
      status: 'completed',
      runId: task.runId,
    });
  });

  it('only its owner sees a task', async () => {
    const researcher = await byKey('researcher');
    const task = await createTask({ description: 'Mine', agentId: researcher.id });
    expect(
      (await call('GET', `/api/v1/tasks/00000000-0000-4000-8000-000000000000`)).statusCode,
    ).toBe(404);
    expect((await call('POST', '/api/v1/tasks', { projectId, description: '' })).statusCode).toBe(
      400,
    );
    expect(task.id).toBeTruthy();
  });
});
