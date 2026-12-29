import type { AddressInfo } from 'node:net';
import { fakeDesktopDriver, type RunningAgent, startAgent } from '@acc/agent';
import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import type { AgentRun, DesktopSession, RunEvent } from '@acc/contracts';
import { schema } from '@acc/db';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 5 · M26: an agent operates a computer's desktop, under the owner's controls. */

type Failure = { error: { code: string; message: string } };

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let driver: ReturnType<typeof fakeDesktopDriver>;
let deviceId: string;
let projectId: string;
let operatorId: string;

const resultsOf = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  ).length;

/** Look, click the search box, type, press Enter, answer. */
const operator = (body: MockRequestBody): MockTurn => {
  const n = resultsOf(body);
  if (n === 0) return { toolUses: [{ name: 'desktop_screenshot', input: {} }] };
  if (n === 1) {
    return {
      text: 'I will click the search box.',
      toolUses: [{ name: 'desktop_click', input: { x: 100, y: 50, purpose: 'open search' } }],
    };
  }
  if (n === 2) return { toolUses: [{ name: 'desktop_type', input: { text: 'hello' } }] };
  if (n === 3) return { toolUses: [{ name: 'desktop_key', input: { combo: 'enter' } }] };
  return { text: 'Typed hello and pressed Enter.' };
};

describe.skipIf(!TEST_DATABASE_URL)('desktop control (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  async function connectAgent(desktop: boolean) {
    agent?.stop();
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
    driver = fakeDesktopDriver();
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [],
        exclude: [],
        desktop,
      },
      desktopDriver: driver,
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    deviceId = paired.device.id;
  }

  beforeEach(async () => {
    await database.reset();
    mock = await startMockAnthropic({ turn: operator });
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
    const agents = (await call('GET', '/api/v1/agents')).json<{
      agents: { id: string; builtin: string | null }[];
    }>().agents;
    operatorId = agents.find((a) => a.builtin === 'desktop_operator')?.id ?? '';
    await connectAgent(true);
  });
  afterEach(async () => {
    agent?.stop();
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

  const start = (extra: Record<string, unknown> = {}) =>
    call('POST', `/api/v1/agents/${operatorId}/runs`, {
      projectId,
      task: 'Search for hello',
      deviceId,
      ...extra,
    });

  async function finished(id: string): Promise<{ run: AgentRun; events: RunEvent[] }> {
    for (let i = 0; i < 400; i++) {
      const d = (await call('GET', `/api/v1/runs/${id}`)).json<{
        run: AgentRun;
        events: RunEvent[];
      }>();
      if (d.run.status !== 'running') return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('run did not finish');
  }

  async function session(id: string, until: (s: DesktopSession) => boolean) {
    for (let i = 0; i < 400; i++) {
      const res = await call('GET', `/api/v1/desktop/sessions/${id}`);
      if (res.statusCode === 200) {
        const s = res.json<{ session: DesktopSession }>().session;
        if (until(s)) return s;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('session did not reach the expected state');
  }

  const control = (id: string, body: Record<string, unknown>) =>
    call('POST', `/api/v1/desktop/sessions/${id}/control`, body);

  it('keeps desktop agents to desktop tools and asks for a computer that is ready', async () => {
    expect(operatorId).not.toBe('');
    const mixed = await call('POST', '/api/v1/agents', {
      name: 'Mixed',
      instructions: 'x',
      tools: ['desktop_click', 'read_file'],
    });
    expect(mixed.statusCode).toBe(400);

    const noDevice = await call('POST', `/api/v1/agents/${operatorId}/runs`, {
      projectId,
      task: 'x',
    });
    expect(noDevice.json<Failure>().error.code).toBe('device_required');

    const status = await call('GET', `/api/v1/devices/${deviceId}/desktop`);
    expect(status.json()).toMatchObject({ status: { enabled: true, ready: true } });

    driver.locked = true;
    const locked = await start();
    expect(locked.statusCode).toBe(409);
    expect(locked.json<Failure>().error.message).toMatch(/locked/);

    await connectAgent(false);
    const off = await start();
    expect(off.json<Failure>().error).toMatchObject({ code: 'desktop_unavailable' });
    expect(off.json<Failure>().error.message).toMatch(/desktop on/);
  });

  it('in watch mode, operates the desktop and keeps no screenshots', async () => {
    const res = await start({ desktopMode: 'watch' });
    expect(res.statusCode).toBe(201);
    const id = res.json<{ run: AgentRun }>().run.id;
    const { run, events } = await finished(id);
    expect(run.status).toBe('succeeded');
    expect(run.result).toBe('Typed hello and pressed Enter.');

    // 100,50 on a 1280×720 screenshot of a 1920×1080 screen.
    expect(driver.actions).toEqual([
      { action: 'click', x: 150, y: 75, button: 'left', double: false },
      { action: 'type', text: 'hello' },
      { action: 'key', combo: 'enter' },
    ]);
    const tools = events.filter((e) => e.kind === 'tool');
    expect(tools.map((e) => e.tool)).toEqual([
      'desktop_screenshot',
      'desktop_click',
      'desktop_type',
      'desktop_key',
    ]);
    expect(tools[1]?.output).toMatch(/^Done: Click at 100,50: open search\./);

    // The model saw the screen; the database never holds it.
    const sent = JSON.stringify(mock.requests.at(-1));
    expect(sent).toContain('"type":"image"');
    const [row] = await database.db
      .select({ transcript: schema.agentRuns.transcript })
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, id));
    expect(JSON.stringify(row?.transcript)).not.toContain('"type":"image"');
    expect(JSON.stringify(events)).not.toContain('iVBOR');

    // The session ends with the run.
    expect((await call('GET', '/api/v1/desktop/sessions')).json()).toEqual({ sessions: [] });
  });

  it('in step mode, waits for the owner, who can allow, skip, pause and take over', async () => {
    const id = (await start()).json<{ run: AgentRun }>().run.id;

    // Looking needs no yes; the click waits, shown where it will land.
    const s = await session(id, (x) => x.state === 'waiting');
    expect(s.pending).toMatchObject({
      tool: 'desktop_click',
      summary: 'Click at 100,50: open search',
    });
    expect(s.pending?.target?.x).toBeCloseTo(100 / 1280);
    expect(s.narration).toBe('I will click the search box.');
    expect(s.frame).toMatchObject({ width: 1280, height: 720 });
    const frame = await call('GET', `/api/v1/desktop/sessions/${id}/frame`);
    expect(frame.headers['content-type']).toBe('image/png');
    expect(frame.headers['cache-control']).toBe('no-store');
    expect(driver.actions).toEqual([]);

    expect((await control(id, { action: 'allow' })).statusCode).toBe(200);
    await session(id, (x) => x.state === 'waiting' && x.pending?.tool === 'desktop_type');
    expect(driver.actions).toHaveLength(1);

    // Paused: a step cannot be allowed until resumed.
    await control(id, { action: 'pause' });
    expect((await control(id, { action: 'allow' })).statusCode).toBe(409);
    await control(id, { action: 'resume' });
    expect((await control(id, { action: 'skip' })).statusCode).toBe(200);

    // The owner takes over while the key press waits; after giving back the agent looks again.
    await session(id, (x) => x.state === 'waiting' && x.pending?.tool === 'desktop_key');
    await control(id, { action: 'takeover' });
    await session(id, (x) => x.state === 'takeover');
    await control(id, { action: 'giveback' });
    await control(id, { action: 'allow' });

    const { run, events } = await finished(id);
    expect(run.status).toBe('succeeded');
    expect(driver.actions).toEqual([
      { action: 'click', x: 150, y: 75, button: 'left', double: false },
    ]);
    const outputs = events.filter((e) => e.kind === 'tool').map((e) => e.output ?? '');
    expect(outputs[2]).toMatch(/The owner declined this step/);
    expect(outputs[3]).toMatch(/^Not done: The owner used the computer/);

    const audit = await database.db
      .select({ metadata: schema.auditEvents.metadata })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, 'desktop.control'));
    expect(audit.map((e) => (e.metadata as { control: string }).control).sort()).toEqual(
      ['allow', 'allow', 'giveback', 'pause', 'resume', 'skip', 'takeover'].sort(),
    );
  });

  it('a screen task runs without a project, and asks before a risky step even in watch mode (M52)', async () => {
    mock.options.turn = (body: MockRequestBody): MockTurn => {
      const n = resultsOf(body);
      if (n === 0) return { toolUses: [{ name: 'desktop_screenshot', input: {} }] };
      if (n === 1) {
        return { toolUses: [{ name: 'desktop_confirm', input: { about: 'Send the email' } }] };
      }
      if (n === 2) {
        return {
          toolUses: [{ name: 'desktop_click', input: { x: 100, y: 50, purpose: 'Send' } }],
        };
      }
      return { text: 'Sent.' };
    };
    const res = await call('POST', `/api/v1/agents/${operatorId}/runs`, {
      task: 'Send the email',
      deviceId,
      desktopMode: 'watch',
    });
    expect(res.statusCode).toBe(201);
    const id = res.json<{ run: AgentRun }>().run.id;
    expect(res.json<{ run: AgentRun }>().run.projectId).toBeNull();

    const waiting = await session(id, (x) => x.state === 'waiting');
    expect(waiting.pending).toMatchObject({
      tool: 'desktop_confirm',
      summary: 'Asks: Send the email',
    });
    // Watching does not answer a question for the owner.
    await control(id, { action: 'mode', mode: 'watch' });
    await new Promise((r) => setTimeout(r, 100));
    expect((await session(id, () => true)).state).toBe('waiting');
    expect(driver.actions).toEqual([]);
    await control(id, { action: 'allow' });

    const { run, events } = await finished(id);
    expect(run.status).toBe('succeeded');
    expect(driver.actions).toHaveLength(1);
    const outputs = events.filter((e) => e.kind === 'tool').map((e) => e.output ?? '');
    expect(outputs[1]).toMatch(/The owner said yes/);
    // The tool is offered to every desktop agent, also those stored before it existed.
    const tools = (mock.requests.at(-1)?.tools ?? []).map((t) => t.name);
    expect(tools).toContain('desktop_confirm');

    // Other agents still need a project.
    const agents = (await call('GET', '/api/v1/agents')).json<{
      agents: { id: string; builtin: string | null }[];
    }>().agents;
    const researcher = agents.find((a) => a.builtin && a.builtin !== 'desktop_operator');
    const noProject = await call('POST', `/api/v1/agents/${researcher?.id}/runs`, { task: 'x' });
    expect(noProject.statusCode).toBe(400);
    expect(noProject.json<Failure>().error.code).toBe('project_required');
  });

  it('stops at once when the owner stops the run, even while a step waits', async () => {
    const id = (await start()).json<{ run: AgentRun }>().run.id;
    await session(id, (x) => x.state === 'waiting');
    await call('POST', `/api/v1/runs/${id}/stop`);
    const { run } = await finished(id);
    expect(run.status).toBe('stopped');
    expect(driver.actions).toEqual([]);
    expect((await call('GET', `/api/v1/desktop/sessions/${id}`)).statusCode).toBe(404);
  });
});
