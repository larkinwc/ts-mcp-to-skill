import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { listToolPages } from '../mcp/client';
import { assertToolAllowed } from '../mcp/filter';
import { connectMCPClient } from '../mcp/transport';
import type { MCPServerConfig } from '../mcp/types';

export class MCPExecutor {
  private client: Client | null = null;

  constructor(private readonly config: MCPServerConfig) {}

  async connect(): Promise<Client> {
    if (!this.client) {
      this.client = await connectMCPClient(this.config, 'executor');
    }
    return this.client;
  }

  async listTools(): Promise<{ name: string; description?: string }[]> {
    const client = await this.connect();
    const tools: { name: string; description?: string }[] = [];
    for await (const page of listToolPages(client, this.config)) {
      for (const { name, description } of page) {
        tools.push({ name, description });
      }
    }
    return tools;
  }

  async describeTool(toolName: string): Promise<unknown> {
    assertToolAllowed(this.config, toolName);
    const client = await this.connect();
    for await (const page of listToolPages(client, this.config)) {
      const tool = page.find((candidate) => candidate.name === toolName);
      if (tool) {
        return {
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        };
      }
    }
    return null;
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    assertToolAllowed(this.config, toolName);
    const client = await this.connect();
    const response = await client.callTool({
      name: toolName,
      arguments: args,
    });
    if (response.isError) {
      const detail = Array.isArray(response.content)
        ? response.content
            .filter((block) => block.type === 'text')
            .map((block) => block.text)
            .join('\n')
        : '';
      throw new Error(`MCP tool "${toolName}" failed${detail ? `: ${detail}` : ''}`);
    }
    return response.content;
  }

  async close(): Promise<void> {
    if (!this.client) return;
    await this.client.close();
    this.client = null;
  }
}
