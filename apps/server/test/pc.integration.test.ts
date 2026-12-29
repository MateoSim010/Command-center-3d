import type { AddressInfo } from 'node:net';
import { fakePcDriver, type RunningAgent, startAgent } from '@acc/agent';
import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, type MockRequestBody, startMockAnthropic } from '@acc/ai/testing';
import { VOICE_PROTOCOL_VERSION } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 9 · M51: quick actions on the owner's computer, from a chat or by voice. */

type Failure = { error: { code: string; message: string } };

const lastText = (body: MockRequestBody) => JSON.stringify(body.messages.at(-1)?.content ?? '');

describe.skipIf(!TEST_DATABASE_URL)('quick actions on the computer (integration)', () => {
  const database = createTestDatabase();
  let mock: MockAnthropic;
  let app: FastifyInstance;
  let auth: Record<string, string>;
  let agent: RunningAgent | undefined;
  let driver: ReturnType<typeof fakePcDriver>;
  const sockets: WebSocket[] = [];

  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    mock = await startMockAnthropic({
      reply: (body) =>
        lastText(body).includes('open spotify')
          ? ['Spotify gaat open.\n\n```computer\n{"action":"open_app","target":"Spotify"}\n```']
          : ['Okay.'],
    });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
  });
  afterEach(async () => {
    agent?.stop();
    agent = undefined;
    for (const s of sockets.splice(0)) s.close();
    await app.close();
    await mock.close();
  });

  const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url, headers: auth, ...(payload && { payload }) });

  async function pair(kind: 'agent' | 'voice', name: string) {
    const { code } = (await api('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    return (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name, platform: 'win32', kind },
      })
    ).json<{ device: { id: string }; token: string }>();
  }

  async function connectAgent(pc: boolean) {
    const paired = await pair('agent', 'Desk PC');
    let ready: () => void = () => {};
    const online = new Promise<void>((r) => (ready = r));
    driver = fakePcDriver([{ name: 'Spotify', appId: 'Spotify!App' }], ['Inbox - Outlook']);
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [],
        exclude: [],
        pc,
      },
      pcDriver: driver,
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    return paired.device.id;
  }

  const audit = () =>
    database.sql<{ action: string; metadata: Record<string, unknown> }[]>`
      select action, metadata from audit_events where action like 'pc.%' order by created_at`;

  it('opens an app on the computer at once, and audits it', async () => {
    const deviceId = await connectAgent(true);
    const devices = (await api('GET', '/api/v1/devices')).json<{
      devices: { id: string; pc: boolean }[];
    }>().devices;
    expect(devices.find((d) => d.id === deviceId)?.pc).toBe(true);

    const res = await api('POST', '/api/v1/pc/act', { action: 'open_app', target: 'spotify' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      result: { done: 'Opened Spotify' },
      device: { id: deviceId, name: 'Desk PC' },
    });
    expect(driver.opened).toEqual(['shell:AppsFolder\\Spotify!App']);
    expect(await audit()).toEqual([
      {
        action: 'pc.act',
        metadata: {
          device: 'Desk PC',
          action: 'open_app',
          target: 'spotify',
          source: 'chat',
          done: 'Opened Spotify',
        },
      },
    ]);
  });

  it("passes on the computer's refusal, and audits the failure", async () => {
    await connectAgent(true);
    const res = await api('POST', '/api/v1/pc/act?source=button', {
      action: 'focus_window',
      target: 'Word',
    });
    expect(res.statusCode).toBe(404);
    expect(res.json<Failure>().error.message).toContain('No open window called "Word"');
    expect((await audit())[0]).toMatchObject({
      action: 'pc.failed',
      metadata: { action: 'focus_window', source: 'button', reason: 'not_found' },
    });
  });

  it('says how to fix it when no computer can do it', async () => {
    let res = await api('POST', '/api/v1/pc/act', { action: 'mute' });
    expect(res.statusCode).toBe(409);
    expect(res.json<Failure>().error).toMatchObject({ code: 'no_computer' });
    expect(res.json<Failure>().error.message).toContain('pnpm agent start');

    await connectAgent(false);
    res = await api('POST', '/api/v1/pc/act', { action: 'mute' });
    expect(res.statusCode).toBe(409);
    expect(res.json<Failure>().error).toMatchObject({ code: 'pc_off' });
    expect(res.json<Failure>().error.message).toContain('pnpm agent pc on');
    expect(driver.pressed).toEqual([]);
  });

  it('refuses actions that are not on the list', async () => {
    await connectAgent(true);
    for (const body of [
      { action: 'delete_file', target: 'x' },
      { action: 'open_app' },
      { action: 'volume_set', value: 120 },
    ]) {
      expect((await api('POST', '/api/v1/pc/act', body)).statusCode).toBe(400);
    }
    expect(driver.opened).toEqual([]);
  });

  it('carries out the actions in a spoken reply, without reading them aloud', async () => {
    await api('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    await connectAgent(true);
    const voice = await pair('voice', 'Desk microphone');
    const port = (app.server.address() as AddressInfo).port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/voice/connect`);
    sockets.push(socket);
    const done = new Promise<{ text: string }>((resolve, reject) =>
      socket.addEventListener('message', (e) => {
        const frame = JSON.parse(String(e.data)) as { type: string; text: string };
        if (frame.type === 'welcome') {
          socket.send(
            JSON.stringify({ type: 'utterance', id: 'u1', text: 'open spotify', language: 'nl' }),
          );
        }
        if (frame.type === 'reply.done') resolve(frame);
        if (frame.type === 'reply.error') reject(new Error(String(e.data)));
      }),
    );
    socket.addEventListener('open', () =>
      socket.send(
        JSON.stringify({
          type: 'hello',
          protocol: VOICE_PROTOCOL_VERSION,
          token: voice.token,
          version: '0.1.0',
          platform: 'win32',
        }),
      ),
    );
    expect((await done).text).toContain('```computer');
    for (let i = 0; i < 100 && driver.opened.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(driver.opened).toEqual(['shell:AppsFolder\\Spotify!App']);
    expect((await audit())[0]).toMatchObject({ action: 'pc.act', metadata: { source: 'voice' } });
    // The voice instructions tell the model about the block.
    expect(JSON.stringify(mock.requests.at(-1)?.system)).toContain('```computer');
  });
});
