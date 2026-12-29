import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAnthropicAdapter } from './anthropic.js';
import { type MockAnthropic, type MockTurn, startMockAnthropic } from './testing/mock-anthropic.js';
import { ProviderError } from './types.js';

let mock: MockAnthropic;
let script: MockTurn[] = [];
beforeAll(async () => {
  mock = await startMockAnthropic({ turn: () => script.shift() ?? { text: 'Done.' } });
});
afterAll(() => mock.close());

const tools = [
  {
    name: 'read_file',
    description: 'Read a file',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
];

describe('Anthropic agent turns', () => {
  it('runs a tool turn, then returns the whole transcript unchanged on the next turn', async () => {
    const driver = createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 }).agent!;
    script = [
      {
        thinking: true,
        text: 'Let me look.',
        toolUses: [{ name: 'read_file', input: { path: 'a.md' } }],
      },
      { text: 'The file says hello.' },
    ];
    const request = {
      apiKey: 'sk-ant-test-valid',
      model: 'claude-opus-5-5',
      system: 'You are a researcher.',
      tools,
    };
    let transcript = driver.start('What is in a.md?');
    const first = await driver.turn({ ...request, transcript });
    expect(first).toMatchObject({
      stop: 'tool_use',
      text: 'Let me look.',
      calls: [{ name: 'read_file', input: { path: 'a.md' } }],
    });
    transcript = [
      ...transcript,
      ...first.append,
      ...driver.results([{ id: first.calls[0]!.id, content: 'hello', isError: false }]),
    ];
    const second = await driver.turn({ ...request, transcript });
    expect(second).toMatchObject({ stop: 'done', text: 'The file says hello.', calls: [] });

    const sent = mock.requests.at(-1)!;
    // Tools stream their input; the transcript is cached; nothing was rewritten.
    expect(sent.tools?.[0]).toMatchObject({ name: 'read_file', eager_input_streaming: true });
    expect((sent as unknown as { cache_control: unknown }).cache_control).toEqual({
      type: 'ephemeral',
    });
    const assistant = sent.messages[1]!.content as Record<string, unknown>[];
    expect(assistant[0]).toMatchObject({ type: 'thinking', signature: 'sig-1' });
    expect(assistant[2]).toMatchObject({ type: 'tool_use', name: 'read_file' });
    expect(sent.messages[2]!.content).toEqual([
      { type: 'tool_result', tool_use_id: first.calls[0]!.id, content: 'hello' },
    ]);
  });

  it('marks a turn cut off at the output limit, and reports refusals', async () => {
    const driver = createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 }).agent!;
    const request = {
      apiKey: 'sk-ant-test-valid',
      model: 'claude-haiku-5-5',
      system: 's',
      tools,
      transcript: driver.start('go'),
    };
    script = [{ toolUses: [{ name: 'read_file', input: { path: 'x' } }], truncated: true }];
    expect((await driver.turn(request)).stop).toBe('truncated');

    const refusing = await startMockAnthropic({ refuse: true });
    const other = createAnthropicAdapter({ baseURL: refusing.url, maxRetries: 0 }).agent!;
    // Without tools the mock streams a plain (refused) reply.
    await expect(other.turn({ ...request, tools: [] })).rejects.toMatchObject({ kind: 'refused' });
    await expect(other.turn({ ...request, tools: [] })).rejects.toBeInstanceOf(ProviderError);
    await refusing.close();
  });
});
