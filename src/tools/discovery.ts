import { z } from 'zod';
import { buildTool, type ToolContext } from './buildTool.js';
import { visibleForTask } from '../hooks/permission.js';
import { pluginFor } from '../plugins/registry.js';

// Keep the common coding path usable without a discovery round trip.
const core = new Set(['listDirectory', 'readFile', 'searchFiles', 'editFile', 'writeFile',
  'executeCommand', 'todoWrite', 'loadSkill']);

const topics: Record<string, string> = {
  calculate: '数学计算', currentTime: '时间日期时区', glob: '文件路径匹配',
  projectInfo: '项目结构符号引用', compact: '压缩上下文', resultRead: '读取长输出',
  subAgent: '委派子任务', httpRequest: 'HTTP 接口', mcpConnect: '连接 MCP 服务',
};
function topic(name: string) {
  if (name.startsWith('mcp__')) return 'MCP ' + name.split('__')[1];
  if (name.startsWith('web')) return '联网搜索和网页正文';
  if (name.startsWith('memory')) return '长期记忆';
  if (name.startsWith('task')) return '持久任务与工作树';
  if (name.startsWith('team')) return '团队协作';
  if (name.startsWith('background')) return '后台命令';
  if (name.startsWith('cron')) return '定时提醒';
  return topics[name] ?? pluginFor(name)?.label ?? name;
}

type Entry = { name: string; description: string };
const schema = z.strictObject({
  names: z.array(z.string().trim().min(1)).min(1).optional(),
  query: z.string().trim().min(1).optional(),
});

function catalog(entries: Entry[]) {
  const groups = new Map<string, string[]>();
  for (const { name } of entries) {
    const key = topic(name);
    const names = groups.get(key) ?? [];
    names.push(name);
    groups.set(key, names);
  }
  return [...groups].map(([key, names]) => key + '=' +
    (names[0]?.startsWith('mcp__') ? names.length + ' 个工具，按服务名搜索' : names.join(','))).join('；');
}

// One instance per ask, including nested agents. Re-evaluate visibility on every round.
export class ToolDiscovery {
  private readonly loaded = new Set<string>();
  private deferred = new Map<string, Entry>();
  readonly known = new Set<string>();
  constructor(private readonly enabled: boolean) {}

  private readonly misses = new Set<string>();
  missed(name: string) {
    if (this.misses.has(name)) throw new Error('重复调用未加载的工具 · ' + name);
    this.misses.add(name);
  }

  selectable(name: string) { return this.deferred.has(name); }

  select<T extends Entry>(all: T[], ctx: ToolContext) {
    this.known.clear();
    this.deferred = new Map();
    const active: T[] = [];
    const discover = this.enabled && (!ctx.allowedTools || ctx.allowedTools.includes('loadTools'));
    for (const entry of all) {
      const { name } = entry;
      this.known.add(name);
      if ((ctx.allowedTools && !ctx.allowedTools.includes(name)) || !visibleForTask(name, ctx)) continue;
      if ((ctx.delivery?.limitedChecks || ctx.delivery?.required.skipTests) &&
          ['subAgent', 'teamSpawn', 'teamSend'].includes(name)) continue;
      if (!discover || core.has(name) || this.loaded.has(name)) active.push(entry);
      else this.deferred.set(name, entry);
    }
    if (!this.deferred.size) return active;
    const remaining = this.deferred;
    const loader = buildTool({
      name: 'loadTools', schema,
      description: '按需发现工具。传 names 精确加载一个或多个工具，下一轮再调用。只知道用途时传 query 搜索名称、用途或 MCP 服务，返回候选供选择。每次只传一个字段。目录：' + catalog([...remaining.values()]),
      execute: ({ names, query }) => {
        if (!!names === !!query) return { error: '请提供 names 或 query 其中一项。未加载工具。' };
        if (query) {
          const terms = query.toLowerCase().split(/[\s,，]+/).filter(Boolean);
          if (!terms.length) return { error: '请输入有效关键词。' };
          const matches = [...remaining.values()].filter(({ name, description }) => {
            const text = [name, topic(name), description].join(' ').toLowerCase();
            return terms.every(term => text.includes(term));
          }).map(({ name, description }) => ({ name, description }));
          return { matches, next: matches.length ? '选择需要的名称传给 names。' : '没有匹配，请缩短关键词或查看目录。' };
        }
        const selected = [...new Set(names)];
        const unavailable = selected.filter(name => !remaining.has(name) && !active.some(item => item.name === name));
        if (unavailable.length) return { unavailable, error: '本次未加载。请仅选择当前目录中的名称。' };
        for (const name of selected) if (remaining.has(name)) this.loaded.add(name);
        return { loaded: selected, next: '下一轮按工具定义调用，尚未执行操作。' };
      },
    });
    return [...active, loader];
  }
}
