import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import {
  type Agent,
  type AgentRun,
  listAgentsResponseSchema,
  runDetailResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recoverInterruptedRuns } from '../src/modules/agents/service.js';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let base: string;
let projectId: string;
let otherProjectId: string;
let vaultId: string;
/** Decides each model turn of the run being tested. */
let script: (body: MockRequestBody, toolResults: string[]) => MockTurn;

/** The tool results sent back so far in this request, in order. */
function toolResultsOf(body: MockRequestBody): string[] {
  return body.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? m.content
          .filter((b) => b.type === 'tool_result')
          .map((b) => `${b.is_error ? 'ERROR ' : ''}${String(b.content)}`)
      : [],
  );
}

describe.skipIf(!TEST_DATABASE_URL)('agents and runs (integration, mock Claude)', () => {
  beforeAll(async () => {
    await database.setup();
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-agents-'));
    await mkdir(path.join(base, 'Vault'), { recursive: true });
    await writeFile(
      path.join(base, 'Vault', 'Plan.md'),
      '# Plan\nThe launch moves to May because the supplier is late.\n',
    );
    await writeFile(path.join(base, 'Secret.md'), 'outside the vault');
  });
  afterAll(async () => {
    await database.close();
    await rm(base, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await database.reset();
    script = () => ({ text: 'Done.' });
    mock = await startMockAnthropic({ turn: (body) => script(body, toolResultsOf(body)) });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });

    const { code } = (await call('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    const paired = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name: 'Laptop', platform: 'linux' },
      })
    ).json<{ device: { id: string }; token: string }>();
    let ready: () => void = () => {};
    const online = new Promise<void>((r) => (ready = r));
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [{ name: 'home', path: base }],
        exclude: [],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    const project = async (name: string) =>
      (await call('POST', '/api/v1/projects', { name })).json<{ project: { id: string } }>().project
        .id;
    projectId = await project('Relaunch');
    otherProjectId = await project('Other');
    vaultId = (
      await call('POST', `/api/v1/projects/${projectId}/resources`, {
        kind: 'obsidian',
        deviceId: paired.device.id,
        root: 'home',
        path: 'Vault',
        label: 'Vault',
      })
    ).json<{ resource: { id: string } }>().resource.id;
    await call('POST', `/api/v1/resources/${vaultId}/sync`);
  });
  afterEach(async () => {
    agent?.stop();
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
  async function start(agentId: string, body: object) {
    const res = await call('POST', `/api/v1/agents/${agentId}/runs`, { projectId, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ run: AgentRun }>().run;
  }
  async function finished(runId: string) {
    for (let i = 0; i < 200; i++) {
      const detail = runDetailResponseSchema.parse(
        (await call('GET', `/api/v1/runs/${runId}`)).json(),
      );
      if (detail.run.status !== 'running') return detail;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('run did not finish');
  }

  it('offers the built-in specialists and the owner’s own agents', async () => {
    expect((await agents()).map((a) => a.builtin)).toEqual([
      'researcher',
      'code_reader',
      'reviewer',
      'developer',
      'web_researcher',
      'desktop_operator',
      'marketing',
      'data_analyst',
      'assistant',
    ]);
    // Listing again does not duplicate them.
    expect(await agents()).toHaveLength(9);

    const created = await call('POST', '/api/v1/agents', {
      name: 'Summariser',
      instructions: 'Summarise notes.',
      model: 'claude-haiku-5-5',
      tools: ['search_notes', 'read_note'],
    });
    expect(created.statusCode).toBe(201);
    const mine = created.json<{ agent: Agent }>().agent;
    expect(mine).toMatchObject({ builtin: null, stats: { runs: 0 } });

    expect(
      (
        await call('POST', '/api/v1/agents', {
          name: 'X',
          instructions: 'x',
          model: 'gpt-9',
          tools: [],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await call('POST', '/api/v1/agents', { name: 'X', instructions: 'x', tools: ['rm_rf'] }))
        .statusCode,
    ).toBe(400);

    const researcher = await byKey('researcher');
    expect((await call('DELETE', `/api/v1/agents/${researcher.id}`)).statusCode).toBe(409);
    const patched = await call('PATCH', `/api/v1/agents/${researcher.id}`, {
      tools: ['search_notes'],
    });
    expect(patched.json<{ agent: Agent }>().agent.tools).toEqual(['search_notes']);
    expect((await call('DELETE', `/api/v1/agents/${mine.id}`)).statusCode).toBe(204);

    const audit = (await call('GET', '/api/v1/audit-events?category=agent')).json<{
      events: { action: string; metadata: Record<string, unknown> }[];
    }>().events;
    expect(audit.map((e) => e.action)).toEqual(['agent.delete', 'agent.update', 'agent.create']);
    expect(audit[1]?.metadata).toMatchObject({ tools: ['search_notes'] });
  });

  it('runs an agent step by step with its tools and records every step', async () => {
    script = (_body, results) => {
      if (results.length === 0) {
        return {
          thinking: true,
          text: 'Let me see the folders.',
          toolUses: [{ name: 'list_project_folders', input: {} }],
        };
      }
      if (results.length === 1) {
        const id = /^[0-9a-f-]{36}/.exec(results[0] ?? '')?.[0];
        return { toolUses: [{ name: 'read_note', input: { resource_id: id, path: 'Plan.md' } }] };
      }
      return { text: 'The launch moves to May (Plan.md).' };
    };
    const researcher = await byKey('researcher');
    const run = await start(researcher.id, { task: 'When is the launch?' });
    expect(run).toMatchObject({
      model: 'claude-sonnet-5-5',
      agentName: 'Researcher',
    });

    const { run: done, events } = await finished(run.id);
    expect(done).toMatchObject({
      status: 'succeeded',
      result: 'The launch moves to May (Plan.md).',
      steps: 3,
      projectName: 'Relaunch',
    });
    expect(done.costUsd).toBeGreaterThan(0);
    expect(events.map((e) => [e.kind, e.tool, e.isError])).toEqual([
      ['note', null, false],
      ['tool', 'list_project_folders', false],
      ['tool', 'read_note', false],
      ['answer', null, false],
    ]);
    expect(events[1]?.output).toContain('"Vault"');
    expect(events[2]?.output).toContain('The launch moves to May');

    // The transcript only grew: the first turn (thinking block included) came back unchanged.
    const last = mock.requests.at(-1)!;
    expect((last.messages[1]!.content as Record<string, unknown>[])[0]).toMatchObject({
      type: 'thinking',
      signature: expect.stringMatching(/^sig-/) as string,
    });
    expect(last.tools?.map((t) => t.name)).toEqual(researcher.tools);
    expect((last as unknown as { system: string }).system).toContain('Relaunch');

    // Spending is recorded against the run, and the agent's statistics follow.
    const [usage] = await database.sql<{ n: number }[]>`
      select count(*)::int as n from usage_records where agent_run_id = ${run.id}`;
    expect(usage?.n).toBe(3);
    expect((await byKey('researcher')).stats).toMatchObject({ runs: 1, succeeded: 1 });
    const audit = (await call('GET', '/api/v1/audit-events?category=agent')).json<{
      events: { action: string; metadata: Record<string, unknown> }[];
    }>().events;
    expect(audit.map((e) => e.action)).toEqual(['agent.run_finish', 'agent.run_start']);
    expect(audit[0]?.metadata).toMatchObject({
      status: 'succeeded',
      tools: { list_project_folders: 1, read_note: 1 },
    });
  });

  it('keeps tools inside the project and the agent’s permissions', async () => {
    const otherVault = (
      await call('POST', `/api/v1/projects/${otherProjectId}/resources`, {
        kind: 'folder',
        deviceId: (await call('GET', '/api/v1/devices')).json<{ devices: { id: string }[] }>()
          .devices[0]!.id,
        root: 'home',
        label: 'Home',
      })
    ).json<{ resource: { id: string } }>().resource.id;
    script = (_body, results) =>
      results.length === 0
        ? {
            toolUses: [
              { name: 'git_status', input: { resource_id: vaultId } },
              { name: 'read_file', input: { resource_id: vaultId, path: '../Secret.md' } },
              { name: 'read_file', input: { resource_id: otherVault, path: 'Secret.md' } },
              { name: 'read_file', input: { resource_id: vaultId } },
              { name: 'read_file', input: { resource_id: vaultId, path: 'Plan.md' } },
            ],
          }
        : { text: 'Only Plan.md was readable.' };
    const run = await start((await byKey('researcher')).id, { task: 'Read everything' });
    const { run: done, events } = await finished(run.id);
    expect(done.status).toBe('succeeded');
    const tools = events.filter((e) => e.kind === 'tool');
    expect(tools.map((e) => e.isError)).toEqual([true, true, true, true, false]);
    expect(tools[0]?.output).toMatch(/not available to this agent/);
    expect(tools[1]?.output).toMatch(/inside the folder/);
    expect(tools[2]?.output).toMatch(/No folder with this id/);
    expect(tools[3]?.output).toMatch(/Invalid input: path/);
    expect(tools[4]?.output).toContain('launch moves to May');
    expect(JSON.stringify(events)).not.toContain('outside the vault');
  });

  it('stops at the step limit and explains why', async () => {
    script = () => ({ toolUses: [{ name: 'list_project_folders', input: {} }] });
    const run = await start((await byKey('researcher')).id, { task: 'Loop', maxSteps: 2 });
    const { run: done, events } = await finished(run.id);
    expect(done).toMatchObject({ status: 'failed', steps: 2 });
    expect(done.error).toMatch(/step limit \(2\)/);
    expect(events.at(-1)).toMatchObject({ kind: 'error' });
  });

  it('never runs a tool call cut off at the output limit', async () => {
    script = () => ({ toolUses: [{ name: 'list_project_folders', input: {} }], truncated: true });
    const { run: done, events } = await finished(
      (await start((await byKey('researcher')).id, { task: 'Big' })).id,
    );
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(/cut off/);
    expect(events.some((e) => e.kind === 'tool')).toBe(false);
  });

  it('can be stopped, and limits how many run at once', async () => {
    script = () => ({ delayMs: 300, toolUses: [{ name: 'list_project_folders', input: {} }] });
    const researcher = await byKey('researcher');
    const runs = [
      await start(researcher.id, { task: 'a' }),
      await start(researcher.id, { task: 'b' }),
      await start(researcher.id, { task: 'c' }),
    ];
    const fourth = await call('POST', `/api/v1/agents/${researcher.id}/runs`, {
      projectId,
      task: 'd',
    });
    expect(fourth.statusCode).toBe(409);
    expect(fourth.json()).toMatchObject({ error: { code: 'too_many_runs' } });

    for (const r of runs)
      expect((await call('POST', `/api/v1/runs/${r.id}/stop`)).statusCode).toBe(200);
    for (const r of runs) {
      const { run } = await finished(r.id);
      expect(run).toMatchObject({ status: 'stopped', error: 'Stopped by you.' });
    }
    expect((await call('POST', `/api/v1/runs/${runs[0]!.id}/stop`)).statusCode).toBe(409);
    const listed = (await call('GET', '/api/v1/runs?status=stopped')).json<{ runs: AgentRun[] }>();
    expect(listed.runs).toHaveLength(3);
  });

  it('marks runs interrupted by a restart', async () => {
    const researcher = await byKey('researcher');
    const [user] = await database.sql<{ id: string }[]>`select id from users limit 1`;
    await database.sql`
      insert into agent_runs (owner_id, agent_id, agent_name, task, status, max_steps, budget_usd)
      values (${user!.id}, ${researcher.id}, 'Researcher', 't', 'running', 5, 1)`;
    expect(await recoverInterruptedRuns(database.db)).toBe(1);
    const { runs } = (await call('GET', '/api/v1/runs')).json<{ runs: AgentRun[] }>();
    expect(runs[0]).toMatchObject({ status: 'interrupted' });
  });

  it('refuses runs for unknown projects and other owners’ runs are not found', async () => {
    const researcher = await byKey('researcher');
    const res = await call('POST', `/api/v1/agents/${researcher.id}/runs`, {
      projectId: '00000000-0000-4000-8000-000000000000',
      task: 'x',
    });
    expect(res.statusCode).toBe(404);
    expect(
      (await call('GET', '/api/v1/runs/00000000-0000-4000-8000-000000000000')).statusCode,
    ).toBe(404);
  });

  it('the owner rates runs and asks for reviews; agents show how they have done', async () => {
    const researcher = await byKey('researcher');
    script = (body) =>
      body.tools?.some((t) => t.name === 'submit_review')
        ? {
            toolUses: [
              {
                name: 'submit_review',
                input: {
                  verdict: 'request_changes',
                  summary: 'The answer misses the date.',
                  requirements: [{ requirement: 'Name the date', met: 'no', note: 'missing' }],
                  findings: [{ severity: 'major', text: 'No date given.' }],
                  risks: [],
                  limitations: ['Could not read the notes myself.'],
                },
              },
            ],
          }
        : { text: 'The launch moves.' };
    const one = (await finished((await start(researcher.id, { task: 'When is the launch?' })).id))
      .run;
    const two = (await finished((await start(researcher.id, { task: 'Again?' })).id)).run;

    // A read-only run is not reviewed by itself; the owner can ask.
    expect(
      (await call('GET', `/api/v1/runs/${one.id}`)).json<{ review: null }>().review,
    ).toBeNull();
    const asked = await call('POST', `/api/v1/runs/${one.id}/review`);
    expect(asked.statusCode, asked.body).toBe(201);
    let review = null as null | { status: string; verdict: string | null; checks: unknown[] };
    for (let i = 0; i < 200 && review?.status !== 'done'; i++) {
      await new Promise((r) => setTimeout(r, 25));
      review = runDetailResponseSchema.parse(
        (await call('GET', `/api/v1/runs/${one.id}`)).json(),
      ).review;
    }
    expect(review).toMatchObject({ status: 'done', verdict: 'request_changes', checks: [] });
    const sent = JSON.stringify(mock.requests.at(-1)?.messages);
    expect(sent).toContain('No code changes: review the answer against the task.');
    expect(sent).toContain('The launch moves.');

    const rate = (id: string, body: object) => call('PUT', `/api/v1/runs/${id}/feedback`, body);
    const rated = await rate(one.id, { rating: 'up', note: 'Useful' });
    expect(rated.json<{ run: AgentRun }>().run.feedback).toEqual({ rating: 'up', note: 'Useful' });
    await rate(two.id, { rating: 'down' });
    expect((await rate(two.id, { rating: 'sideways' })).statusCode).toBe(400);

    const stats = (await byKey('researcher')).stats;
    expect(stats).toMatchObject({
      runs: 2,
      succeeded: 2,
      unsuccessful: 0,
      merges: { proposed: 0, merged: 0, declined: 0 },
      reviews: { approve: 0, requestChanges: 1, reject: 0 },
      feedback: { up: 1, down: 1 },
    });
    expect(stats.avgDurationSec).toBeGreaterThanOrEqual(0);
    expect(stats.avgCostUsd).toBeGreaterThan(0);

    // Taking a rating back.
    await rate(one.id, { rating: null });
    expect((await byKey('researcher')).stats.feedback).toEqual({ up: 0, down: 1 });

    const audit = (await call('GET', '/api/v1/audit-events?limit=100')).json<{
      events: { action: string }[];
    }>().events;
    expect(audit.map((e) => e.action)).toEqual(
      expect.arrayContaining(['agent.feedback', 'review.start', 'review.finish']),
    );
  });

  it('a running run cannot be reviewed or rated yet', async () => {
    script = () => ({ text: 'slow', delayMs: 3000 });
    const run = await start((await byKey('researcher')).id, { task: 'Take your time' });
    const review = await call('POST', `/api/v1/runs/${run.id}/review`);
    expect(review.json<{ error: { code: string } }>().error.code).toBe('run_active');
    const rate = await call('PUT', `/api/v1/runs/${run.id}/feedback`, { rating: 'up' });
    expect(rate.json<{ error: { code: string } }>().error.code).toBe('run_active');
    await call('POST', `/api/v1/runs/${run.id}/stop`);
    expect((await finished(run.id)).run.status).toBe('stopped');
  });
});
