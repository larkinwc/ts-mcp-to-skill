import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const server = new Server(
  { name: 'paginated', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

function tool(name: string) {
  return { name, description: `Run ${name}`, inputSchema: { type: 'object' as const } };
}

server.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
  switch (params?.cursor) {
    case undefined:
      return { tools: [tool('read_first'), tool('write')], nextCursor: 'p/2=' };
    case 'p/2=':
      return { tools: [tool('read_private')], nextCursor: '' };
    case '':
      return {
        tools: [tool('read_last'), tool('fail')],
        nextCursor: process.env.REPEAT_CURSOR ? 'p/2=' : undefined,
      };
    default:
      throw new Error('Unexpected cursor');
  }
});

server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
  if (params.name === 'fail') {
    return { isError: true, content: [{ type: 'text', text: 'Request rejected' }] };
  }
  return { content: [{ type: 'text', text: params.name }] };
});

await server.connect(new StdioServerTransport());
