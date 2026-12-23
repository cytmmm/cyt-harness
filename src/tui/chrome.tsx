import { cacheLabel } from '../usage.js';
import { homedir } from 'node:os';
import { useState, useEffect } from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { clean, gold, lilac, mint, muted } from './display.js';

const glyph = [
  ' ▄████▄  ██   ██  ████████',
  '██    ▀  ▀██ ██▀     ██   ',
  '██         ███       ██   ',
  '██    ▄     ██       ██   ',
  ' ▀████▀     ██       ██   ',
];

export function Welcome({ cols, rows, path, model, mode }: {
  cols: number; rows: number; path: string; model: string; mode: string;
}) {
  const home = homedir();
  const wide = cols >= 66 && rows >= 18;
  const location = clean(path.startsWith(home + '/') ? '~' + path.slice(home.length) : path);
  const info = [
    <Text bold key="name" wrap="truncate-end">{wide ? 'CYT Harness' : '✦  CYT Harness'}  <Text color={lilac}>{clean(mode)}</Text></Text>,
    <Text key="model" wrap="truncate-end">{clean(model)}</Text>,
    <Text key="path" color={muted} wrap="truncate-middle">{location}</Text>,
  ];
  return <Box flexDirection="column" marginTop={1} marginBottom={1} paddingX={cols >= 50 ? 2 : 1}>
    {wide ? <Box gap={4}>
      <Box width={27} flexShrink={0}><Text color={mint}>{glyph.join('\n')}</Text></Box>
      <Box flexDirection="column">{info}<Text> </Text>
        <Text color={gold} wrap="truncate-end">Ctrl+J 换行   Enter 发送</Text>
      </Box>
    </Box> : <Box flexDirection="column">{info}</Box>}
    {rows >= 15 && <Box marginTop={1} gap={3}>
      <Text><Text color={mint} bold>/</Text> 命令</Text>
      <Text><Text color={mint} bold>@</Text> 文件</Text>
      {cols >= 43 && <Text><Text color={mint} bold>Ctrl+R</Text> 历史</Text>}
      {cols >= 58 && <Text><Text color={mint} bold>Ctrl+T</Text> 任务</Text>}
    </Box>}
  </Box>;
}

export type Tool = { name: string; detail: string; start: number };
const names: Record<string, string> = {
  readFile: '读取', listDirectory: '浏览', editFile: '编辑', writeFile: '写入', glob: '查找',
  desktopControl: '桌面操作', webSearch: '联网搜索', webFetch: '读取网页', httpRequest: '请求接口', searchFiles: '搜索文件内容',
  executeCommand: '执行', calculate: '计算', subAgent: '委派', loadSkill: '加载技能', memoryRead: '查阅记忆',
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
      <Text color={muted}>{round > 1 ? ' · 请求 ' + round : ''}</Text>
    </Text>
  </Box>;
}

export function Status({ mode, model, tokens, cache, bytes, budget, cols, hint }: {
  mode: string; model: string; tokens?: number; cache?: { input: number; cached: number }; bytes: number; budget: number; cols: number; hint: string;
}) {
  const percent = budget > 0 ? Math.round(100 * bytes / budget) : undefined;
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
