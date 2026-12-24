import { enabledPlugins } from '../plugins/registry.js';
import { cacheLabel } from '../usage.js';
import { homedir } from 'node:os';
import { useState, useEffect } from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { clean, gold, lilac, mint, muted } from './display.js';

export function Welcome({ cols, path, model, mode, issue, startup, canCalculate = true }: {
  cols: number; rows: number; path: string; model: string; mode: string; issue?: string; startup?: string; canCalculate?: boolean;
}) {
  const home = homedir();
  const location = clean(path.startsWith(home + '/') ? '~' + path.slice(home.length) : path);
  return <Box flexDirection="column" paddingX={1}>
    <Text wrap="truncate-middle"><Text color={mint} bold>CYT</Text>  {location}</Text>
    <Text wrap="truncate-end" color={mode === 'private' ? gold : lilac}>{clean(mode)} · {clean(model)}</Text>
    {issue && <Text color={gold}>{clean(issue)}</Text>}
    {startup && <Text color={gold}>{clean(startup)}</Text>}
    <Text color={muted}>{issue ? (canCalculate ? '本地试用  /calc 1 + 2' : '输入 /help 查看帮助') :
      cols < 50 ? '试试「项目怎么启动？」' : '试试「只读分析这个项目，怎么启动？」'}</Text>
  </Box>;
}

export type Tool = { name: string; detail: string; start: number };
const names: Record<string, string> = {
  readFile: '读取', listDirectory: '浏览', editFile: '编辑', writeFile: '写入', glob: '查找',
  ...Object.fromEntries(enabledPlugins().map(plugin => [plugin.tool.name, plugin.label])),
  webSearch: '联网搜索', webFetch: '读取网页', httpRequest: '请求接口', searchFiles: '搜索文件内容',
  loadTools: '查找或加载工具', executeCommand: '执行', calculate: '计算', subAgent: '委派', loadSkill: '加载技能', memoryRead: '查阅记忆',
  todoWrite: '更新待办', memorySearch: '检索记忆', teamSpawn: '启动队友', taskClaim: '领取任务',
};
export function toolName(name: string) { return names[name] ?? clean(name); }

export function duration(ms: number) {
  return ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's';
}

export function Activity({ start, tools, writing, round, stage, verbose, paused }: {
  stage?: string; start: number; tools: Tool[]; writing: boolean; round: number; verbose?: boolean; paused?: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const quiet = process.env.CYT_REDUCED_MOTION === '1' || process.env.INK_SCREEN_READER === 'true';
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), quiet ? 1000 : 120);
    return () => clearInterval(timer);
  }, [quiet]);
  const elapsed = Math.max(0, now - start);
  const wave = ['▂▃▅▇▅','▃▅▇▅▃','▅▇▅▃▂','▇▅▃▂▃','▅▃▂▃▅','▃▂▃▅▇'];
  return <Box flexDirection="column" paddingX={1}>
    {(verbose ? tools : tools.slice(0, 1)).map((tool, i) => <Text key={i} wrap="truncate-end">
      <Text color={gold}>◇ {toolName(tool.name)}{!verbose && tools.length > 1 ? '等 ' + tools.length + ' 项' : ''} </Text>{clean(tool.detail)}
    </Text>)}
    <Text wrap="truncate-end">
      <Text color={paused ? gold : mint}>{paused ? 'Ⅱ' : quiet ? '◆' : wave[Math.floor(elapsed / 120) % wave.length]}  </Text>
      <Text color={muted}>{Math.floor(elapsed / 1000)}s   </Text>
      {paused ? '已暂停' : stage ? clean(stage) : tools.length ? '调用工具' : writing ? '正在回复' : round ? '等待模型' : '处理中'}
      <Text color={muted}>{verbose && round > 1 ? ' · 请求 ' + round : ''}</Text>
    </Text>
  </Box>;
}

export function Status({ mode, model, tokens, cache, bytes, budget, cols, hint, compact }: {
  compact?: boolean;
  mode: string; model: string; tokens?: number; cache?: { input: number; cached: number }; bytes: number; budget: number; cols: number; hint: string;
}) {
  const percent = budget > 0 ? Math.round(100 * bytes / budget) : undefined;
  if (compact) {
    const warning = percent !== undefined && percent >= 90 ? '上下文 ' + percent + '%' : '';
    return <Box paddingX={1} justifyContent="space-between">
      <Text color={mode === 'private' ? gold : muted} wrap="truncate-end">{clean(mode)} · {clean(model)}</Text>
      <Box flexShrink={0}><Text color={warning ? gold : muted}>{warning || (cols >= 46 ? hint : '')}</Text></Box>
    </Box>;
  }
  const filled = Math.min(8, Math.round((percent ?? 0) / 12.5));
  const cacheText = cache ? '  ·  ' + cacheLabel(cache.input, cache.cached) : '';
  const usage = (tokens == null ? '' : '  ·  ' + tokens.toLocaleString() + ' tok') + cacheText;
  const context = percent == null ? '压缩关闭' : '上下文 ' + percent + '%';
  const room = cols - stringWidth(clean(mode + model) + usage + context) - 12;
  return <Box justifyContent="space-between" paddingX={1}>
    <Text wrap="truncate-end"><Text bold color={mode === 'private' ? gold : lilac}>{clean(mode)}</Text>
      <Text color={muted}>{'  ' + clean(model) + (room >= 0 ? usage : '')}</Text>
    </Text>
    {room > stringWidth(hint) + 15 && <Text color={muted}>{hint}</Text>}
    <Box flexShrink={0}><Text color={(percent ?? 0) >= 90 ? gold : muted}>
      {room > 12 && percent != null && <Text color={mint}>{'━'.repeat(filled)}<Text color={muted}>{'┄'.repeat(8 - filled)} </Text></Text>}
      {context}
    </Text></Box>
  </Box>;
}
