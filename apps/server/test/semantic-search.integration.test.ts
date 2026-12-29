import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import { createOllamaAdapter } from '@acc/ai';
import { type MockOllama, startMockOllama } from '@acc/ai/testing/ollama';
import {
  chatStreamEventSchema,
  type SemanticSearch,
  semanticSearchResponseSchema,
  searchResponseSchema,
  SNIPPET_MARK,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateSessionToken, hashSessionToken } from '@acc/security';
import { closeEnough, fuseRanks } from '../src/modules/knowledge/service.js';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

const database = createTestDatabase();
let ollama: MockOllama;
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let base: string;
let projectId: string;
let resourceId: string;

describe('rank fusion and the meaning threshold', () => {
  it('rewards items found by both lists, and keeps only close meaning matches', () => {
    const fused = fuseRanks(
      [
        ['a', 'b'],
        ['b', 'c'],
      ],
      (x) => x,
    ).map((f) => f.item);
    expect(fused).toEqual(['b', 'a', 'c']);
    const kept = closeEnough([{ similarity: 0.8 }, { similarity: 0.65 }, { similarity: 0.5 }]);
    expect(kept.map((k) => k.similarity)).toEqual([0.8, 0.65]);
    expect(closeEnough([{ similarity: 0.3 }])).toEqual([]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('meaning-based search (integration, mock Ollama)', () => {
  beforeAll(async () => {
    await database.setup();
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-semantic-'));
  });
  afterAll(async () => {
    await database.close();
    await rm(base, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await database.reset();
    const vault = path.join(base, 'Vault');
    await rm(vault, { recursive: true, force: true });
    await mkdir(vault, { recursive: true });
    await writeFile(
      path.join(vault, 'Launch.md'),
      '# Launch\n## Timing\nThe release was delayed by two weeks because of the supplier.\n',
    );
    await writeFile(path.join(vault, 'Recipes.md'), '# Pancakes\nFlour, eggs and milk.\n');

    ollama = await startMockOllama({ models: ['llama3.2:3b'], stepDelayMs: 1 });
    app = await buildTestApp(database.db, {}, { adapters: [createOllamaAdapter()] });
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/ollama/connection', { baseUrl: ollama.url });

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
        roots: [{ name: 'vault', path: vault }],
        exclude: [],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    projectId = (await call('POST', '/api/v1/projects', { name: 'Relaunch' })).json<{
      project: { id: string };
    }>().project.id;
    resourceId = (
      await call('POST', `/api/v1/projects/${projectId}/resources`, {
        kind: 'obsidian',
        deviceId: paired.device.id,
        root: 'vault',
        label: 'Vault',
      })
    ).json<{ resource: { id: string } }>().resource.id;
    expect((await call('POST', `/api/v1/resources/${resourceId}/sync`)).statusCode).toBe(200);
  });
  afterEach(async () => {
    agent?.stop();
    await app.close();
    await ollama.close();
  });

  function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
    return app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  }
  const status = async () =>
    semanticSearchResponseSchema.parse((await call('GET', '/api/v1/knowledge/semantic')).json())
      .semanticSearch;
  async function until(state: SemanticSearch['state']): Promise<SemanticSearch> {
    for (let i = 0; i < 100; i++) {
      const s = await status();
      if (s.state === state) return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`never reached ${state}: ${JSON.stringify(await status())}`);
  }
  async function enable() {
    ollama.models.add('embeddinggemma:latest');
    await call('PUT', '/api/v1/knowledge/semantic', { model: 'embeddinggemma' });
    return until('ready');
  }
  async function ask(question: string) {
    const { conversation } = (await call('POST', '/api/v1/conversations', { projectId })).json<{
      conversation: { id: string };
    }>();
    await call('POST', `/api/v1/conversations/${conversation.id}/messages`, { content: question });
    const res = await call('POST', `/api/v1/conversations/${conversation.id}/respond`, {});
    const done = res.body
      .split('\n\n')
      .map((b) => b.split('\n').find((l) => l.startsWith('data: ')))
      .filter((l): l is string => l !== undefined)
      .map((l) => chatStreamEventSchema.parse(JSON.parse(l.slice(6))))
      .find((e) => e.type === 'done');
    if (!done || done.type !== 'done') throw new Error(`no reply: ${res.body}`);
    return done.message.retrieval;
  }
  const search = async (q: string) =>
    searchResponseSchema.parse(
      (await call('GET', `/api/v1/knowledge/search?q=${encodeURIComponent(q)}`)).json(),
    ).results;

  it('is off until chosen, waits for the model to be installed, then indexes every section', async () => {
    expect(await status()).toMatchObject({ state: 'off', model: null, embedded: 0 });
    expect((await status()).sections).toBeGreaterThan(0);

    const set = await call('PUT', '/api/v1/knowledge/semantic', { model: 'embeddinggemma' });
    expect(set.statusCode).toBe(200);
    expect(await status()).toMatchObject({ state: 'not_installed', model: 'embeddinggemma' });
    expect(ollama.embeds).toEqual([]);

    const ready = await enable();
    expect(ready.embedded).toBe(ready.sections);
    const events = (await call('GET', '/api/v1/audit-events?category=settings')).json<{
      events: { action: string; metadata: object }[];
    }>().events;
    expect(events[0]).toMatchObject({
      action: 'settings.embedding_model',
      metadata: { model: 'embeddinggemma' },
    });
  });

  it('finds sections by meaning in chat, and says so', async () => {
    // "postponed" is not in any note: words alone find nothing.
    expect(await ask('Why was it postponed?')).toMatchObject({
      outcome: 'no_matches',
      method: 'words',
    });
    await enable();
    const found = await ask('Why was it postponed?');
    expect(found).toMatchObject({ outcome: 'used', method: 'words_and_meaning' });
    expect(found?.sources.map((s) => [s.path, s.heading])).toEqual([
      ['Launch.md', 'Launch › Timing'],
    ]);
    // Unrelated notes stay out.
    expect(found?.sources.some((s) => s.path === 'Recipes.md')).toBe(false);
    expect(ollama.chats.at(-1)?.messages.at(-1)?.content).toContain('delayed by two weeks');
  });

  it('adds meaning matches to the search page and marks how each note was found', async () => {
    expect(await search('postponed')).toEqual([]);
    await enable();
    const meaning = await search('postponed');
    expect(meaning.map((h) => [h.path, h.match])).toEqual([['Launch.md', 'meaning']]);
    expect(meaning[0]?.snippet).toContain('delayed');
    const both = await search('launch delayed');
    expect(both.map((h) => [h.path, h.match])).toEqual([['Launch.md', 'both']]);
    // The snippet of a note found by words keeps its highlights.
    expect(both[0]?.snippet).toContain(SNIPPET_MARK.start);
  });

  it('embeds new sections after a sync, and falls back to words when Ollama fails', async () => {
    await enable();
    await writeFile(
      path.join(base, 'Vault', 'Money.md'),
      '# Finance\nSpending is 20% over the budget.\n',
    );
    await call('POST', `/api/v1/resources/${resourceId}/sync`);
    const after = await until('ready');
    expect(after.embedded).toBe(after.sections);
    expect((await search('money')).map((h) => h.path)).toEqual(['Money.md']);

    ollama.embedFails = true;
    const fallback = await ask('What about the supplier?');
    expect(fallback).toMatchObject({ outcome: 'used', method: 'words' });
    expect(fallback?.sources[0]?.path).toBe('Launch.md');
  });

  it('reports a failed indexing run and retries when asked', async () => {
    ollama.models.add('embeddinggemma:latest');
    ollama.embedFails = true;
    await call('PUT', '/api/v1/knowledge/semantic', { model: 'embeddinggemma' });
    const failed = await until('error');
    expect(failed.error).toMatch(/embedding failed/);
    ollama.embedFails = false;
    await call('POST', '/api/v1/knowledge/semantic/retry');
    await until('ready');
  });

  it('turning it off drops the embeddings; another account sees none of it', async () => {
    await enable();
    const off = await call('PUT', '/api/v1/knowledge/semantic', { model: null });
    expect(off.json<{ semanticSearch: SemanticSearch }>().semanticSearch).toMatchObject({
      state: 'off',
      embedded: 0,
    });
    expect(await search('postponed')).toEqual([]);
    const [{ count } = { count: -1 }] = await database.sql<{ count: number }[]>`
      select count(*)::int as count from knowledge_chunks where embedding is not null`;
    expect(count).toBe(0);

    await enable();
    // A second account (inserted directly: registration is single-user) sees none of it.
    const [user] = await database.sql<{ id: string }[]>`
      insert into users (email, password_hash, display_name)
      values ('other@example.com', 'x', 'Other') returning id`;
    const token = generateSessionToken();
    await database.sql`
      insert into sessions (id, user_id, expires_at)
      values (${hashSessionToken(token)}, ${user?.id ?? ''}, now() + interval '1 day')`;
    const theirs = await app.inject({
      method: 'GET',
      url: '/api/v1/knowledge/semantic',
      headers: { ...csrf, cookie: `acc_session=${token}` },
    });
    expect(theirs.json<{ semanticSearch: SemanticSearch }>().semanticSearch).toMatchObject({
      state: 'off',
      sections: 0,
    });
  });

  it('rejects invalid model names', async () => {
    const res = await call('PUT', '/api/v1/knowledge/semantic', { model: '../etc' });
    expect(res.statusCode).toBe(400);
  });
});
