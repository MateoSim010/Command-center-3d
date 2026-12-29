import { describe, expect, it } from 'vitest';
import { inspectPlugin, PLUGIN_FORMAT, type PluginContents, pluginSchema } from './plugins.js';

const base: PluginContents = {
  format: PLUGIN_FORMAT,
  name: 'kit',
  version: '1.0.0',
  description: '',
  agents: [],
  integrations: [],
  workflows: [],
};
const agent = (tools: string[], integrations: string[] = []) => ({
  name: 'A',
  description: '',
  instructions: 'Do it.',
  tools,
  integrations,
});

describe('plugins', () => {
  it('names what an agent may do and where an integration sends data', () => {
    const codes = inspectPlugin({
      ...base,
      agents: [
        agent(['read_file', 'write_file']) as never,
        agent(['web_search']) as never,
        agent(['desktop_screenshot']) as never,
      ],
      integrations: [{ name: 'Shop', url: 'https://shop.example.com/mcp' }],
    }).map((f) => `${f.code}:${f.detail}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        'changes_files:write_file',
        'reads_private:read_file',
        'web:web_search',
        'desktop:desktop_screenshot',
        'sends_to:shop.example.com',
      ]),
    );
  });

  it('allows no mix of tools an agent the owner makes could not have', () => {
    const parse = (a: object) =>
      pluginSchema.safeParse({ ...base, hash: '0'.repeat(64), agents: [a] }).success;
    expect(parse(agent(['read_note']))).toBe(true);
    expect(parse(agent(['read_note', 'web_search']))).toBe(false);
    expect(parse(agent(['read_note'], ['Shop']))).toBe(false);
    expect(parse(agent(['read_note', 'read_note']))).toBe(false);
    expect(parse({ ...agent([]), name: '' })).toBe(false);
  });

  it('keeps tokens out: an integration is only a name and an address', () => {
    const r = pluginSchema.safeParse({
      ...base,
      hash: '0'.repeat(64),
      integrations: [{ name: 'Shop', url: 'https://user:pw@shop.example.com/mcp' }],
    });
    expect(r.success).toBe(false);
  });
});
