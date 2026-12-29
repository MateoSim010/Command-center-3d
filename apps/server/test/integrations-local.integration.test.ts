import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { type RunningAgent, startAgent } from '@acc/agent';
import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import type { Agent, AgentRun, Integration } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 5 · M36: an MCP server that runs on a paired computer, reached through its agent. */

type Failure = { error: { code: string; message: string } };

const fixture = fileURLToPath(new URL('../../agent/test/fixtures/mcp-stdio.mjs', import.meta.url));
const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let deviceId: string;
let projectId: string;
const seen: MockRequestBody[] = [];

const results = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  );

const echoer = (body: MockRequestBody): MockTurn => {
  seen.push(body);
  if (results(body).length === 0) {
    return { toolUses: [{ name: 'desk__echo', input: { text: 'from the run' } }] };
  }
  return { text: 'Echoed.' };
};

describe.skipIf(!TEST_DATABASE_URL)('local MCP integrations (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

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

  beforeEach(async () => {
    await database.reset();
    seen.length = 0;
    mock = await startMockAnthropic({ turn: echoer, reply: () => ['Noted.'] });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    projectId = (await call('POST', '/api/v1/projects', { name: 'Desk' })).json<{
      project: { id: string };
    }>().project.id;

    const { code } = (await call('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    const paired = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name: 'Desk PC', platform: 'win32' },
      })
    ).json<{ device: { id: string }; token: string }>();
    let ready: () => void = () => {};
    const online = new Promise<void>((r) => (ready = r));
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [],
        exclude: [],
        mcp: [
          {
            name: 'fixture',
            command: process.execPath,
            args: [fixture],
            env: { FIXTURE_SECRET: 'stays-on-the-computer' },
          },
        ],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    deviceId = paired.device.id;
  });
  afterEach(async () => {
    agent?.stop();
    await app.close();
    await mock.close();
  });

  it("lists the computer's servers, connects one, and an agent uses its tools", async () => {
    // The app sees the server's name and command, never the env set up on the computer.
    const devices = (await call('GET', '/api/v1/devices')).json<{
      devices: { id: string; mcp: unknown[] }[];
    }>().devices;
    const desk = devices.find((d) => d.id === deviceId)!;
    expect(desk.mcp).toEqual([{ name: 'fixture', command: process.execPath, args: [fixture] }]);
    expect(JSON.stringify(devices)).not.toContain('stays-on-the-computer');

    const unknown = await call('POST', '/api/v1/integrations', {
      name: 'Desk',
      deviceId,
      localServer: 'other',
    });
    expect(unknown.json<{ integration: Integration }>().integration.status).toBe('error');
    await call(
      'DELETE',
      `/api/v1/integrations/${unknown.json<{ integration: Integration }>().integration.id}`,
    );

    const created = await call('POST', '/api/v1/integrations', {
      name: 'Desk',
      deviceId,
      localServer: 'fixture',
    });
    expect(created.statusCode).toBe(201);
    const desk1 = created.json<{ integration: Integration }>().integration;
    expect(desk1).toMatchObject({
      kind: 'mcp_local',
      url: null,
      localServer: 'fixture',
      device: { id: deviceId, name: 'Desk PC', online: true },
      status: 'ok',
    });
    expect(desk1.tools.map((t) => [t.name, t.readOnly, t.permission])).toEqual([
      ['echo', true, 'ask'],
      ['secret', null, 'ask'],
      ['quit', null, 'ask'],
    ]);

    // No address or token for a server on a computer.
    const token = await call('PATCH', `/api/v1/integrations/${desk1.id}`, { token: 'x' });
    expect(token.json<Failure>().error.code).toBe('local_integration');

    await call('PATCH', `/api/v1/integrations/${desk1.id}`, {
      permissions: { echo: 'allow', secret: 'off', quit: 'off' },
    });
    const worker = (
      await call('POST', '/api/v1/agents', {
        name: 'Desk worker',
        instructions: 'Use the desk.',
        tools: [],
        integrations: [desk1.id],
      })
    ).json<{ agent: Agent }>().agent;
    const run = (
      await call('POST', `/api/v1/agents/${worker.id}/runs`, { projectId, task: 'Echo' })
    ).json<{ run: AgentRun }>().run;
    let done: AgentRun = run;
    for (let i = 0; i < 200 && done.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      done = (await call('GET', `/api/v1/runs/${run.id}`)).json<{ run: AgentRun }>().run;
    }
    expect(done.status).toBe('succeeded');
    expect(seen[0]!.tools?.map((t) => t.name)).toEqual(['desk__echo']);
    const text = JSON.stringify(results(seen.at(-1)!));
    expect(text).toContain('echo: from the run');
    expect(text).toContain('INTEGRATION RESULT from \\"Desk\\"');

    // Offline: the integration says so, and a check fails plainly.
    agent?.stop();
    for (let i = 0; i < 100; i++) {
      const s = (await call('GET', `/api/v1/integrations/${desk1.id}`)).json<{
        integration: Integration;
      }>().integration;
      if (!s.device?.online) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const offline = (await call('POST', `/api/v1/integrations/${desk1.id}/refresh`)).json<{
      integration: Integration;
    }>().integration;
    expect(offline.device?.online).toBe(false);
    expect(offline.status).toBe('error');
    expect(offline.lastError).toMatch(/offline/i);
    expect(offline.tools).toHaveLength(3);
  });

  it("only connects the owner's own computers", async () => {
    const other = await call('POST', '/api/v1/integrations', {
      name: 'Nope',
      deviceId: '00000000-0000-4000-8000-000000000000',
      localServer: 'fixture',
    });
    expect(other.statusCode).toBe(404);
    await call('DELETE', `/api/v1/devices/${deviceId}`);
    const removed = await call('POST', '/api/v1/integrations', {
      name: 'Gone',
      deviceId,
      localServer: 'fixture',
    });
    expect(removed.statusCode).toBe(404);
  });
});
