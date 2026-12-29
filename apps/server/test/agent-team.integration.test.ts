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
  type PlanDetail,
  planDetailResponseSchema,
  taskDetailResponseSchema,
  taskResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 10 · M55: the agent team. Marketing, Data analyst and Personal assistant are built in;
 * their tools see the owner's tasks, project overviews and content calendar. An agent can be
 * paused (its plan steps wait) and resumed; a waiting step can go to another agent; a failed or
 * cancelled task can start again. Mock Claude.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;
let planner: (body: MockRequestBody) => MockTurn;
let worker: (body: MockRequestBody) => MockTurn;

const firstUserText = (body: MockRequestBody) => {
  const first = body.messages[0]?.content;
  if (typeof first === 'string') return first;
  return (first ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => String(b.text))
    .join('\n');
};
/** Results of tools so far in this run, newest last. */
const toolResults = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  );

describe.skipIf(!TEST_DATABASE_URL)('the agent team (integration, mock Claude)', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    await database.reset();
    planner = () => ({ text: 'No plan.' });
    worker = (body) => ({ text: `Result for: ${firstUserText(body).split('\n')[0]}` });
    mock = await startMockAnthropic({
      turn: (body) =>
        body.tools?.some((t) => t.name === 'propose_plan') ? planner(body) : worker(body),
    });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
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
  const plan = async (id: string) =>
    planDetailResponseSchema.parse((await call('GET', `/api/v1/plans/${id}`)).json());
  async function untilPlan(id: string, done: (d: PlanDetail) => boolean) {
    for (let i = 0; i < 400; i++) {
      const d = await plan(id);
      if (done(d)) return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`plan did not get there: ${JSON.stringify(await plan(id))}`);
  }
  async function untilRun(id: string) {
    for (let i = 0; i < 400; i++) {
      const res = (await call('GET', `/api/v1/runs/${id}`)).json<{
        run: { status: string; result: string | null };
        events: { kind: string; tool: string | null; output: string | null }[];
      }>();
      if (res.run.status !== 'running') return res;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('run did not end');
  }
  async function startRun(agent: Agent, task: string) {
    const res = await call('POST', `/api/v1/agents/${agent.id}/runs`, { projectId, task });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ run: { id: string } }>().run.id;
  }

  it('Marketing, Data analyst and Personal assistant are built in, with their tools', async () => {
    const marketing = await byKey('marketing');
    expect(marketing.tools).toEqual(
      expect.arrayContaining(['marketing_calendar', 'draft_marketing_item', 'marketing_numbers']),
    );
    expect((await byKey('data_analyst')).tools).toContain('table_summary');
    expect((await byKey('assistant')).tools).toEqual(
      expect.arrayContaining(['list_tasks', 'project_overview']),
    );
    // None of them changes files, uses the screen or another app: their plans may start alone.
    for (const a of [marketing, await byKey('data_analyst'), await byKey('assistant')]) {
      expect(a.tools.some((t) => t.startsWith('desktop_') || t === 'write_file')).toBe(false);
      expect(a.pausedAt).toBeNull();
    }
  });

  it('the Marketing agent drafts posts; the numbers only when the owner allowed it', async () => {
    worker = (body) => {
      const done = toolResults(body).length;
      if (done === 0) return { toolUses: [{ name: 'marketing_numbers', input: {} }] };
      if (done === 1) {
        return {
          toolUses: [
            {
              name: 'draft_marketing_item',
              input: {
                title: 'Rooster in 5 minuten',
                channel: 'linkedin',
                body: 'Zo maak je je rooster.',
                planned_for: '2027-01-05',
              },
            },
          ],
        };
      }
      return { text: 'Drafted one post.' };
    };
    const runId = await startRun(await byKey('marketing'), 'Plan the posts for January');
    const { run, events } = await untilRun(runId);
    expect(run.status).toBe('succeeded');
    const numbers = events.find((e) => e.tool === 'marketing_numbers');
    expect(numbers?.output).toContain('has not allowed agents to read the product numbers');

    const items = (await call('GET', '/api/v1/marketing/items')).json<{
      items: { title: string; status: string; notes: string; plannedFor: string | null }[];
    }>().items;
    expect(items).toEqual([
      expect.objectContaining({
        title: 'Rooster in 5 minuten',
        status: 'draft',
        plannedFor: '2027-01-05',
      }),
    ]);
    expect(items[0]?.notes).toContain('Drafted by an agent');
    const audit = (await call('GET', '/api/v1/audit-events?limit=50')).json<{
      events: { action: string; actorType: string }[];
    }>().events;
    expect(audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'marketing.item_draft', actorType: 'agent' }),
      ]),
    );

    // Allowing it is the owner's choice, on the Marketing page.
    const settings = await call('PATCH', '/api/v1/marketing/settings', { agentsReadNumbers: true });
    expect(settings.json<{ settings: { agentsReadNumbers: boolean } }>().settings).toMatchObject({
      agentsReadNumbers: true,
    });
  });

  it('the Personal assistant sees the tasks and what needs the owner', async () => {
    const researcher = await byKey('researcher');
    const first = await startRun(researcher, 'Compare hosting options');
    await untilRun(first);
    worker = (body) => {
      const done = toolResults(body).length;
      if (done === 0) return { toolUses: [{ name: 'list_tasks', input: { open_only: false } }] };
      if (done === 1) {
        return { toolUses: [{ name: 'project_overview', input: { scope: 'all_projects' } }] };
      }
      return { text: 'All quiet.' };
    };
    const { events } = await untilRun(
      await startRun(await byKey('assistant'), 'What needs me today?'),
    );
    const tasks = events.find((e) => e.tool === 'list_tasks')?.output ?? '';
    expect(tasks).toContain('- Compare hosting options · completed · priority normal · Relaunch');
    const overview = events.find((e) => e.tool === 'project_overview')?.output ?? '';
    expect(overview).toContain('## Relaunch');
    expect(overview).toContain('Needs the owner:');
  });

  it('a paused agent starts no work; its plan step waits, then goes on', async () => {
    const researcher = await byKey('researcher');
    const reviewer = await byKey('reviewer');
    planner = () => ({
      toolUses: [
        {
          name: 'propose_plan',
          input: {
            summary: 'Research.',
            steps: [
              { title: 'Research', agent_id: researcher.id, task: 'Find notes', depends_on: [] },
              { title: 'Check', agent_id: reviewer.id, task: 'Check it', depends_on: [1] },
            ],
          },
        },
      ],
    });
    const created = (await call('POST', '/api/v1/plans', { projectId, goal: 'Prepare' })).json<{
      plan: { id: string };
    }>().plan;
    await untilPlan(created.id, (d) => d.plan.status === 'draft');

    const paused = await call('POST', `/api/v1/agents/${researcher.id}/pause`);
    expect(paused.json<{ agent: Agent }>().agent.pausedAt).not.toBeNull();
    const refused = await call('POST', `/api/v1/agents/${researcher.id}/runs`, {
      projectId,
      task: 'Anything',
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: { code: string } }>().error.code).toBe('agent_paused');

    await call('POST', `/api/v1/plans/${created.id}/approve`);
    const waiting = await untilPlan(created.id, (d) => d.steps[0]?.note !== null);
    expect(waiting.steps[0]).toMatchObject({
      status: 'waiting',
      note: 'Waiting: Researcher is paused.',
    });

    // The waiting step goes to another agent; the started one cannot move any more.
    const reader = await byKey('code_reader');
    const moved = await call(
      'PUT',
      `/api/v1/plans/${created.id}/steps/${waiting.steps[0]?.id}/agent`,
      {
        agentId: reader.id,
      },
    );
    expect(moved.statusCode, moved.body).toBe(200);
    const done = await untilPlan(created.id, (d) => d.plan.status === 'succeeded');
    expect(done.steps.map((s) => s.agentName)).toEqual(['Code reader', 'Reviewer']);
    const late = await call('PUT', `/api/v1/plans/${created.id}/steps/${done.steps[0]?.id}/agent`, {
      agentId: researcher.id,
    });
    expect(late.statusCode).toBe(409);

    const resumed = await call('POST', `/api/v1/agents/${researcher.id}/resume`);
    expect(resumed.json<{ agent: Agent }>().agent.pausedAt).toBeNull();
    const audit = (await call('GET', '/api/v1/audit-events?category=agent&limit=50')).json<{
      events: { action: string }[];
    }>().events;
    expect(audit.map((e) => e.action)).toEqual(
      expect.arrayContaining(['agent.pause', 'agent.resume']),
    );
  });

  it('resuming an agent lets its waiting step start', async () => {
    const researcher = await byKey('researcher');
    planner = () => ({
      toolUses: [
        {
          name: 'propose_plan',
          input: {
            summary: 'Research.',
            steps: [{ title: 'Research', agent_id: researcher.id, task: 'Find', depends_on: [] }],
          },
        },
      ],
    });
    const created = (await call('POST', '/api/v1/plans', { projectId, goal: 'Prepare' })).json<{
      plan: { id: string };
    }>().plan;
    await untilPlan(created.id, (d) => d.plan.status === 'draft');
    await call('POST', `/api/v1/agents/${researcher.id}/pause`);
    await call('POST', `/api/v1/plans/${created.id}/approve`);
    await untilPlan(created.id, (d) => d.steps[0]?.note !== null);
    await call('POST', `/api/v1/agents/${researcher.id}/resume`);
    const done = await untilPlan(created.id, (d) => d.plan.status === 'succeeded');
    expect(done.steps[0]?.status).toBe('succeeded');
  });

  it('a cancelled task starts again, by another agent', async () => {
    const researcher = await byKey('researcher');
    worker = () => ({ text: 'slow', delayMs: 30_000 });
    const res = await call('POST', '/api/v1/tasks', {
      projectId,
      description: 'Compare hosting options',
      agentId: researcher.id,
      priority: 'high',
    });
    const task = taskResponseSchema.parse(res.json()).task;
    expect((await call('POST', `/api/v1/tasks/${task.id}/cancel`)).statusCode).toBe(200);
    // The run is told to stop; it ends a moment later.
    await expect
      .poll(
        async () =>
          taskDetailResponseSchema.parse((await call('GET', `/api/v1/tasks/${task.id}`)).json())
            .task.status,
        { timeout: 4000 },
      )
      .toBe('cancelled');

    worker = (body) => ({ text: `Result for: ${firstUserText(body).split('\n')[0]}` });
    const reader = await byKey('code_reader');
    const again = await call('POST', `/api/v1/tasks/${task.id}/retry`, { agentId: reader.id });
    expect(again.statusCode, again.body).toBe(201);
    const next = taskResponseSchema.parse(again.json()).task;
    expect(next).toMatchObject({
      title: 'Compare hosting options',
      priority: 'high',
      agents: ['Code reader'],
    });
    expect(next.id).not.toBe(task.id);
    // A task that is still going cannot start again.
    expect((await call('POST', `/api/v1/tasks/${next.id}/retry`, {})).statusCode).toBe(409);
  });
});
