import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'math', version: '1.0.0' });
server.registerTool('square', { inputSchema: { n: z.number() } },
  ({ n }) => ({ content: [{ type: 'text', text: String(n * n) }] }));
await server.connect(new StdioServerTransport());
