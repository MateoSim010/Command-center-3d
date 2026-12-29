import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './client.js';
import { readEventStream, streamReply } from './stream.js';

const message = {
  id: '00000000-0000-4000-8000-000000000001',
  conversationId: '00000000-0000-4000-8000-000000000002',
  role: 'assistant',
  content: '',
  status: 'streaming',
  model: 'claude-opus-5-5',
  inputTokens: null,
  outputTokens: null,
  error: null,
  costUsd: null,
  routing: null,
  retrieval: null,
  createdAt: '2026-12-09T10:00:00.000Z',
};

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

describe('readEventStream', () => {
  it('parses events split across chunks and skips noise', async () => {
    const start = `data: ${JSON.stringify({ type: 'start', message })}\n\n`;
    const events = await collect(
      readEventStream(
        streamOf([
          start.slice(0, 10),
          start.slice(10),
          ': keep-alive\n\n',
          'data: not json\n\n',
          'event: delta\r\ndata: {"type":"delta","te',
          'xt":"Hi"}\r\n\r\n',
          'data: {"type":"unknown"}\n\n',
        ]),
      ),
    );
    expect(events).toEqual([
      { type: 'start', message },
      { type: 'delta', text: 'Hi' },
    ]);
  });
});

describe('streamReply', () => {
  it('throws the API error when the request is refused before streaming', async () => {
    const fetchImpl = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { code: 'provider_not_connected', message: 'Connect a provider' },
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
      );
    const gen = streamReply('id', {}, new AbortController().signal, fetchImpl);
    await expect(gen.next()).rejects.toMatchObject({
      constructor: ApiRequestError,
      status: 409,
      code: 'provider_not_connected',
    });
  });

  it('sends the CSRF header and yields streamed events', async () => {
    let headers: HeadersInit | undefined;
    const fetchImpl = (_: RequestInfo | URL, init?: RequestInit) => {
      headers = init?.headers;
      return Promise.resolve(
        new Response(streamOf(['data: {"type":"delta","text":"ok"}\n\n']), { status: 200 }),
      );
    };
    const events = await collect(streamReply('id', {}, new AbortController().signal, fetchImpl));
    expect(events).toEqual([{ type: 'delta', text: 'ok' }]);
    expect(headers).toMatchObject({ 'x-acc-request': '1' });
  });
});
