import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { filterTools } from './filter';
import { connectMCPClient } from './transport';
import type { MCPServerConfig, MCPTool } from './types';

export async function* listToolPages(client: Client, config: MCPServerConfig) {
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor });
    yield filterTools(config, page.tools);
    cursor = page.nextCursor;
    if (cursor === undefined) return;
    if (seen.has(cursor)) {
      throw new Error(`MCP server "${config.name}" repeated a tools/list cursor`);
    }
    seen.add(cursor);
  } while (true);
}

/**
 * Connect to an MCP server and introspect its available tools.
 */
export async function introspectMCPServer(
  config: MCPServerConfig,
  stderr?: 'inherit' | 'ignore'
): Promise<MCPTool[]> {
  const client = await connectMCPClient(config, 'introspector', process.env, stderr);
  try {
    const tools: MCPTool[] = [];
    for await (const page of listToolPages(client, config)) {
      for (const { name, description, inputSchema } of page) {
        tools.push({ name, description, inputSchema });
      }
    }
    return tools;
  } finally {
    await client.close();
  }
}
