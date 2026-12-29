import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHost, type McpHost } from '../src/mcp.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-stdio.mjs', import.meta.url));
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'acc-mcp-')));

let host: McpHost | undefined;
afterEach(async () => {
  await host?.close();
  host = undefined;
});

const make = () =>
  (host = createMcpHost([
    {
      name: 'fixture',
      command: process.execPath,
      args: [fixture],
      env: { FIXTURE_SECRET: 'from-config' },
      cwd,
    },
  ]));

describe('local MCP servers', () => {
  it('lists the tools of a server set up on this computer', async () => {
    const { tools } = await make().tools({ server: 'fixture' });
    expect(tools).toEqual([
      expect.objectContaining({ name: 'echo', description: 'Says the text back', readOnly: true }),
      expect.objectContaining({ name: 'secret', readOnly: null }),
      expect.objectContaining({ name: 'quit' }),
    ]);
  }, 30_000);

  it('calls a tool, with the env and folder from the config', async () => {
    const h = make();
    expect(await h.call({ server: 'fixture', tool: 'echo', input: { text: 'hi' } })).toEqual({
      text: 'echo: hi',
      isError: false,
    });
    const out = await h.call({ server: 'fixture', tool: 'secret' });
    expect(out.text.split('|')[0]).toBe('from-config');
    expect(realpathSync(out.text.split('|')[1]!)).toBe(cwd);
  }, 30_000);

  it('refuses a server that is not set up here', async () => {
    await expect(make().tools({ server: 'other' })).rejects.toMatchObject({
      code: 'unknown_server',
    });
  });

  it('starts a server again after it stopped', async () => {
    const h = make();
    expect((await h.call({ server: 'fixture', tool: 'quit' })).text).toBe('bye');
    await new Promise((r) => setTimeout(r, 500));
    expect((await h.call({ server: 'fixture', tool: 'echo', input: { text: 'again' } })).text).toBe(
      'echo: again',
    );
  }, 30_000);

  it('says so when a server cannot start', async () => {
    host = createMcpHost([{ name: 'broken', command: 'acc-no-such-command-xyz', args: [] }]);
    await expect(host.tools({ server: 'broken' })).rejects.toMatchObject({ code: 'server_failed' });
  }, 30_000);
});
