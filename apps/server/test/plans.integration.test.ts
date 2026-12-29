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
  listPlansResponseSchema,
  type Plan,
  type PlanDetail,
  planDetailResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recoverInterruptedPlans } from '../src/modules/agents/plans.js';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 3 · M14: the orchestrator drafts a plan, the owner edits and approves it, steps run as
 * agent runs (independent ones in parallel, dependent ones with earlier results). Mock Claude.
 * The merge gate for steps that change code is tested in agent-workspaces.integration.test.ts.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;
/** The orchestrator's answer (requests offering propose_plan). */
let planner: (body: MockRequestBody) => MockTurn;
/** Answers of the steps' agent runs. */
let worker: (task: string) => MockTurn;

const firstUserText = (body: MockRequestBody) => {
  const first = body.messages[0]?.content;
  if (typeof first === 'string') return first;
  return (first ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => String(b.text))
    .join('\n');
};

describe.skipIf(!TEST_DATABASE_URL)('plans (integration, mock Claude)', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    await database.reset();
    planner = () => ({ text: 'No plan.' });
    worker = (task) => ({ text: `Result for: ${task.split('\n')[0]}` });
    mock = await startMockAnthropic({
      turn: (body) =>
        body.tools?.some((t) => t.name === 'propose_plan')
          ? planner(body)
          : worker(firstUserText(body)),
    });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    // These tests follow the approval of drafts; plans that start by themselves are in
    // tasks.integration.test.ts (M54).
    await call('PATCH', '/api/v1/settings', { autoStartPlans: false });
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
  const agents = async () =>
    listAgentsResponseSchema.parse((await call('GET', '/api/v1/agents')).json()).agents;
  const byKey = async (key: string) => (await agents()).find((a) => a.builtin === key) as Agent;
  const get = async (id: string) =>
    planDetailResponseSchema.parse((await call('GET', `/api/v1/plans/${id}`)).json());

  async function until(id: string, done: (d: PlanDetail) => boolean): Promise<PlanDetail> {
    for (let i = 0; i < 400; i++) {
      const d = await get(id);
      if (done(d)) return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`plan did not get there: ${JSON.stringify(await get(id))}`);
  }
  async function create(goal = 'Prepare the relaunch', extra: object = {}) {
    const res = await call('POST', '/api/v1/plans', { projectId, goal, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ plan: Plan }>().plan;
  }

  async function proposeThreeSteps() {
    const researcher = await byKey('researcher');
    const reader = await byKey('code_reader');
    const reviewer = await byKey('reviewer');
    planner = () => ({
      toolUses: [
        {
          name: 'propose_plan',
          input: {
            summary: 'Research and read the code in parallel, then review both.',
            steps: [
              {
                title: 'Research',
                agent_id: researcher.id,
                task: 'Find the notes',
                depends_on: [],
              },
              { title: 'Read code', agent_id: reader.id, task: 'Read the code', depends_on: [] },
              {
                title: 'Review',
                agent_id: reviewer.id,
                task: 'Review the findings',
                depends_on: [1, 2],
              },
            ],
          },
        },
      ],
    });
    return { researcher, reader, reviewer };
  }

  it('drafts a plan, runs independent steps in parallel and passes results on', async () => {
    const { researcher, reviewer } = await proposeThreeSteps();
    const created = await create();
    expect(created.status).toBe('planning');

    const draft = await until(created.id, (d) => d.plan.status !== 'planning');
    expect(draft.plan).toMatchObject({
      status: 'draft',
      summary: 'Research and read the code in parallel, then review both.',
      projectName: 'Relaunch',
    });
    expect(draft.plan.model).toBeTruthy();
    expect(draft.steps.map((s) => [s.title, s.agentName, s.dependsOn, s.status])).toEqual([
      ['Research', 'Researcher', [], 'waiting'],
      ['Read code', 'Code reader', [], 'waiting'],
      ['Review', 'Reviewer', [0, 1], 'waiting'],
    ]);
    // The orchestrator saw the agents it may choose from, and nothing ran before approval.
    expect(JSON.stringify(mock.requests[0]?.system)).toContain(`${researcher.id} · Researcher`);
    expect(JSON.stringify(mock.requests[0]?.system)).toContain('No repository is chosen');
    expect(JSON.stringify(mock.requests[0]?.system)).toContain('Researcher · ');
    expect(JSON.stringify(mock.requests[0]?.system)).toContain('no runs yet');
    expect(mock.requests).toHaveLength(1);

    const approved = await call('POST', `/api/v1/plans/${created.id}/approve`);
    expect(approved.statusCode, approved.body).toBe(200);
    const started = planDetailResponseSchema.parse(approved.json());
    // Both independent steps started at once; the review waits for them.
    expect(started.steps.map((s) => s.run !== null)).toEqual([true, true, false]);
    expect(started.steps[2]?.status).toBe('waiting');

    const done = await until(created.id, (d) => d.plan.status !== 'running');
    expect(done.plan.status).toBe('succeeded');
    expect(done.plan.finishedAt).toBeTruthy();
    expect(done.steps.map((s) => s.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    expect(done.steps[2]?.run?.agentId).toBe(reviewer.id);

    // The review's task carries the results of the steps it depends on.
    const reviewTask = mock.requests.map(firstUserText).find((t) => t.startsWith('Review'));
    expect(reviewTask).toContain('Results of earlier steps');
    expect(reviewTask).toContain('## Step 1: Research\nResult for: Find the notes');
    expect(reviewTask).toContain('## Step 2: Read code\nResult for: Read the code');

    const list = listPlansResponseSchema.parse((await call('GET', '/api/v1/plans')).json());
    expect(list.plans.map((p) => p.id)).toEqual([created.id]);
    const audit = (await call('GET', '/api/v1/audit-events?category=plan&limit=50')).json<{
      events: { action: string }[];
    }>().events;
    expect(audit.map((e) => e.action)).toEqual(
      expect.arrayContaining(['plan.create', 'plan.approve', 'plan.finish']),
    );
  });

  it('the owner can edit a draft; invalid steps are refused', async () => {
    const { researcher } = await proposeThreeSteps();
    const { id } = await create();
    await until(id, (d) => d.plan.status === 'draft');
    const developer = await byKey('developer');

    const put = (steps: object[]) => call('PUT', `/api/v1/plans/${id}/steps`, { steps });
    const code = (res: Awaited<ReturnType<typeof put>>) =>
      res.json<{ error: { code: string } }>().error.code;

    const forward = await put([
      { title: 'A', agentId: researcher.id, task: 'a', dependsOn: [1] },
      { title: 'B', agentId: researcher.id, task: 'b' },
    ]);
    expect(forward.statusCode).toBe(400);
    const unknown = await put([
      { title: 'A', agentId: '00000000-0000-4000-8000-000000000000', task: 'a' },
    ]);
    expect(code(unknown)).toBe('unknown_agent');
    const writes = await put([{ title: 'A', agentId: developer.id, task: 'a' }]);
    expect(code(writes)).toBe('repository_required');

    const edited = await put([{ title: 'Only research', agentId: researcher.id, task: 'Look' }]);
    expect(edited.statusCode, edited.body).toBe(200);
    expect(planDetailResponseSchema.parse(edited.json()).steps).toMatchObject([
      { title: 'Only research', agentName: 'Researcher', dependsOn: [] },
    ]);

    await call('POST', `/api/v1/plans/${id}/approve`);
    const late = await put([{ title: 'X', agentId: researcher.id, task: 'x' }]);
    expect(code(late)).toBe('not_draft');
    const again = await call('POST', `/api/v1/plans/${id}/approve`);
    expect(code(again)).toBe('not_draft');
    expect((await until(id, (d) => d.plan.status !== 'running')).plan.status).toBe('succeeded');
  });

  it('a step that cannot run skips the steps that depend on it', async () => {
    const custom = (
      await call('POST', '/api/v1/agents', {
        name: 'Temp',
        instructions: 'Help.',
        tools: ['list_project_folders'],
      })
    ).json<{ agent: Agent }>().agent;
    const researcher = await byKey('researcher');
    planner = () => ({
      toolUses: [
        {
          name: 'propose_plan',
          input: {
            summary: 'Two branches.',
            steps: [
              { title: 'Temp work', agent_id: custom.id, task: 'temp', depends_on: [] },
              { title: 'Follow-up', agent_id: researcher.id, task: 'follow', depends_on: [1] },
              { title: 'Independent', agent_id: researcher.id, task: 'alone', depends_on: [] },
            ],
          },
        },
      ],
    });
    const { id } = await create();
    await until(id, (d) => d.plan.status === 'draft');
    await call('DELETE', `/api/v1/agents/${custom.id}`);
    await call('POST', `/api/v1/plans/${id}/approve`);

    const done = await until(id, (d) => d.plan.status !== 'running');
    expect(done.plan.status).toBe('failed');
    expect(done.steps.map((s) => [s.status, s.note])).toEqual([
      ['failed', 'Its agent was deleted.'],
      ['skipped', 'Skipped: step 1 did not succeed.'],
      ['succeeded', null],
    ]);
  });

  it('a planner that proposes nothing usable fails the plan with a clear message', async () => {
    planner = () => ({ text: 'I would rather not.' });
    const { id } = await create();
    const done = await until(id, (d) => d.plan.status !== 'planning');
    expect(done.plan.status).toBe('failed');
    expect(done.plan.error).toContain('did not propose a usable plan');
    expect(done.steps).toHaveLength(0);

    planner = () => ({
      toolUses: [
        {
          name: 'propose_plan',
          input: {
            summary: 'Bad agent.',
            steps: [{ title: 'X', agent_id: 'not-an-agent', task: 'x', depends_on: [] }],
          },
        },
      ],
    });
    const second = await create();
    const failed = await until(second.id, (d) => d.plan.status !== 'planning');
    expect(failed.plan.error).toContain('do not fit your agents');
  });

  it('canceling stops running steps and keeps the rest from starting', async () => {
    await proposeThreeSteps();
    worker = () => ({ text: 'slow', delayMs: 5000 });
    const { id } = await create();
    await until(id, (d) => d.plan.status === 'draft');
    await call('POST', `/api/v1/plans/${id}/approve`);
    await until(id, (d) => d.steps[0]?.run?.status === 'running');

    const res = await call('POST', `/api/v1/plans/${id}/cancel`);
    expect(res.statusCode, res.body).toBe(200);
    const canceled = planDetailResponseSchema.parse(res.json());
    expect(canceled.plan.status).toBe('canceled');
    expect(canceled.steps.map((s) => s.status)).toEqual(['canceled', 'canceled', 'canceled']);

    const settled = await until(id, (d) => d.steps.every((s) => s.run?.status !== 'running'));
    expect(settled.steps[0]?.run?.status).toBe('stopped');
    expect(settled.steps[2]?.run).toBeNull();
    const twice = await call('POST', `/api/v1/plans/${id}/cancel`);
    expect(twice.json<{ error: { code: string } }>().error.code).toBe('not_active');
  });

  it('plans are private, need a project of the owner, and drafting does not survive a restart', async () => {
    const missing = await call('POST', '/api/v1/plans', {
      projectId: '00000000-0000-4000-8000-000000000000',
      goal: 'x',
    });
    expect(missing.statusCode).toBe(404);

    planner = () => ({ text: 'thinking', delayMs: 2000 });
    const { id } = await create();
    const [other] = await database.sql<
      { id: string }[]
    >`insert into users (email, password_hash, display_name)
      values ('other@example.com', 'x', 'Other') returning id`;
    const [foreign] = await database.sql<
      { id: string }[]
    >`insert into plans (owner_id, goal, status)
      values (${other?.id ?? ''}, 'theirs', 'draft') returning id`;
    expect((await call('GET', `/api/v1/plans/${foreign?.id}`)).statusCode).toBe(404);
    expect((await call('POST', `/api/v1/plans/${foreign?.id}/approve`)).statusCode).toBe(404);
    expect(
      listPlansResponseSchema.parse((await call('GET', '/api/v1/plans')).json()).plans,
    ).toHaveLength(1);

    expect(await recoverInterruptedPlans(database.db)).toBe(1);
    const after = await get(id);
    expect(after.plan.status).toBe('failed');
    expect(after.plan.error).toContain('server restarted');
  });
});
