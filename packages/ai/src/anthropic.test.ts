import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANTHROPIC_MODELS, createAnthropicAdapter, trimAnthropicImages } from './anthropic.js';
import { costUsd } from './cost.js';
import { type MockAnthropic, startMockAnthropic } from './testing/mock-anthropic.js';
import { type ChatEvent, ProviderError } from './types.js';

const KEY = 'sk-ant-test-valid';

async function collect(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

describe('Anthropic adapter (against a mock API)', () => {
  let mock: MockAnthropic;
  beforeEach(async () => {
    mock = await startMockAnthropic({ reply: () => ['Hello', ', ', 'world'] });
  });
  afterEach(() => mock.close());

  const adapter = () => createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 });

  it('verifies a valid key and rejects an invalid one', async () => {
    await expect(adapter().verifyKey(KEY)).resolves.toBeUndefined();
    await expect(adapter().verifyKey('sk-ant-wrong')).rejects.toMatchObject({
      kind: 'invalid_key',
    });
  });

  it('streams text deltas and finishes with usage and the serving model', async () => {
    const events = await collect(
      adapter().streamChat({
        apiKey: KEY,
        model: 'claude-opus-5-5',
        system: 'Be brief.',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    );
    const text = events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    expect(text).toBe('Hello, world');
    const done = events.at(-1);
    expect(done).toMatchObject({ type: 'done', model: 'claude-opus-5-5', stopReason: 'end_turn' });
    expect(done?.type === 'done' && done.usage.outputTokens).toBeGreaterThan(0);
  });

  it('sends the system prompt, explicit effort, and refusal fallbacks for Opus 5.5', async () => {
    await collect(
      adapter().streamChat({
        apiKey: KEY,
        model: 'claude-opus-5-5',
        system: 'Be brief.',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    );
    const [body] = mock.requests;
    expect(body).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'Be brief.',
      max_tokens: 64000,
      fallbacks: 'default',
      output_config: { effort: 'medium' },
    });
    expect(String(mock.headers[0]?.['anthropic-beta'])).toContain(
      'server-side-fallback-2026-07-01',
    );
  });

  it('does not request server-side fallbacks for Haiku 5.5', async () => {
    await collect(
      adapter().streamChat({
        apiKey: KEY,
        model: 'claude-haiku-5-5',
        system: '',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    );
    expect(mock.requests[0]?.fallbacks).toBeUndefined();
  });

  it('maps API errors to provider error kinds', async () => {
    mock.options.failWith = { status: 429, type: 'rate_limit_error', message: 'slow down' };
    await expect(
      collect(
        adapter().streamChat({
          apiKey: KEY,
          model: 'claude-opus-5-5',
          system: '',
          messages: [{ role: 'user', content: 'Hi' }],
        }),
      ),
    ).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('reports a refusal as an error', async () => {
    mock.options.refuse = true;
    const error = await collect(
      adapter().streamChat({
        apiKey: KEY,
        model: 'claude-opus-5-5',
        system: '',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'refused' });
  });

  it('stops when aborted', async () => {
    mock.options.reply = () => Array.from({ length: 50 }, () => 'x');
    mock.options.chunkDelayMs = 20;
    const controller = new AbortController();
    const received: string[] = [];
    const error = await (async () => {
      for await (const e of adapter().streamChat({
        apiKey: KEY,
        model: 'claude-opus-5-5',
        system: '',
        messages: [{ role: 'user', content: 'Hi' }],
        signal: controller.signal,
      })) {
        if (e.type === 'text') received.push(e.text);
        if (received.length === 3) controller.abort();
      }
    })().catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'aborted' });
    expect(received.length).toBeLessThan(50);
  });
});

describe('costUsd', () => {
  it('prices input, output and cache tokens', () => {
    const opus = ANTHROPIC_MODELS.find((m) => m.id === 'claude-opus-5-5')!;
    expect(
      costUsd(opus, {
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      }),
    ).toBe(6); // $4 input + $2 output
    expect(
      costUsd(opus, {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 1_000_000,
        cacheCreationInputTokens: 1_000_000,
      }),
    ).toBe(5.2); // $0.20 reads + $5 writes (1.25 × $4)
  });
});

describe('screenshots in agent transcripts (M26)', () => {
  const driver = createAnthropicAdapter().agent!;
  const shot = (n: number) =>
    driver.results([
      {
        id: `t${n}`,
        content: `screen ${n}`,
        isError: false,
        image: { mediaType: 'image/jpeg', data: `img${n}` },
      },
    ])[0];
  const images = (t: unknown[]) => JSON.stringify(t).match(/"type":"image"/g)?.length ?? 0;

  it('sends a tool result with its screenshot as text plus an image block', () => {
    expect(driver.vision).toBe(true);
    expect(shot(1)).toEqual({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [
            { type: 'text', text: 'screen 1' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'img1' } },
          ],
        },
      ],
    });
  });

  it('keeps the newest screenshots once there are too many, and can remove them all', () => {
    const transcript = [{ role: 'user', content: 'task' }, shot(1), shot(2), shot(3), shot(4)];
    expect(trimAnthropicImages(transcript, 4, 2)).toBe(transcript);
    const trimmed = trimAnthropicImages(transcript, 3, 2);
    expect(images(trimmed)).toBe(2);
    expect(JSON.stringify(trimmed)).toContain('img3');
    expect(JSON.stringify(trimmed)).toContain('img4');
    expect(JSON.stringify(trimmed)).not.toContain('img1');
    expect(JSON.stringify(trimmed)).toContain('older screenshot was removed');
    expect(images(transcript)).toBe(4);
    expect(images(trimAnthropicImages(transcript, 0, 0))).toBe(0);
  });
});
