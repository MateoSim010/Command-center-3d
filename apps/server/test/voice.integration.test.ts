import type { AddressInfo } from 'node:net';
import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, startMockAnthropic } from '@acc/ai/testing';
import {
  AGENT_CLOSE,
  type Device,
  VOICE_CLOSE,
  VOICE_PROTOCOL_VERSION,
  type VoiceServerFrame,
  voiceServerFrameSchema,
} from '@acc/contracts';
import { schema } from '@acc/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

const VALID_KEY = 'sk-ant-test-valid';

/** A satellite connection as a test drives it: frames received, and ways to wait for them. */
interface Satellite {
  socket: WebSocket;
  frames: VoiceServerFrame[];
  closed: Promise<number>;
  next(predicate: (f: VoiceServerFrame) => boolean, timeoutMs?: number): Promise<VoiceServerFrame>;
  say(id: string, text: string, language?: string | null): void;
}

describe.skipIf(!TEST_DATABASE_URL)('voice satellites (integration, mock Anthropic)', () => {
  const database = createTestDatabase();
  let mock: MockAnthropic;
  let app: FastifyInstance;
  let auth: Record<string, string>;
  let wsBase: string;
  const sockets: WebSocket[] = [];

  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    mock = await startMockAnthropic({ reply: () => ['Het is', ' tien uur.'] });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    wsBase = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    auth = await signedIn(app);
  });
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.close();
    await app.close();
    await mock.close();
  });

  const api = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  const connectProvider = () =>
    api('PUT', '/api/v1/providers/anthropic/connection', { apiKey: VALID_KEY });

  async function pair(kind: 'voice' | 'agent' = 'voice', name = 'Desk microphone') {
    const { code } = (await api('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      headers: csrf,
      payload: { code, name, platform: 'win32', kind },
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ device: { id: string }; token: string }>();
  }

  function open(path: string, hello: object): Satellite {
    const socket = new WebSocket(`${wsBase}${path}`);
    sockets.push(socket);
    const frames: VoiceServerFrame[] = [];
    const waiters: {
      predicate: (f: VoiceServerFrame) => boolean;
      done: (f: VoiceServerFrame) => void;
    }[] = [];
    socket.addEventListener('open', () => socket.send(JSON.stringify(hello)));
    socket.addEventListener('message', (e) => {
      const frame = voiceServerFrameSchema.parse(JSON.parse(String(e.data)));
      frames.push(frame);
      for (const w of [...waiters]) {
        if (w.predicate(frame)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.done(frame);
        }
      }
    });
    const closed = new Promise<number>((r) => socket.addEventListener('close', (e) => r(e.code)));
    return {
      socket,
      frames,
      closed,
      next(predicate, timeoutMs = 5000) {
        const seen = frames.find(predicate);
        if (seen) return Promise.resolve(seen);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('no matching frame')), timeoutMs);
          waiters.push({
            predicate,
            done: (f) => {
              clearTimeout(timer);
              resolve(f);
            },
          });
        });
      },
      say(id, text, language = 'nl') {
        socket.send(JSON.stringify({ type: 'utterance', id, text, language }));
      },
    };
  }

  const satellite = (token: string) =>
    open('/api/v1/voice/connect', {
      type: 'hello',
      protocol: VOICE_PROTOCOL_VERSION,
      token,
      version: '0.1.0',
      platform: 'win32',
    });

  it('answers a spoken request in its own inbox conversation, with spoken-reply instructions', async () => {
    await connectProvider();
    const { device, token } = await pair();
    const s = satellite(token);
    expect(await s.next((f) => f.type === 'welcome')).toMatchObject({
      deviceId: device.id,
      deviceName: 'Desk microphone',
    });

    // The device list shows it as an online voice satellite.
    const { devices } = (await api('GET', '/api/v1/devices')).json<{ devices: Device[] }>();
    expect(devices).toEqual([
      expect.objectContaining({
        id: device.id,
        kind: 'voice',
        online: true,
        agentVersion: '0.1.0',
      }),
    ]);

    s.say('u1', 'Hoe laat is het?');
    const start = await s.next((f) => f.type === 'reply.start');
    const done = await s.next((f) => f.type === 'reply.done');
    expect(done).toEqual({
      type: 'reply.done',
      id: 'u1',
      text: 'Het is tien uur.',
      model: expect.any(String) as unknown,
    });
    expect(
      s.frames
        .filter((f) => f.type === 'reply.delta')
        .map((f) => f.type === 'reply.delta' && f.text),
    ).toEqual(['Het is', ' tien uur.']);

    // The model was told the answer is spoken, and which language was heard.
    const sent = JSON.stringify(mock.requests.at(-1));
    expect(sent).toContain('read aloud');
    // The same personality as in chat (M49).
    expect(sent).toContain('Your name is Jarvis');
    expect(sent).toContain('\\"nl\\"');

    // Everything is in the satellite's conversation, in the inbox.
    const conversationId = start.type === 'reply.start' ? start.conversationId : '';
    const conv = (await api('GET', `/api/v1/conversations/${conversationId}`)).json<{
      conversation: {
        title: string;
        projectId: string | null;
        messages: { role: string; content: string }[];
      };
    }>().conversation;
    expect(conv.title).toBe('Voice · Desk microphone');
    expect(conv.projectId).toBeNull();
    expect(conv.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'Hoe laat is het?'],
      ['assistant', 'Het is tien uur.'],
    ]);

    // A second request continues the same conversation.
    s.say('u2', 'En morgen?');
    await s.next((f) => f.type === 'reply.done' && f.id === 'u2');
    expect(await database.sql`select 1 from conversations`).toHaveLength(1);
    expect(mock.requests.at(-1)?.messages).toHaveLength(3);

    // The audit log records that the satellite spoke, never what was said.
    const audit = await database.sql<{ action: string; metadata: Record<string, unknown> }[]>`
      select action, metadata from audit_events where action in ('voice.utterance', 'ai.request') order by created_at`;
    expect(audit.map((a) => a.action)).toEqual([
      'voice.utterance',
      'ai.request',
      'voice.utterance',
      'ai.request',
    ]);
    expect(audit[0]?.metadata).toMatchObject({
      device: 'Desk microphone',
      characters: 16,
      language: 'nl',
    });
    expect(audit[1]?.metadata).toMatchObject({ source: 'voice' });
    expect(JSON.stringify(audit)).not.toContain('Hoe laat');
  });

  it('answers "what have you been working on?" from the real history, in Dutch and Croatian (M61)', async () => {
    await connectProvider();
    const me = (await api('GET', '/api/v1/auth/me')).json<{ user: { id: string } }>().user.id;
    await database.db.insert(schema.tasks).values([
      {
        ownerId: me,
        kind: 'run',
        title: 'Translate the shop',
        description: 'Translate the shop',
        status: 'completed',
        finishedAt: new Date(),
      },
      {
        ownerId: me,
        kind: 'run',
        title: 'Check the invoices',
        description: 'Check the invoices',
        status: 'failed',
        error: 'The model could not process the request',
        finishedAt: new Date(),
      },
    ]);
    const { token } = await pair();
    const s = satellite(token);
    await s.next((f) => f.type === 'welcome');

    for (const [id, text, language] of [
      ['w-nl', 'Wat heb je gedaan terwijl ik weg was?', 'nl'],
      ['w-hr', 'Što si radio danas?', 'hr'],
    ] as const) {
      s.say(id, text, language);
      await s.next((f) => f.type === 'reply.done' && f.id === id);
      // The spoken question got the same facts as in chat, and the rule to use only those.
      const system = JSON.stringify(mock.requests.at(-1)?.system ?? '');
      expect(system).toContain('<recent_work>');
      expect(system).toContain('Translate the shop: completed');
      expect(system).toContain('Check the invoices: failed');
      expect(system).toContain('never add work that is not in it');
      expect(system).toContain('read aloud');
    }

    // Anything else gets no briefing.
    s.say('w-other', 'Hoe laat is het?');
    await s.next((f) => f.type === 'reply.done' && f.id === 'w-other');
    expect(JSON.stringify(mock.requests.at(-1)?.system ?? '')).not.toContain('recent_work');
  });

  it('starts a new conversation when the old one was archived', async () => {
    await connectProvider();
    const { token } = await pair();
    const s = satellite(token);
    await s.next((f) => f.type === 'welcome');
    s.say('a', 'Eerste vraag');
    const first = await s.next((f) => f.type === 'reply.start');
    await s.next((f) => f.type === 'reply.done');
    const firstId = first.type === 'reply.start' ? first.conversationId : '';
    await api('PATCH', `/api/v1/conversations/${firstId}`, { archived: true });

    s.say('b', 'Tweede vraag');
    const second = await s.next((f) => f.type === 'reply.start' && f.id === 'b');
    expect(second.type === 'reply.start' && second.conversationId).not.toBe(firstId);
  });

  it('says why when no reply can start, and refuses a second request while answering', async () => {
    const { token } = await pair();
    const s = satellite(token);
    await s.next((f) => f.type === 'welcome');
    s.say('x', 'Hallo');
    expect(await s.next((f) => f.type === 'reply.error')).toMatchObject({
      id: 'x',
      code: 'provider_not_connected',
    });

    await connectProvider();
    mock.options.chunkDelayMs = 300;
    s.say('slow', 'Vertel een lang verhaal');
    await s.next((f) => f.type === 'reply.start' && f.id === 'slow');
    s.say('fast', 'Nog iets');
    expect(await s.next((f) => f.type === 'reply.error' && f.id === 'fast')).toMatchObject({
      code: 'busy',
    });

    // Stop ends the reply; the partial text is kept in the conversation.
    s.socket.send(JSON.stringify({ type: 'stop', id: 'slow' }));
    expect(await s.next((f) => f.type === 'reply.error' && f.id === 'slow')).toMatchObject({
      code: 'aborted',
    });

    // Malformed requests are refused with a reason.
    s.say('empty', '   ');
    expect(await s.next((f) => f.type === 'reply.error' && f.id === 'empty')).toMatchObject({
      code: 'validation_error',
    });
  });

  describe('spoken commands (M25)', () => {
    /** The text of the finished reply to an utterance. */
    const replyTo = async (s: Satellite, id: string) => {
      const done = await s.next((f) => f.type === 'reply.done' && f.id === id);
      return done.type === 'reply.done' ? done.text : '';
    };

    async function ready() {
      await connectProvider();
      const project = (await api('POST', '/api/v1/projects', { name: 'Website' })).json<{
        project: { id: string };
      }>().project;
      const { token } = await pair();
      const s = satellite(token);
      await s.next((f) => f.type === 'welcome');
      return { s, projectId: project.id };
    }

    it('answers a status question from the project overview, without AI', async () => {
      const { s } = await ready();
      s.say('st', 'Wat wacht er op mij?');
      expect(await replyTo(s, 'st')).toBe('Er wacht niets op je.');
      s.say('en', 'How is Website going?', 'en');
      expect(await replyTo(s, 'en')).toBe('For Website: Nothing is waiting for you.');
      expect(mock.requests).toHaveLength(0);
    });

    it('starts an agent only after a spoken yes, through the agent service', async () => {
      const { s, projectId } = await ready();
      // The command step picks the agent with a tool; the agent's own run then just answers.
      mock.options.turn = (body) =>
        body.tools?.some((t) => t.name === 'start_agent')
          ? {
              toolUses: [
                {
                  name: 'start_agent',
                  input: { agent: 'researcher', project: 'web site', task: 'Zoek hostingopties' },
                },
              ],
            }
          : { text: 'Klaar.' };

      s.say('c1', 'Start de researcher op project Website: zoek hostingopties');
      expect(await replyTo(s, 'c1')).toBe(
        'Zal ik Researcher starten op project Website, met de taak: Zoek hostingopties?',
      );
      // Nothing has started yet.
      expect(await database.sql`select 1 from agent_runs`).toHaveLength(0);

      s.say('c2', 'Ja.');
      expect(await replyTo(s, 'c2')).toBe(
        'Researcher is gestart. Je kunt het volgen in het Activiteitencentrum.',
      );
      const runs = await database.sql<{ project_id: string; task: string }[]>`
        select project_id, task from agent_runs`;
      expect(runs).toEqual([{ project_id: projectId, task: 'Zoek hostingopties' }]);
      const audit = await database.sql<{ action: string; metadata: Record<string, unknown> }[]>`
        select action, metadata from audit_events where action = 'voice.command'`;
      expect(audit[0]?.metadata).toMatchObject({ command: 'start_agent', confirmed: 'voice' });

      // The questions and answers are in the satellite's conversation.
      const messages = await database.sql<{ role: string; content: string }[]>`
        select role, content from messages order by created_at`;
      expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    });

    it('does nothing after a no, and says when a name is unknown', async () => {
      const { s } = await ready();
      mock.options.turn = () => ({
        toolUses: [
          { name: 'make_plan', input: { project: 'Website', goal: 'De lancering voorbereiden' } },
        ],
      });
      s.say('p1', 'Maak een plan voor de lancering van Website');
      expect(await replyTo(s, 'p1')).toBe(
        'Zal ik een plan maken voor project Website, met als doel: De lancering voorbereiden?',
      );
      s.say('p2', 'Nee.');
      expect(await replyTo(s, 'p2')).toBe('Oké, niet gedaan.');
      expect(await database.sql`select 1 from plans`).toHaveLength(0);

      // A "yes" without a question is just a message.
      mock.options.turn = () => ({
        toolUses: [{ name: 'make_plan', input: { project: 'Tuin', goal: 'Iets' } }],
      });
      s.say('p3', 'Maak een plan voor de tuin');
      expect(await replyTo(s, 'p3')).toBe('Ik ken geen project dat Tuin heet.');

      // A model that calls no tool ("start Spotify"): answered as a normal request (M51).
      mock.options.turn = () => ({ text: 'Geen idee.' });
      s.say('p4', 'Start iets leuks');
      expect(await replyTo(s, 'p4')).toBe('Het is tien uur.');
    });

    it('drops the question when the owner says something else', async () => {
      const { s } = await ready();
      mock.options.turn = () => ({
        toolUses: [
          { name: 'make_plan', input: { project: 'Website', goal: 'De lancering voorbereiden' } },
        ],
      });
      s.say('q1', 'Maak een plan voor de lancering van Website');
      await replyTo(s, 'q1');
      s.say('q2', 'Hoe laat is het?');
      // Answered as a normal chat message (the mock's reply), not as a confirmation.
      expect(await replyTo(s, 'q2')).toBe('Het is tien uur.');
      s.say('q3', 'Ja.');
      expect(await replyTo(s, 'q3')).toBe('Het is tien uur.');
      expect(await database.sql`select 1 from plans`).toHaveLength(0);
    });
  });

  it('audits computer actions the satellite carried out itself', async () => {
    const { token } = await pair();
    const s = satellite(token);
    await s.next((f) => f.type === 'welcome');
    s.socket.send(JSON.stringify({ type: 'action', action: 'volume_set', ok: true, detail: '30' }));
    // Not in the list: refused, nothing recorded.
    s.socket.send(JSON.stringify({ type: 'action', action: 'format_disk', ok: true }));
    let rows: { metadata: Record<string, unknown> }[] = [];
    for (let i = 0; i < 50 && rows.length === 0; i++) {
      rows = await database.sql<{ metadata: Record<string, unknown> }[]>`
        select metadata from audit_events where action = 'voice.pc_action'`;
      if (rows.length === 0) await new Promise((r) => setTimeout(r, 20));
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]?.metadata).toMatchObject({ pcAction: 'volume_set', ok: true, detail: '30' });
  });

  it('keeps satellites and local agents apart, and cuts off a removed satellite', async () => {
    const voice = await pair('voice');
    const agent = await pair('agent', 'Studio PC');

    // An agent token cannot open a voice connection.
    const wrong = satellite(agent.token);
    expect(await wrong.closed).toBe(VOICE_CLOSE.unauthorized);

    // A satellite token cannot open an agent connection.
    const asAgent = open('/api/v1/agent/connect', {
      type: 'hello',
      protocol: 1,
      token: voice.token,
      agentVersion: '0.1.0',
      platform: 'win32',
      roots: [],
    });
    expect(await asAgent.closed).toBe(AGENT_CLOSE.unauthorized);

    // Nor can a satellite reach files through the device API.
    const files = await api('GET', `/api/v1/devices/${voice.device.id}/files?root=x`);
    expect(files.statusCode).toBe(404);

    // Removing it closes the connection, and the token stops working.
    const s = satellite(voice.token);
    await s.next((f) => f.type === 'welcome');
    expect((await api('DELETE', `/api/v1/devices/${voice.device.id}`)).statusCode).toBe(204);
    expect(await s.closed).toBe(VOICE_CLOSE.unauthorized);
    const again = satellite(voice.token);
    expect(await again.closed).toBe(VOICE_CLOSE.unauthorized);

    // Old agents that send no kind are still paired as agents.
    const { code } = (await api('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    const legacy = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      headers: csrf,
      payload: { code, name: 'Old agent', platform: 'linux' },
    });
    expect(legacy.statusCode).toBe(201);
    const kinds = await database.sql<{ name: string; kind: string }[]>`
      select name, kind from devices where revoked_at is null order by name`;
    expect(kinds).toEqual([
      { name: 'Old agent', kind: 'agent' },
      { name: 'Studio PC', kind: 'agent' },
    ]);
  });
});
