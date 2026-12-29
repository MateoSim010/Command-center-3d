import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import type { AgentRun, Decision, DecisionEvent, ProjectOverview } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 5 · M32: the Decision Registry, its rules, and decisions in prompts. */

type Failure = { error: { code: string; message: string } };

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;

const resultsOf = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  ).length;

/** An agent that reads the registry, proposes a decision, and answers. */
const proposer = (body: MockRequestBody): MockTurn => {
  const n = resultsOf(body);
  if (n === 0) return { toolUses: [{ name: 'list_decisions', input: {} }] };
  if (n === 1) {
    return {
      toolUses: [
        {
          name: 'propose_decision',
          input: {
            title: 'Use SQLite for the cache',
            decision: 'Cache results in SQLite.',
            reasons: 'No extra service to run.',
            alternatives: [{ option: 'Redis', reason: 'Another service to keep running.' }],
          },
        },
      ],
    };
  }
  return { text: 'Proposed a cache decision.' };
};

describe.skipIf(!TEST_DATABASE_URL)('decision registry (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    mock = await startMockAnthropic({ turn: proposer, reply: () => ['Noted.'] });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    projectId = (await call('POST', '/api/v1/projects', { name: 'Shop' })).json<{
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
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: auth,
      ...(payload !== undefined && { payload: payload as Record<string, unknown> }),
    });
  }

  const create = async (body: Record<string, unknown>) =>
    (await call('POST', `/api/v1/projects/${projectId}/decisions`, body)).json<{
      decision: Decision;
    }>().decision;
  const status = (id: string, s: string, note?: string) =>
    call('POST', `/api/v1/decisions/${id}/status`, { status: s, ...(note && { note }) });
  const detail = async (id: string) =>
    (await call('GET', `/api/v1/decisions/${id}`)).json<{
      decision: Decision;
      events: DecisionEvent[];
    }>();

  it('moves a decision through its states and keeps every change', async () => {
    const d = await create({
      title: 'Payments provider',
      context: 'We need card payments in the Netherlands.',
      decision: 'Use Mollie.',
      reasons: 'iDEAL and cards, Dutch support.',
      alternatives: [{ option: 'Stripe', reason: 'iDEAL fees are higher.' }],
    });
    expect(d).toMatchObject({ status: 'proposed', source: { kind: 'user' }, decidedAt: null });

    // Before it is decided, it can be edited; the earlier value is kept.
    const edited = await call('PATCH', `/api/v1/decisions/${d.id}`, {
      decision: 'Use Mollie for iDEAL and cards.',
    });
    expect(edited.json<{ decision: Decision }>().decision.decision).toBe(
      'Use Mollie for iDEAL and cards.',
    );

    expect((await status(d.id, 'under_review')).statusCode).toBe(200);
    expect((await status(d.id, 'approved', 'Fits the budget')).statusCode).toBe(200);

    // Decided: the content is fixed, and it cannot go back to proposed.
    const fixed = await call('PATCH', `/api/v1/decisions/${d.id}`, { decision: 'Use Stripe.' });
    expect(fixed.statusCode).toBe(409);
    expect(fixed.json<Failure>().error.code).toBe('decision_fixed');
    const back = await status(d.id, 'proposed');
    expect(back.json<Failure>().error.code).toBe('invalid_transition');
    expect((await status(d.id, 'superseded')).statusCode).toBe(400);

    const { decision, events } = await detail(d.id);
    expect(decision.status).toBe('approved');
    expect(decision.decidedAt).not.toBeNull();
    expect(events.map((e) => [e.kind, e.toStatus])).toEqual([
      ['created', 'proposed'],
      ['edited', null],
      ['status', 'under_review'],
      ['status', 'approved'],
    ]);
    expect(events[1]?.changes).toEqual({ decision: 'Use Mollie.' });
    expect(events[3]?.note).toBe('Fits the budget');
  });

  it('supersedes an approved decision with a new one, linked both ways', async () => {
    const old = await create({ title: 'Hosting', decision: 'Host on a VPS.', status: 'approved' });
    expect(old.status).toBe('approved');
    const proposed = await create({ title: 'Logo', decision: 'Blue logo.' });
    expect(
      (
        await call('POST', `/api/v1/decisions/${proposed.id}/supersede`, {
          title: 'x',
          decision: 'y',
        })
      ).statusCode,
    ).toBe(409);

    const res = await call('POST', `/api/v1/decisions/${old.id}/supersede`, {
      title: 'Hosting',
      decision: 'Host on Vercel.',
      reasons: 'No server to maintain.',
      note: 'The VPS needed too much care',
    });
    expect(res.statusCode).toBe(201);
    const replacement = res.json<{ decision: Decision }>().decision;
    expect(replacement).toMatchObject({ status: 'approved', supersedes: old.id });
    const { decision: was } = await detail(old.id);
    expect(was).toMatchObject({ status: 'superseded', supersededBy: replacement.id });
    expect((await status(old.id, 'approved')).statusCode).toBe(409);

    const list = (
      await call('GET', `/api/v1/projects/${projectId}/decisions?status=approved`)
    ).json<{ decisions: Decision[] }>().decisions;
    expect(list.map((x) => x.decision)).toEqual(['Host on Vercel.']);
  });

  it('tells chats and agents the approved decisions, and agents can only propose', async () => {
    await create({ title: 'Hosting', decision: 'Host on Vercel.', status: 'approved' });
    await create({ title: 'Colour', decision: 'Green.', status: 'proposed' });

    // A project chat gets the approved decisions in its instructions; proposed ones are left out.
    const conv = (await call('POST', '/api/v1/conversations', { projectId, title: 'Plan' })).json<{
      conversation: { id: string };
    }>().conversation.id;
    await call('POST', `/api/v1/conversations/${conv}/messages`, { content: 'Where do we host?' });
    await call('POST', `/api/v1/conversations/${conv}/respond`, { useNotes: false });
    const chat = mock.requests.find((r) => !r.tools?.length);
    expect(JSON.stringify(chat?.system)).toContain('Hosting: Host on Vercel.');
    expect(JSON.stringify(chat?.system)).not.toContain('Green.');

    // An agent with the decision tools reads them and proposes; it cannot approve.
    const agent = (
      await call('POST', '/api/v1/agents', {
        name: 'Architect',
        instructions: 'Propose decisions.',
        tools: ['list_decisions', 'propose_decision'],
      })
    ).json<{ agent: { id: string } }>().agent.id;
    const runId = (
      await call('POST', `/api/v1/agents/${agent}/runs`, { projectId, task: 'Pick a cache' })
    ).json<{ run: AgentRun }>().run.id;
    let run: AgentRun | undefined;
    for (let i = 0; i < 200; i++) {
      run = (await call('GET', `/api/v1/runs/${runId}`)).json<{ run: AgentRun }>().run;
      if (run.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(run?.status).toBe('succeeded');
    const agentTurn = mock.requests.find((r) => r.tools?.length);
    expect(JSON.stringify(agentTurn?.system)).toContain('Hosting: Host on Vercel.');
    const listed = JSON.stringify(mock.requests.at(-1)?.messages);
    expect(listed).toContain('approved · Hosting');

    const proposedByAgent = (
      await call('GET', `/api/v1/projects/${projectId}/decisions?status=proposed`)
    )
      .json<{ decisions: Decision[] }>()
      .decisions.find((d) => d.title === 'Use SQLite for the cache');
    expect(proposedByAgent).toMatchObject({
      source: { kind: 'agent_run', id: runId },
      alternatives: [{ option: 'Redis', reason: 'Another service to keep running.' }],
    });

    // Waiting decisions show under "needs you" on the project overview.
    const overview = (await call('GET', `/api/v1/projects/${projectId}/overview`)).json<{
      overview: ProjectOverview;
    }>().overview;
    expect(overview.attention.filter((a) => a.kind === 'proposed_decision')).toHaveLength(2);
  });

  it('keeps decisions to their owner and project', async () => {
    const d = await create({ title: 'A', decision: 'B' });
    const other = await app.inject({ method: 'GET', url: `/api/v1/decisions/${d.id}` });
    expect(other.statusCode).toBe(401);
    const missing = await call('GET', `/api/v1/projects/${crypto.randomUUID()}/decisions`);
    expect(missing.statusCode).toBe(404);
  });
});
