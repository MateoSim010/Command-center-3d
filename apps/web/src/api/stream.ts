import type { RespondRequest } from '@acc/contracts';
import {
  apiErrorSchema,
  type ChatStreamEvent,
  chatStreamEventSchema,
  CSRF_HEADER,
} from '@acc/contracts';
import { ApiRequestError } from './client.js';

/**
 * Splits a server-sent-event byte stream into parsed events. Tolerates events split
 * across chunks; ignores comments and unknown fields. Malformed events are skipped.
 */
export async function* readEventStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ChatStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
    buffer = (buffer + text).replace(/\r\n/g, '\n');
    let end: number;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        const parsed = chatStreamEventSchema.safeParse(JSON.parse(data));
        if (parsed.success) yield parsed.data;
      } catch {
        // Not JSON: skip.
      }
    }
    if (done) return;
  }
}

/**
 * POST /conversations/:id/respond. Errors before streaming starts (no provider,
 * unknown model, reply already running) are thrown as ApiRequestError; errors after
 * that arrive as an `error` event.
 */
export async function* streamReply(
  conversationId: string,
  body: RespondRequest,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): AsyncGenerator<ChatStreamEvent> {
  let res: Response;
  try {
    res = await fetchImpl(`/api/v1/conversations/${conversationId}/respond`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json',
        [CSRF_HEADER]: '1',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) return;
    throw new ApiRequestError(0, 'network_error', 'Cannot reach the server', { cause: err });
  }
  if (!res.ok || !res.body) {
    const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null));
    throw parsed.success
      ? new ApiRequestError(res.status, parsed.data.error.code, parsed.data.error.message)
      : new ApiRequestError(res.status, 'http_error', `Request failed (${res.status})`);
  }
  try {
    yield* readEventStream(res.body);
  } catch (err) {
    if (signal.aborted) return;
    throw new ApiRequestError(0, 'network_error', 'The connection was interrupted', { cause: err });
  }
}
