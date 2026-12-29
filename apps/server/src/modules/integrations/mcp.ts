import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AppError } from '../../http/errors.js';

/**
 * A client for one MCP server over Streamable HTTP (Phase 5 · M35). The official SDK speaks the
 * protocol; this file adds time limits, the owner's token and plain-language errors.
 */

const CONNECT_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 60_000;
/** What one tool result may add to the conversation, at most (the agent cuts longer). */
const MAX_TEXT = 50_000;

export interface McpToolInfo {
  name: string;
  description: string;
  readOnly: boolean | null;
  inputSchema: Record<string, unknown>;
}

export interface McpConnection {
  listTools(): Promise<McpToolInfo[]>;
  callTool(
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ text: string; isError: boolean }>;
  close(): Promise<void>;
}

export type McpConnector = (url: string, token: string | null) => Promise<McpConnection>;

const unreachable = (detail: string) =>
  new AppError(502, 'integration_unreachable', `The integration could not be reached: ${detail}`);

function describe(error: unknown): string {
  if (error instanceof Error) {
    if (/401|403|unauthori[sz]ed|forbidden/i.test(error.message)) {
      return 'it refused the token (check or replace it)';
    }
    if (/abort|timeout|timed out/i.test(error.message)) return 'it did not answer in time';
    return error.message.slice(0, 300);
  }
  return 'unknown error';
}

/** The text parts of a tool result; pictures and files are named, not passed on. */
function resultText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts = content.map((c: { type?: string; text?: unknown; resource?: { uri?: string } }) => {
    if (c.type === 'text' && typeof c.text === 'string') return c.text;
    if (c.type === 'resource') return `[resource ${c.resource?.uri ?? ''}]`;
    return `[${c.type ?? 'content'} not shown]`;
  });
  const text = parts.join('\n');
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
}

export const connectMcp: McpConnector = async (url, token) => {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      // A redirect could carry the token to another host.
      redirect: 'error',
    },
  });
  const client = new Client({ name: 'ai-command-center', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (error) {
    await client.close().catch(() => {});
    throw unreachable(describe(error));
  }
  return {
    async listTools() {
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      try {
        do {
          const page = await client.listTools(cursor ? { cursor } : {}, {
            timeout: CONNECT_TIMEOUT_MS,
          });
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
        throw unreachable(describe(error));
      }
      return tools;
    },
    async callTool(name, input, signal) {
      try {
        const result = await client.callTool({ name, arguments: input }, undefined, {
          timeout: CALL_TIMEOUT_MS,
          ...(signal && { signal }),
        });
        return { text: resultText(result.content), isError: result.isError === true };
      } catch (error) {
        if (signal?.aborted) throw error;
        return { text: `The integration failed: ${describe(error)}`, isError: true };
      }
    },
    close: () => client.close(),
  };
};
