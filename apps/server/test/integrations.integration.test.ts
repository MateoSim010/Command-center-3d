import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import type { Agent, AgentRun, Integration, IntegrationCall } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';
import { type McpFixture, startMcpFixture } from './mcp-fixture.js';

/** Phase 5 · M35: integrations over MCP, permissions per tool, and agents that use them. */

type Failure = { error: { code: string; message: string } };

const database = createTestDatabase();
let mock: MockAnthropic;
let mcp: McpFixture;
let app: FastifyInstance;
let auth: Record<string, string>;
let projectId: string;
const seen: MockRequestBody[] = [];

const results = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  );

/** Lists the items, then creates one, then answers. */
const shopper = (body: MockRequestBody): MockTurn => {
  seen.push(body);
  const n = results(body).length;
  if (n === 0) return { toolUses: [{ name: 'shop__list_items', input: {} }] };
  if (n === 1) {
    return { toolUses: [{ name: 'shop__create_item', input: { title: 'Second item' } }] };
  }
  return { text: 'Done with the shop.' };
};

describe.skipIf(!TEST_DATABASE_URL)('integrations (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    seen.length = 0;
    mcp = await startMcpFixture('test');
    mock = await startMockAnthropic({ turn: shopper, reply: () => ['Noted.'] });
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
    await mcp.close();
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
  const connectShop = async (token = 'test') =>
    (await call('POST', '/api/v1/integrations', { name: 'Shop', url: mcp.url, token })).json<{
      integration: Integration;
    }>().integration;
  const finished = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const run = (await call('GET', `/api/v1/runs/${id}`)).json<{ run: AgentRun }>().run;
      if (run.status !== 'running') return run;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('run did not finish');
  };
  const waitingCalls = async (runId: string) => {
    for (let i = 0; i < 200; i++) {
      const { calls } = (await call('GET', `/api/v1/runs/${runId}/integration-calls`)).json<{
        calls: IntegrationCall[];
      }>();
      if (calls.length) return calls;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('no call waited');
  };

  it('connects, lists tools with their hints, and keeps the token on the server', async () => {
    const wrong = await connectShop('nope');
    expect(wrong.status).toBe('error');
    expect(wrong.lastError).toMatch(/token/);

    const fixed = (
      await call('PATCH', `/api/v1/integrations/${wrong.id}`, { token: 'test' })
    ).json<{ integration: Integration }>().integration;
    expect(fixed.status).toBe('ok');
    expect(fixed.hasToken).toBe(true);
    expect(JSON.stringify(fixed)).not.toContain('"test"');
    expect(fixed.tools).toEqual([
      { name: 'list_items', description: 'List the items', readOnly: true, permission: 'ask' },
      { name: 'create_item', description: 'Create an item', readOnly: false, permission: 'ask' },
    ]);

    // An address that would send the token in the clear, or carries it, is refused.
    for (const url of ['http://example.com/mcp', 'https://user:pw@example.com/mcp']) {
      const bad = await call('POST', '/api/v1/integrations', { name: 'Other', url });
      expect(bad.statusCode).toBe(400);
    }
    const unknown = await call('PATCH', `/api/v1/integrations/${fixed.id}`, {
      permissions: { drop_everything: 'allow' },
    });
    expect(unknown.json<Failure>().error.code).toBe('unknown_tool');
    const taken = await call('POST', '/api/v1/integrations', { name: 'Shop', url: mcp.url });
    expect(taken.json<Failure>().error.code).toBe('name_taken');
  });

  it('an agent uses allowed tools, and each "ask" call waits for the owner', async () => {
    const shop = await connectShop();
    await call('PATCH', `/api/v1/integrations/${shop.id}`, {
      permissions: { list_items: 'allow', create_item: 'ask' },
    });

    // Integrations never mix with tools that reach the owner's own data.
    const mixed = await call('POST', '/api/v1/agents', {
      name: 'Mixed',
      instructions: 'Work.',
      tools: ['read_note'],
      integrations: [shop.id],
    });
    expect(mixed.statusCode).toBe(400);
    const agent = (
      await call('POST', '/api/v1/agents', {
        name: 'Shopper',
        instructions: 'Work in the shop.',
        tools: [],
        integrations: [shop.id],
      })
    ).json<{ agent: Agent }>().agent;
    expect(agent.integrations).toEqual([shop.id]);
    const later = await call('PATCH', `/api/v1/agents/${agent.id}`, { tools: ['read_note'] });
    expect(later.json<Failure>().error.code).toBe('integrations_and_other');

    // First run: the owner says no to creating an item.
    const first = (
      await call('POST', `/api/v1/agents/${agent.id}/runs`, { projectId, task: 'Add an item' })
    ).json<{ run: AgentRun }>().run;
    const [waiting] = await waitingCalls(first.id);
    expect(waiting).toMatchObject({
      integration: 'Shop',
      tool: 'create_item',
      input: { title: 'Second item' },
    });
    expect(mcp.calls).toEqual(['list_items']);
    expect(
      (
        await call('POST', `/api/v1/runs/${first.id}/integration-calls/${waiting!.id}`, {
          allow: false,
        })
      ).statusCode,
    ).toBe(204);
    expect((await finished(first.id)).status).toBe('succeeded');
    expect(mcp.items).toEqual(['First item']);
    // The model saw the list as marked data, and the refusal.
    const toolText = JSON.stringify(results(seen.at(-1)!));
    expect(toolText).toContain('INTEGRATION RESULT from \\"Shop\\"');
    expect(toolText).toContain('did not allow');
    // The tools offered carry the integration's prefix, and none of the agent tools.
    expect(seen[0]!.tools?.map((t) => t.name)).toEqual(['shop__list_items', 'shop__create_item']);

    // Second run: allowed. A result cannot close the data marker early.
    const second = (
      await call('POST', `/api/v1/agents/${agent.id}/runs`, { projectId, task: 'Add an item' })
    ).json<{ run: AgentRun }>().run;
    const [again] = await waitingCalls(second.id);
    await call('POST', `/api/v1/runs/${second.id}/integration-calls/${again!.id}`, { allow: true });
    expect((await finished(second.id)).status).toBe('succeeded');
    expect(mcp.items).toEqual(['First item', 'Second item']);
    const created = JSON.stringify(results(seen.at(-1)!).at(-1));
    expect(created.match(/<<<END INTEGRATION RESULT>>>/g)).toHaveLength(1);

    // A tool turned off is not offered at all.
    await call('PATCH', `/api/v1/integrations/${shop.id}`, { permissions: { create_item: 'off' } });
    const third = (
      await call('POST', `/api/v1/agents/${agent.id}/runs`, { projectId, task: 'Look' })
    ).json<{ run: AgentRun }>().run;
    await finished(third.id);
    expect(seen.at(-1)!.tools?.map((t) => t.name)).toEqual(['shop__list_items']);

    const audit = (await call('GET', '/api/v1/audit-events?limit=100')).json<{
      events: { action: string; metadata: Record<string, unknown> }[];
    }>().events;
    const decisions = audit
      .filter((e) => e.action === 'integration.call')
      .map((e) => `${String(e.metadata.tool)}:${String(e.metadata.decision)}`);
    expect(decisions).toEqual(
      expect.arrayContaining([
        'create_item:declined',
        'create_item:approved',
        'list_items:allowed',
      ]),
    );
  });

  it('deleting an integration takes it away from agents', async () => {
    const shop = await connectShop();
    const agent = (
      await call('POST', '/api/v1/agents', {
        name: 'Shopper',
        instructions: 'Work.',
        tools: [],
        integrations: [shop.id],
      })
    ).json<{ agent: Agent }>().agent;
    const listed = (await call('GET', '/api/v1/integrations')).json<{
      integrations: Integration[];
    }>().integrations;
    expect(listed[0]!.agents).toEqual([{ id: agent.id, name: 'Shopper' }]);

    expect((await call('DELETE', `/api/v1/integrations/${shop.id}`)).statusCode).toBe(204);
    const after = (await call('GET', `/api/v1/agents/${agent.id}`)).json<{ agent: Agent }>().agent;
    expect(after.integrations).toEqual([]);
    const other = await call('POST', '/api/v1/agents', {
      name: 'Ghost',
      instructions: 'Work.',
      tools: [],
      integrations: [shop.id],
    });
    expect(other.statusCode).toBe(404);
  });
});
