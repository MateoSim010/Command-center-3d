// A small MCP server over stdio for the agent's tests (M36).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'fixture', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'echo',
      description: 'Says the text back',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    },
    { name: 'secret', description: 'Shows FIXTURE_SECRET', inputSchema: { type: 'object' } },
    { name: 'quit', description: 'Stops the server', inputSchema: { type: 'object' } },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  if (name === 'echo') return { content: [{ type: 'text', text: `echo: ${args.text ?? ''}` }] };
  if (name === 'secret') {
    return {
      content: [{ type: 'text', text: `${process.env.FIXTURE_SECRET ?? ''}|${process.cwd()}` }],
    };
  }
  if (name === 'quit') {
    setTimeout(() => process.exit(0), 20);
    return { content: [{ type: 'text', text: 'bye' }] };
  }
  return { content: [{ type: 'text', text: `no tool ${name}` }], isError: true };
});
await server.connect(new StdioServerTransport());
