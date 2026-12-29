import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Minimal stand-in for the Anthropic Messages API, speaking the real wire format
 * (JSON + server-sent events) so the official SDK can be exercised end to end in tests
 * without network access or cost. Not a complete implementation of the API.
 */
export interface MockAnthropicOptions {
  /** Keys accepted by the mock; anything else gets a 401. */
  validKeys?: string[];
  /** Text chunks streamed for each reply. Defaults to echoing the last user message. */
  reply?: (body: MockRequestBody) => string[];
  /** Force an error response instead of a reply. */
  failWith?: { status: number; type: string; message: string } | undefined;
  /** Emit a refusal stop reason instead of a normal end_turn. */
  refuse?: boolean;
  /** Delay between streamed chunks, ms. */
  chunkDelayMs?: number;
  /** Port to listen on; 0 (default) picks a free one. */
  port?: number;
  /**
   * Agent turns: when set and the request has tools, the reply is this turn (text and/or tool
   * calls, optionally preceded by a thinking block) instead of `reply`.
   */
  turn?: (body: MockRequestBody) => MockTurn;
}

export interface MockTurn {
  /** Emit a thinking block first (with a signature, as the real API does). */
  thinking?: boolean;
  text?: string;
  toolUses?: { name: string; input: unknown }[];
  /** Cut the turn off at the output limit. */
  truncated?: boolean;
  /** Wait this long before answering (to test stopping a run). */
  delayMs?: number;
  /** Answer this turn with an API error instead (one agent fails while others go on). */
  error?: { status: number; type: string; message: string };
}

export interface MockRequestBody {
  model: string;
  system?: string;
  max_tokens: number;
  messages: { role: string; content: string | Record<string, unknown>[] }[];
  tools?: { name: string; eager_input_streaming?: boolean }[];
  fallbacks?: unknown;
  output_config?: unknown;
}

export interface MockAnthropic {
  url: string;
  /** Request bodies received on /v1/messages, in order. */
  requests: MockRequestBody[];
  /** Headers of those requests. */
  headers: IncomingMessage['headers'][];
  options: MockAnthropicOptions;
  close(): Promise<void>;
}

export async function startMockAnthropic(
  options: MockAnthropicOptions = {},
): Promise<MockAnthropic> {
  const requests: MockRequestBody[] = [];
  const headers: IncomingMessage['headers'][] = [];
  const state: MockAnthropicOptions = { validKeys: ['sk-ant-test-valid'], ...options };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        // SDK 1.x sends the key as a bearer token; older clients use x-api-key.
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        const key = bearer ?? req.headers['x-api-key'];
        const sendError = (status: number, type: string, message: string) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'error', error: { type, message } }));
        };
        if (typeof key !== 'string' || !state.validKeys?.includes(key)) {
          return sendError(401, 'authentication_error', 'invalid x-api-key');
        }
        const path = (req.url ?? '').split('?')[0] ?? '';

        if (req.method === 'GET' && path.startsWith('/v1/models/')) {
          const id = decodeURIComponent(path.slice('/v1/models/'.length));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              type: 'model',
              id,
              display_name: id,
              created_at: '2026-01-01T00:00:00Z',
            }),
          );
          return;
        }

        if (req.method === 'POST' && path === '/v1/messages') {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as MockRequestBody;
          requests.push(body);
          headers.push(req.headers);
          if (state.failWith) {
            return sendError(state.failWith.status, state.failWith.type, state.failWith.message);
          }
          if (state.turn && body.tools?.length) {
            const turn = state.turn(body);
            if (turn.delayMs) await new Promise((r) => setTimeout(r, turn.delayMs));
            if (res.destroyed) return;
            if (turn.error)
              return sendError(turn.error.status, turn.error.type, turn.error.message);
            return sendTurn(body, turn);
          }
          const lastContent = body.messages.at(-1)?.content ?? '';
          const last = typeof lastContent === 'string' ? lastContent : JSON.stringify(lastContent);
          const parts = state.reply?.(body) ?? ['Echo: ', last];
          const text = parts.join('');
          const inputTokens = Math.ceil(JSON.stringify(body.messages).length / 4);
          const outputTokens = Math.max(1, Math.ceil(text.length / 4));

          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          const send = (event: string, data: object) =>
            res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
          send('message_start', {
            message: {
              id: 'msg_mock',
              type: 'message',
              role: 'assistant',
              model: body.model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: inputTokens, output_tokens: 1 },
            },
          });
          send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
          for (const part of parts) {
            if (res.destroyed) return;
            send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: part } });
            if (state.chunkDelayMs) await new Promise((r) => setTimeout(r, state.chunkDelayMs));
          }
          send('content_block_stop', { index: 0 });
          send('message_delta', {
            delta: { stop_reason: state.refuse ? 'refusal' : 'end_turn', stop_sequence: null },
            usage: { output_tokens: outputTokens },
          });
          send('message_stop', {});
          res.end();
          return;
        }
        sendError(404, 'not_found_error', 'not found');

        function sendTurn(body: MockRequestBody, turn: MockTurn) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          const send = (event: string, data: object) =>
            res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
          send('message_start', {
            message: {
              id: `msg_mock_${requests.length}`,
              type: 'message',
              role: 'assistant',
              model: body.model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: {
                input_tokens: Math.ceil(JSON.stringify(body.messages).length / 4),
                output_tokens: 1,
              },
            },
          });
          let index = 0;
          if (turn.thinking) {
            send('content_block_start', {
              index,
              content_block: { type: 'thinking', thinking: '', signature: '' },
            });
            send('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: '' } });
            send('content_block_delta', {
              index,
              delta: { type: 'signature_delta', signature: `sig-${requests.length}` },
            });
            send('content_block_stop', { index: index++ });
          }
          if (turn.text) {
            send('content_block_start', { index, content_block: { type: 'text', text: '' } });
            send('content_block_delta', { index, delta: { type: 'text_delta', text: turn.text } });
            send('content_block_stop', { index: index++ });
          }
          for (const [i, use] of (turn.toolUses ?? []).entries()) {
            send('content_block_start', {
              index,
              content_block: {
                type: 'tool_use',
                id: `toolu_${requests.length}_${i}`,
                name: use.name,
                input: {},
              },
            });
            send('content_block_delta', {
              index,
              delta: { type: 'input_json_delta', partial_json: JSON.stringify(use.input) },
            });
            send('content_block_stop', { index: index++ });
          }
          const stop = turn.truncated
            ? 'max_tokens'
            : turn.toolUses?.length
              ? 'tool_use'
              : 'end_turn';
          send('message_delta', {
            delta: { stop_reason: stop, stop_sequence: null },
            usage: { output_tokens: 50 },
          });
          send('message_stop', {});
          res.end();
        }
      })();
    });
  });

  await new Promise<void>((resolve) => server.listen(state.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    headers,
    options: state,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
