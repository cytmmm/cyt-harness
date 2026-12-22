import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Ajv } from 'ajv';
import { z } from 'zod';
import { buildTool } from './tools/buildTool.js';

const identifier = z.string().regex(/^[a-zA-Z0-9_-]+$/);
export const serverConfig = z.record(identifier, z.union([
  z.strictObject({ command: z.string().min(1), args: z.array(z.string()).optional() }),
  z.strictObject({ url: z.httpUrl() }),
]));

// Keep array order (e.g. tuple schemas), normalize object keys from remote servers.
function orderedSchema(schema: object): object {
  return JSON.parse(JSON.stringify(schema, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  }));
}

function remoteTool(client: Client, server: string, remote: string, description: string, schema: object) {
  const name = 'mcp__' + server + '__' + identifier.parse(remote);
  const validate = new Ajv({ strictSchema: false, validateFormats: false }).compile(schema);
  const tool = buildTool({
    name, description, schema: z.record(z.string(), z.unknown()),
    validate(input) {
      if (!validate(input)) throw new Error('MCP 参数错误 · ' + JSON.stringify(validate.errors));
    },
    async execute(input) {
      const result = await client.callTool({ name: remote, arguments: input });
      if (result.isError) throw new Error('MCP 调用失败 · ' + JSON.stringify(result.content));
      return result.structuredContent ?? result.content;
    },
  });
  return { ...tool, json: orderedSchema(schema) };
}

export class Mcp {
  readonly tools = new Map<string, ReturnType<typeof remoteTool>>();
  private clients = new Map<string, Client>();
  constructor(readonly servers: z.infer<typeof serverConfig>, private root: string) {}

  async connect(server: string) {
    if (!Object.hasOwn(this.servers, server)) throw new Error('未配置 MCP 服务');
    if (this.clients.has(server)) throw new Error('MCP 已连接或连接中');
    const config = this.servers[server]!;
    const client = new Client({ name: 'cyt-harness', version: '0.1.0' });
    const transport = 'url' in config ? new StreamableHTTPClientTransport(new URL(config.url))
      : new StdioClientTransport({ ...config, cwd: this.root });
    this.clients.set(server, client);
    const found = new Map<string, ReturnType<typeof remoteTool>>();
    try {
      await client.connect(transport);
      let cursor: string | undefined;
      do {
        const page = await client.listTools({ cursor });
        for (const entry of page.tools) {
          const tool = remoteTool(client, server, entry.name, entry.description || entry.name, entry.inputSchema);
          if (found.has(tool.name)) throw new Error('MCP 工具名称冲突 · ' + tool.name);
          found.set(tool.name, tool);
        }
        cursor = page.nextCursor;
      } while (cursor);
      for (const name of found.keys()) {
        if (this.tools.has(name)) throw new Error('MCP 工具名称冲突 · ' + name);
      }
      for (const [name, tool] of found) this.tools.set(name, tool);
      client.onclose = () => {
        for (const name of found.keys()) this.tools.delete(name);
        this.clients.delete(server);
      };
      return [...found.keys()];
    } catch (error) {
      this.clients.delete(server);
      await client.close();
      throw error;
    }
  }

  async close() {
    await Promise.all([...this.clients.values()].map(client => client.close()));
  }
}
