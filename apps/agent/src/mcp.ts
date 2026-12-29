import { type AgentMcpServer, mcpCallParamsSchema, mcpToolsParamsSchema } from '@acc/contracts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { AgentError } from './guard.js';

/**
 * MCP servers on this computer (Phase 5 · M36). The owner sets them up here only
 * (`acc-agent mcp add`); the app can list their tools and call them, never start a command of
 * its own. Each server is started on first use and kept running until the agent stops.
 */

export type LocalMcpServer = AgentMcpServer & {
  env?: Record<string, string>;
  cwd?: string | undefined;
};

const START_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_TEXT = 50_000;

export interface McpHost {
  tools(params: unknown): Promise<{ tools: unknown[] }>;
  call(params: unknown): Promise<{ text: string; isError: boolean }>;
  close(): Promise<void>;
}

function resultText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const text = content
    .map((c: { type?: string; text?: unknown; resource?: { uri?: string } }) => {
      if (c.type === 'text' && typeof c.text === 'string') return c.text;
      if (c.type === 'resource') return `[resource ${c.resource?.uri ?? ''}]`;
      return `[${c.type ?? 'content'} not shown]`;
    })
    .join('\n');
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
}

const failed = (name: string, error: unknown) =>
  new AgentError(
    'server_failed',
    `The MCP server "${name}" on this computer failed: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`,
  );

export function createMcpHost(servers: readonly LocalMcpServer[]): McpHost {
  const clients = new Map<string, Promise<Client>>();

  function server(name: string): LocalMcpServer {
    const s = servers.find((x) => x.name === name);
    if (!s)
      throw new AgentError('unknown_server', `No MCP server named "${name}" on this computer`);
    return s;
  }

  function client(s: LocalMcpServer): Promise<Client> {
    let c = clients.get(s.name);
    if (!c) {
      c = (async () => {
        const transport = new StdioClientTransport({
          command: s.command,
          args: s.args,
          env: { ...getDefaultEnvironment(), ...s.env },
          ...(s.cwd && { cwd: s.cwd }),
          stderr: 'ignore',
        });
        const created = new Client({ name: 'ai-command-center-agent', version: '1.0.0' });
        // A server that exits is started again on the next use.
        transport.onclose = () => clients.delete(s.name);
        try {
          await created.connect(transport, { timeout: START_TIMEOUT_MS });
        } catch (error) {
          clients.delete(s.name);
          await created.close().catch(() => {});
          throw failed(s.name, error);
        }
        return created;
      })();
      clients.set(s.name, c);
    }
    return c;
  }

  return {
    async tools(params) {
      const { server: name } = mcpToolsParamsSchema.parse(params);
      const c = await client(server(name));
      const tools: unknown[] = [];
      let cursor: string | undefined;
      try {
        do {
          const page = await c.listTools(cursor ? { cursor } : {}, { timeout: START_TIMEOUT_MS });
          for (const t of page.tools) {
            tools.push({
              name: t.name,
              description: (t.description ?? t.title ?? '').slice(0, 2000),
              readOnly: t.annotations?.readOnlyHint ?? null,
              inputSchema: t.inputSchema,
            });
          }
          cursor = page.nextCursor;
        } while (cursor && tools.length < 500);
      } catch (error) {
        throw failed(name, error);
      }
      return { tools };
    },

    async call(params) {
      const { server: name, tool, input } = mcpCallParamsSchema.parse(params);
      const c = await client(server(name));
      try {
        const result = await c.callTool({ name: tool, arguments: input }, undefined, {
          timeout: CALL_TIMEOUT_MS,
        });
        return { text: resultText(result.content), isError: result.isError === true };
      } catch (error) {
        return {
          text: `The MCP server "${name}" failed: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`,
          isError: true,
        };
      }
    },

    async close() {
      const all = [...clients.values()];
      clients.clear();
      await Promise.all(all.map((c) => c.then((x) => x.close()).catch(() => {})));
    },
  };
}
