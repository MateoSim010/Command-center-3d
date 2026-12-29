import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Minimal stand-in for an Ollama server (the parts the app uses), for tests: no GPU, no
 * downloads. Pulling a model "installs" it after a few progress steps.
 */
export interface MockOllama {
  url: string;
  /** Installed model names. */
  models: Set<string>;
  /** Chat request bodies received, in order. */
  chats: { model: string; messages: { role: string; content: string }[] }[];
  /** Number of texts embedded, per request. */
  embeds: number[];
  /** While true, embedding requests fail (Ollama stopped). */
  embedFails: boolean;
  close(): Promise<void>;
}

/** Words the fake embedding model treats as meaning the same, so paraphrases match. */
const SYNONYMS: string[][] = [
  ['postponed', 'delayed', 'deferred', 'later', 'uitgesteld', 'vertraagd', 'slipped'],
  ['budget', 'money', 'cost', 'costs', 'spending', 'geld', 'kosten'],
  ['launch', 'release', 'ship', 'lancering', 'livegang'],
];
const CANONICAL = new Map(SYNONYMS.flatMap((g) => g.map((w) => [w, g[0] ?? w] as const)));
/** Instruction words that the real models put in front of every text. */
const IGNORED = new Set([
  'title',
  'text',
  'task',
  'search',
  'result',
  'query',
  'search_document',
  'search_query',
  'none',
  'the',
  'it',
  'by',
  'of',
  'because',
  'a',
  'an',
  'is',
  'was',
  'of',
  'to',
  'and',
  'why',
  'what',
  'de',
  'het',
  'een',
  'is',
]);
const DIMS = 512;

/** A deterministic bag-of-concepts vector: same meaning, same direction. */
export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}_]+/u)) {
    if (raw.length < 2 || IGNORED.has(raw)) continue;
    const word = CANONICAL.get(raw) ?? raw;
    let h = 0;
    for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % DIMS] = 1; // presence, not counts: closer to how real models behave
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

export async function startMockOllama(
  opts: { port?: number; models?: string[]; stepDelayMs?: number } = {},
): Promise<MockOllama> {
  const models = new Set(opts.models ?? []);
  const chats: MockOllama['chats'] = [];
  const state = { embeds: [] as number[], embedFails: false };
  const delay = () => new Promise((r) => setTimeout(r, opts.stepDelayMs ?? 20));

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      void (async () => {
        const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
        const line = (o: object) => res.write(`${JSON.stringify(o)}\n`);
        const route = `${req.method} ${req.url}`;
        if (route === 'GET /api/version') return res.end(JSON.stringify({ version: 'mock' }));
        if (route === 'GET /api/tags') {
          return res.end(
            JSON.stringify({
              models: [...models].map((name) => ({
                name,
                size: 2_000_000_000,
                details: { parameter_size: name.includes('3b') ? '3.2B' : '7.6B' },
              })),
            }),
          );
        }
        if (route === 'POST /api/chat') {
          const chat = body as unknown as MockOllama['chats'][number];
          chats.push(chat);
          if (!models.has(chat.model)) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ error: `model "${chat.model}" not found` }));
          }
          const last = chat.messages.at(-1)?.content ?? '';
          for (const part of ['Local reply', ' to: ', last.split('\n').at(-1) ?? '']) {
            line({ message: { role: 'assistant', content: part }, done: false });
            await delay();
          }
          line({ done: true, done_reason: 'stop', prompt_eval_count: 20, eval_count: 3 });
          return res.end();
        }
        if (route === 'POST /api/embed') {
          const model = String(body.model);
          if (state.embedFails) {
            res.statusCode = 500;
            return res.end(JSON.stringify({ error: 'embedding failed' }));
          }
          if (![...models].some((m) => m === model || m === `${model}:latest`)) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ error: `model "${model}" not found` }));
          }
          const input = (body.input as string[] | undefined) ?? [];
          state.embeds.push(input.length);
          return res.end(JSON.stringify({ model, embeddings: input.map(fakeEmbedding) }));
        }
        if (route === 'POST /api/pull') {
          const name = String(body.model);
          if (name.startsWith('missing')) {
            line({ error: 'pull model manifest: file does not exist' });
            return res.end();
          }
          line({ status: 'pulling manifest' });
          for (const completed of [0, 500_000_000, 1_000_000_000]) {
            await delay();
            line({ status: 'downloading', total: 1_000_000_000, completed });
          }
          models.add(name);
          line({ status: 'success' });
          return res.end();
        }
        if (route === 'DELETE /api/delete') {
          models.delete(String(body.model));
          return res.end();
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      })();
    });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    models,
    chats,
    get embeds() {
      return state.embeds;
    },
    get embedFails() {
      return state.embedFails;
    },
    set embedFails(v: boolean) {
      state.embedFails = v;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
