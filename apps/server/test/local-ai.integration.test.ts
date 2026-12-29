import { createAnthropicAdapter, createOllamaAdapter } from '@acc/ai';
import { type MockAnthropic, startMockAnthropic } from '@acc/ai/testing';
import { type MockOllama, startMockOllama } from '@acc/ai/testing/ollama';
import {
  type ChatStreamEvent,
  chatStreamEventSchema,
  conversationResponseSchema,
  listModelPullsResponseSchema,
  listProvidersResponseSchema,
  type Provider,
} from '@acc/contracts';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

function parseSse(res: LightMyRequestResponse): ChatStreamEvent[] {
  return res.body
    .split('\n\n')
    .map((block) => block.split('\n').find((l) => l.startsWith('data: ')))
    .filter((l): l is string => l !== undefined)
    .map((l) => chatStreamEventSchema.parse(JSON.parse(l.slice('data: '.length))));
}

describe.skipIf(!TEST_DATABASE_URL)(
  'local models through Ollama (integration, mock Ollama)',
  () => {
    const database = createTestDatabase();
    let ollama: MockOllama;
    let anthropic: MockAnthropic;
    let app: FastifyInstance;
    let headers: Record<string, string>;

    beforeAll(() => database.setup());
    afterAll(() => database.close());
    beforeEach(async () => {
      await database.reset();
      ollama = await startMockOllama({ models: ['llama3.2:3b'], stepDelayMs: 5 });
      anthropic = await startMockAnthropic({ reply: () => ['From', ' Claude'] });
      app = await buildTestApp(
        database.db,
        {},
        {
          adapters: [
            createAnthropicAdapter({ baseURL: anthropic.url, maxRetries: 0 }),
            createOllamaAdapter(),
          ],
        },
      );
      headers = await signedIn(app);
    });
    afterEach(async () => {
      await app.close();
      await ollama.close();
      await anthropic.close();
    });

    const api = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers, ...(payload && { payload }) });
    const providers = async () =>
      listProvidersResponseSchema.parse((await api('GET', '/api/v1/providers')).json()).providers;
    const ollamaProvider = async () =>
      (await providers()).find((p) => p.id === 'ollama') as Provider;
    const connect = (baseUrl = ollama.url) =>
      api('PUT', '/api/v1/providers/ollama/connection', { baseUrl });

    async function ask(content: string, body: object = {}) {
      const { conversation } = conversationResponseSchema.parse(
        (await api('POST', '/api/v1/conversations', {})).json(),
      );
      await api('POST', `/api/v1/conversations/${conversation.id}/messages`, { content });
      return parseSse(await api('POST', `/api/v1/conversations/${conversation.id}/respond`, body));
    }

    it('connects by address and lists the installed models', async () => {
      expect(await ollamaProvider()).toMatchObject({
        credential: 'url',
        local: true,
        connection: null,
        models: [],
      });
      const down = await connect('http://127.0.0.1:9');
      expect(down.statusCode).toBe(502);
      expect(down.json<{ error: { message: string } }>().error.message).toMatch(/Start Ollama/);
      expect((await connect('file:///etc/passwd')).statusCode).toBe(400);
      expect(
        (await api('PUT', '/api/v1/providers/ollama/connection', { apiKey: 'sk-something' }))
          .statusCode,
      ).toBe(400);

      expect((await connect(`${ollama.url}/api/`)).statusCode).toBe(200);
      const p = await ollamaProvider();
      expect(p.connection?.keyHint).toBe(ollama.url);
      expect(p.unreachable).toBeNull();
      expect(p.models.map((m) => [m.id, m.tier, m.inputPricePerMTok])).toEqual([
        ['ollama/llama3.2:3b', 'fast', 0],
      ]);
    });

    it('answers with a local model, free, and explains the choice', async () => {
      await connect();
      const events = await ask('Hoi, hoe gaat het?');
      const done = events.at(-1);
      expect(done?.type).toBe('done');
      if (done?.type !== 'done') return;
      expect(done.message).toMatchObject({
        content: 'Local reply to: Hoi, hoe gaat het?',
        model: 'ollama/llama3.2:3b',
      });
      expect(done.message.routing?.reason).toContain('llama3.2:3b (local)');
      expect(ollama.chats[0]?.messages[0]?.role).toBe('system');
      const usage = await api('GET', '/api/v1/usage');
      expect(JSON.stringify(usage.json())).toContain('"costUsd":0');
    });

    it('uses Claude for demanding requests when both are connected, local for simple ones', async () => {
      await connect();
      await api('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
      const simple = (await ask('hi')).at(-1);
      expect(simple?.type === 'done' && simple.message.model).toBe('ollama/llama3.2:3b');
      const deep = (await ask('Analyse the trade-offs of our pricing')).at(-1);
      expect(deep?.type === 'done' && deep.message.model).toBe('claude-opus-5-5');
      // A chosen model is respected.
      const chosen = (await ask('Analyse it', { model: 'ollama/llama3.2:3b' })).at(-1);
      expect(chosen?.type === 'done' && chosen.message.model).toBe('ollama/llama3.2:3b');
    });

    it('says clearly when Ollama has no models, or is not running', async () => {
      ollama.models.clear();
      await connect();
      const res = await api('POST', '/api/v1/conversations', {});
      const id = conversationResponseSchema.parse(res.json()).conversation.id;
      await api('POST', `/api/v1/conversations/${id}/messages`, { content: 'hi' });
      const reply = await api('POST', `/api/v1/conversations/${id}/respond`, {});
      expect(reply.json<{ error: { code: string } }>().error.code).toBe('no_local_models');

      await ollama.close();
      const chosen = await api('POST', `/api/v1/conversations/${id}/respond`, {
        model: 'ollama/llama3.2:3b',
      });
      expect(chosen.json<{ error: { message: string } }>().error.message).toMatch(/Start Ollama/);
    });

    it('downloads a model only when confirmed, with progress, and removes models', async () => {
      await connect();
      const unconfirmed = await api('POST', '/api/v1/providers/ollama/models/pull', {
        name: 'qwen2.5:7b',
      });
      expect(unconfirmed.statusCode).toBe(400);
      expect(ollama.models.has('qwen2.5:7b')).toBe(false);
      expect(
        (
          await api('POST', '/api/v1/providers/ollama/models/pull', {
            name: '../etc; rm -rf',
            confirmed: true,
          })
        ).statusCode,
      ).toBe(400);

      const started = await api('POST', '/api/v1/providers/ollama/models/pull', {
        name: 'qwen2.5:7b',
        confirmed: true,
      });
      expect(started.statusCode).toBe(202);
      let pulls = listModelPullsResponseSchema.parse(
        (await api('GET', '/api/v1/providers/ollama/models/pulls')).json(),
      ).pulls;
      for (let i = 0; i < 50 && pulls[0]?.status === 'downloading'; i++) {
        await new Promise((r) => setTimeout(r, 20));
        pulls = listModelPullsResponseSchema.parse(
          (await api('GET', '/api/v1/providers/ollama/models/pulls')).json(),
        ).pulls;
      }
      expect(pulls[0]).toMatchObject({
        name: 'qwen2.5:7b',
        status: 'done',
        totalBytes: 1_000_000_000,
        completedBytes: 1_000_000_000,
      });
      expect((await ollamaProvider()).models.map((m) => m.id)).toContain('ollama/qwen2.5:7b');

      await api('POST', '/api/v1/providers/ollama/models/pull', {
        name: 'missing:1b',
        confirmed: true,
      });
      await new Promise((r) => setTimeout(r, 50));
      const failed = listModelPullsResponseSchema
        .parse((await api('GET', '/api/v1/providers/ollama/models/pulls')).json())
        .pulls.find((p) => p.name === 'missing:1b');
      expect(failed).toMatchObject({
        status: 'failed',
        error: expect.stringMatching(/does not exist/) as unknown,
      });

      const removed = await api('DELETE', '/api/v1/providers/ollama/models?name=qwen2.5%3A7b');
      expect(removed.statusCode).toBe(204);
      expect(ollama.models.has('qwen2.5:7b')).toBe(false);

      const actions = await database.sql<{ action: string; metadata: { model?: string } }[]>`
      select action, metadata from audit_events where action like 'provider.model%' order by created_at`;
      expect(actions.map((a) => [a.action, a.metadata.model])).toEqual([
        ['provider.model_pull', 'qwen2.5:7b'],
        ['provider.model_pull', 'missing:1b'],
        ['provider.model_delete', 'qwen2.5:7b'],
      ]);
    });
  },
);
