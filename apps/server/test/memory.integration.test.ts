import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import {
  type AgentRun,
  listAgentsResponseSchema,
  listMemoriesResponseSchema,
  type Memory,
  memoryQuery,
  memoryResponseSchema,
} from '@acc/contracts';
import { schema } from '@acc/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 10 · M57: memory. The owner keeps facts, preferences and things from conversations;
 * agents only propose. A reply or a run gets the pinned memories and those that fit the
 * question, for everywhere or its project; only approved ones, and none when memory is off.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;

const resultsOf = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  ).length;

/** The Personal assistant proposes one lesson, then answers. */
const assistantTurn = (body: MockRequestBody): MockTurn =>
  resultsOf(body) === 0
    ? {
        toolUses: [
          {
            name: 'propose_memory',
            input: { kind: 'lesson', text: 'Weekly reports go out on Friday afternoon.' },
          },
        ],
      }
    : { text: 'Done.' };

describe.skipIf(!TEST_DATABASE_URL)('memory (integration, mock Claude)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    mock = await startMockAnthropic({ turn: assistantTurn, reply: () => ['Noted.'] });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    projectId = (await call('POST', '/api/v1/projects', { name: 'Rondo' })).json<{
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
      ...(payload !== undefined && { payload: payload as object }),
    });
  }
  async function remember(body: object): Promise<Memory> {
    const res = await call('POST', '/api/v1/memories', body);
    expect(res.statusCode, res.body).toBe(201);
    return memoryResponseSchema.parse(res.json()).memory;
  }
  const list = async (query = '') =>
    listMemoriesResponseSchema.parse((await call('GET', `/api/v1/memories${query}`)).json())
      .memories;

  /** Asks in a chat and returns the instructions the model got. */
  async function ask(question: string, inProject: string | null = projectId): Promise<string> {
    mock.requests.length = 0;
    const conv = (
      await call('POST', '/api/v1/conversations', {
        ...(inProject && { projectId: inProject }),
        title: 'Q',
      })
    ).json<{ conversation: { id: string } }>().conversation.id;
    await call('POST', `/api/v1/conversations/${conv}/messages`, { content: question });
    const res = await call('POST', `/api/v1/conversations/${conv}/respond`, { useNotes: false });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return JSON.stringify(mock.requests.find((r) => !r.tools?.length)?.system ?? '');
  }

  it('turns a question into an OR query of its words', () => {
    expect(memoryQuery('Wat is de deadline van Rondo?')).toBe('wat | deadline | van | rondo');
    expect(memoryQuery('?! a b')).toBeNull();
  });

  it('the owner adds, finds, changes and deletes memories; the audit keeps no text', async () => {
    const fact = await remember({ kind: 'fact', text: 'The Rondo launch is on 1 March.' });
    expect(fact).toMatchObject({
      kind: 'fact',
      status: 'approved',
      pinned: false,
      projectId: null,
      sourceKind: 'user',
      uses: 0,
    });
    await remember({
      kind: 'preference',
      text: 'Schrijf teksten op B1-niveau.',
      projectId,
      pinned: true,
    });

    expect(await list()).toHaveLength(2);
    expect((await list('?q=launch')).map((m) => m.text)).toEqual([fact.text]);
    expect((await list('?q=teksten')).map((m) => m.projectName)).toEqual(['Rondo']);
    expect(await list('?q=nothing+here')).toHaveLength(0);

    const changed = memoryResponseSchema.parse(
      (
        await call('PATCH', `/api/v1/memories/${fact.id}`, {
          text: 'The Rondo launch moved to 8 March.',
          pinned: true,
        })
      ).json(),
    ).memory;
    expect(changed).toMatchObject({ text: 'The Rondo launch moved to 8 March.', pinned: true });
    expect((await call('PATCH', `/api/v1/memories/${fact.id}`, {})).statusCode).toBe(400);
    expect((await call('POST', '/api/v1/memories', { text: 'x'.repeat(1001) })).statusCode).toBe(
      400,
    );

    expect((await call('DELETE', `/api/v1/memories/${fact.id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/v1/memories/${fact.id}`)).statusCode).toBe(404);

    const audit = await database.db.select().from(schema.auditEvents);
    const memoryEvents = audit.filter((e) => e.action.startsWith('memory.'));
    expect(memoryEvents.map((e) => e.action).sort()).toEqual([
      'memory.create',
      'memory.create',
      'memory.delete',
      'memory.update',
    ]);
    expect(JSON.stringify(memoryEvents)).not.toContain('March');

    expect((await call('POST', '/api/v1/memories/clear', {})).statusCode).toBe(400);
    const cleared = await call('POST', '/api/v1/memories/clear', { confirm: true });
    expect(cleared.json()).toEqual({ deleted: 1 });
    expect(await list()).toHaveLength(0);
  });

  it('a reply gets the memories that fit, pinned ones and its project only', async () => {
    const other = (await call('POST', '/api/v1/projects', { name: 'Shop' })).json<{
      project: { id: string };
    }>().project.id;
    const launch = await remember({ text: 'The Rondo launch is on 1 March.' });
    await remember({ kind: 'preference', text: 'Answer briefly.', pinned: true });
    await remember({ text: 'The shop uses green buttons.', projectId: other });
    await remember({ text: 'Rondo customers are cleaning companies.', projectId });

    const system = await ask('When is the launch?');
    expect(system).toContain('<owner_memory>');
    expect(system).toContain('(fact) The Rondo launch is on 1 March.');
    expect(system).toContain('(preference) Answer briefly.');
    // Words that do not fit, and another project's memory, stay out.
    expect(system).not.toContain('cleaning companies');
    expect(system).not.toContain('green buttons');

    const [used] = (await list()).filter((m) => m.id === launch.id);
    expect(used?.uses).toBe(1);
    expect(used?.lastUsedAt).not.toBeNull();

    // Dutch words find Dutch text too; the inbox (no project) gets only memories for everywhere.
    expect(await ask('Wie zijn de klanten van Rondo?')).toContain('cleaning companies');
    expect(await ask('Who are the customers?', null)).not.toContain('cleaning companies');

    // Memory off: nothing goes along.
    await call('PATCH', '/api/v1/settings', { useMemory: false });
    expect(await ask('When is the launch?')).not.toContain('owner_memory');
  });

  it('an agent proposes a memory; only once kept does it go along', async () => {
    const agents = listAgentsResponseSchema.parse((await call('GET', '/api/v1/agents')).json());
    const assistant = agents.agents.find((a) => a.builtin === 'assistant');
    expect(assistant?.tools).toContain('propose_memory');
    await remember({ text: 'Reports are written for the board.', projectId });

    const runId = (
      await call('POST', `/api/v1/agents/${assistant?.id}/runs`, {
        projectId,
        task: 'Prepare the weekly reports',
      })
    ).json<{ run: AgentRun }>().run.id;
    let run: AgentRun | undefined;
    for (let i = 0; i < 200; i++) {
      run = (await call('GET', `/api/v1/runs/${runId}`)).json<{ run: AgentRun }>().run;
      if (run.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(run?.status).toBe('succeeded');
    // The run's instructions held the memory that fits its task.
    const turn = mock.requests.find((r) => r.tools?.length);
    expect(JSON.stringify(turn?.system)).toContain('Reports are written for the board.');

    const [proposal] = await list('?status=proposed');
    expect(proposal).toMatchObject({
      kind: 'lesson',
      status: 'proposed',
      projectId,
      sourceKind: 'agent_run',
      sourceId: runId,
    });
    // Proposed: not used yet.
    expect(await ask('When do the weekly reports go out?')).not.toContain('Friday afternoon');

    await call('PATCH', `/api/v1/memories/${proposal?.id}`, { status: 'approved' });
    expect(await ask('When do the weekly reports go out?')).toContain('Friday afternoon');

    const actions = (await database.db.select().from(schema.auditEvents)).map((e) => e.action);
    expect(actions).toContain('memory.propose');
    expect(actions).toContain('memory.approve');
  });
});
