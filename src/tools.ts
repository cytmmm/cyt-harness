import { enabledPlugins, pluginFor } from './plugins/registry.js';
import { parseCommandLine } from './tools/commandLine.js';
import { runtimeTools } from './tools/runtime.js';
import { compactTool, resultRead, storeLargeResult } from './tools/results.js';
import { webFetch, webSearch, httpRequest } from './tools/web.js';
import { editFile, glob, searchFiles } from './tools/files.js';
import { jsonSchema, tool, type ToolSet } from 'ai';
import type { ToolContext } from './tools/buildTool.js';
import { calculate } from './tools/calculate.js';
import { currentTime } from './tools/currentTime.js';
import { subAgent } from './tools/subAgent.js';
import { memoryWrite, memorySearch, memoryRead } from './tools/memory.js';
import { discoverSkills } from './skills.js';
import { loadSkill } from './tools/loadSkill.js';
import { listDirectory } from './tools/listDirectory.js';
import { readFile } from './tools/readFile.js';
import { writeFile } from './tools/writeFile.js';
import { describeCommands } from './tools/commandPolicy.js';
import { executeCommand } from './tools/executeCommand.js';
import { createSession, editTodos, formatTodos, todoWrite } from './tools/todoWrite.js';

import type { ToolDiscovery } from './tools/discovery.js';
import { scheduleTools } from './agent/schedule.js';
import { projectInfo } from './agent/project.js';

const baseTools = Object.freeze([
  projectInfo,
  webSearch, webFetch, httpRequest, searchFiles,
  editFile, glob, calculate, currentTime, todoWrite, listDirectory, readFile, writeFile, executeCommand, subAgent, loadSkill,
  memoryWrite, memorySearch, memoryRead, resultRead, compactTool, ...runtimeTools,
]);

export function getAllBaseTools() {
  const plugins = enabledPlugins();
  return plugins.length ? Object.freeze([...baseTools, ...plugins.map(p => p.tool)]) : baseTools;
}

export function dispatchTool(name: string, input: unknown, context: ToolContext = {}) {
  const selected = getAllBaseTools().find(candidate => candidate.name === name) ?? context.runtime?.mcp.tools.get(name);
  if (!selected) throw new Error('未知工具 · ' + name);
  return selected.execute(input, context);
}

function skillCatalog(context: ToolContext) {
  const local = discoverSkills(context.workspace);
  for (const { name, description } of context.profile?.skills() ?? []) {
    if (!local.some(item => item.name === name)) local.push({ name, description });
  }
  return local.sort(compareNames);
}

function compareNames(a: { name: string }, b: { name: string }) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function createTools(context: ToolContext = {}, discovery?: ToolDiscovery): ToolSet {
  const skills = !context.allowedTools || context.allowedTools.includes('loadSkill')
    ? skillCatalog(context) : [];
  const servers = Object.keys(context.runtime?.mcp.servers ?? {}).sort();
  const available = [...getAllBaseTools(), ...(context.runtime?.mcp.tools.values() ?? [])].filter(item =>
    (pluginFor(item.name)?.supported ?? true) &&
    (context.runtime || !runtimeTools.some(tool => tool.name === item.name)) &&
    (item.name !== 'memoryWrite' || !context.candidate) &&
    (item.name !== 'teamSpawn' || context.spawnMember) &&
    (item.name !== 'mcpConnect' || servers.length) &&
    (item !== compactTool || context.compact) &&
    (item !== subAgent || context.delegate) && (item !== loadSkill || skills.length));
  const schedule = scheduleTools();
  available.sort(compareNames);
  const selected = discovery ? discovery.select(available, context) : available;
  const entries = selected.map(item => {
    const { name, description } = item;
    let detail = description;
    if (name === 'executeCommand' || name === 'backgroundRun') {
      detail += ' ' + describeCommands(context);
    }
    if (name === 'loadSkill') detail += ' 可选技能 ' + JSON.stringify(skills);
    if (name === 'mcpConnect') detail += ' 可选服务 ' + JSON.stringify(servers);
    return [name, tool({
      description: detail,
      inputSchema: 'json' in item ? jsonSchema(item.json) : item.schema,
      execute: (input: unknown) => schedule(name, async () => {
        const output = name === 'loadTools'
          ? await item.execute(input, context) : await dispatchTool(name, input, context);
        return name === 'resultRead' || (name === 'loadTools' && !(output && typeof output === 'object' && 'matches' in output))
          ? output : storeLargeResult(output, context);
      }),
    })] as const;
  });
  return Object.fromEntries(entries);
}

export function runCommand(
  line: string, allowedTools?: readonly string[], session = createSession(),
  options: Pick<ToolContext, 'runtime' | 'workspace' | 'commands' | 'commandMode' | 'commandTimeoutMs' | 'buildImage' | 'signal' | 'permission' | 'approve' | 'profile' | 'notify' | 'checkpoints'> = {},
): string | Promise<string> {
  const context = { ...options, allowedTools, session };
  function render(value: unknown, format: (result: unknown) => string = String) {
    return value instanceof Promise ? value.then(format) : format(value);
  }
  const [command, ...args] = line.split(/\s+/);
  if (command === '/memory') {
    const [action, ...rest] = args;
    if (!action || action === 'search') {
      const entries = dispatchTool('memorySearch', { query: rest.join(' ') }, context);
      return render(entries, value => JSON.stringify(value, null, 2));
    }
    if (action === 'read' && rest.length === 1) {
      return render(dispatchTool('memoryRead', { id: rest[0] }, context));
    }
    const match = line.match(/^\/memory\s+save\s+(\S+)\s([\s\S]+)$/);
    if (match) {
      return render(dispatchTool('memoryWrite', { title: match[1], content: match[2] }, context), value => JSON.stringify(value));
    }
    throw new Error('用法 /memory save 标题 原文、/memory search 关键词 或 /memory read 完整编号');
  }
  if (command === '/skills') {
    if (allowedTools && !allowedTools.includes('loadSkill')) throw new Error('没有执行权限 · loadSkill');
    return skillCatalog(context)
      .map(skill => skill.name + ' · ' + skill.description).join('\n') || '当前工作区没有技能';
  }
  if (command === '/skill') {
    if (args.length !== 1) throw new Error('用法 /skill 技能名');
    return render(dispatchTool('loadSkill', { name: args[0] }, context));
  }
  if (command === '/ls' || command === '/read') {
    const path = line.slice(command.length).trim();
    if (command === '/read') return render(dispatchTool('readFile', { path }, context));
    const entries = dispatchTool('listDirectory', { path: path || '.' }, context);
    return render(entries, values => {
      if (!Array.isArray(values)) throw new Error('目录工具返回格式错误');
      return values.join('\n') || '目录为空';
    });
  }
  if (command === '/write' || command === '/append' || command === '/overwrite') {
    const match = line.match(/^\/\w+\s+(?:"([^"]+)"|(\S+))\s([\s\S]+)$/);
    if (!match) throw new Error('用法 /write 文件名 文本，含空格的路径请加双引号');
    const mode = command === '/write' ? 'create' : command.slice(1);
    return render(dispatchTool('writeFile', { path: match[1] ?? match[2], content: match[3], mode }, context), value => JSON.stringify(value));
  }
  if (['/search', '/fetch', '/http', '/grep'].includes(command!)) {
    const rest = line.slice(command!.length).trim();
    if (!rest) throw new Error('用法 /search 关键词、/fetch 网址、/http [方法] 网址 [JSON] 或 /grep 关键词');
    const json = (value: unknown) => JSON.stringify(value, null, 2);
    if (command === '/search') return render(dispatchTool('webSearch', { query: rest }, context), json);
    if (command === '/fetch') return render(dispatchTool('webFetch', { url: rest }, context), json);
    if (command === '/grep') return render(dispatchTool('searchFiles', { query: rest }, context), json);
    const parts = rest.match(/^(?:([a-z]+)\s+)?(\S+)(?:\s+([\s\S]+))?$/i);
    if (!parts) throw new Error('用法 /http [方法] 网址 [JSON]');
    const [, method, url, body] = parts;
    if (body !== undefined) JSON.parse(body);
    return render(dispatchTool('httpRequest', {
      method: method?.toUpperCase() ?? 'GET', url, body, contentType: body === undefined ? undefined : 'application/json',
    }, context), json);
  }
  const plugin = enabledPlugins().find(p => '/' + p.command[0] === command);
  if (plugin) {
    const input = plugin.parse(line.slice(command!.length).trim());
    return render(dispatchTool(plugin.tool.name, input, context), value => JSON.stringify(value, null, 2));
  }
  if (command === '/exec') {
    const input = parseCommandLine(line.slice(command.length));
    return render(dispatchTool('executeCommand', input, context), value => JSON.stringify(value));
  }
  if (command === '/todo') {
    if (args.length) {
      const todos = editTodos(session.todos, args);
      return render(dispatchTool('todoWrite', { todos }, context), () => formatTodos(session.todos));
    }
    return formatTodos(session.todos);
  }
  if (command === '/time') {
    if (args.length > 1) throw new Error('用法 /time [时区]');
    return render(dispatchTool('currentTime', { timeZone: args[0] }, context));
  }
  if (command === '/calc') {
    const match = line.slice(5).trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*([+*/-])\s*([+-]?(?:\d+\.?\d*|\.\d+))$/);
    if (!match) throw new Error('用法 /calc 12 * 3');
    const input = { left: Number(match[1]), operator: match[2], right: Number(match[3]) };
    return render(dispatchTool('calculate', input, context));
  }
  throw new Error('未知命令，可用 /search、/fetch、/http、/grep、/memory、/skills、/skill、/calc、/time、/todo、/ls、/read、/write、/append、/overwrite 或 /exec');
}
