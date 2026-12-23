import { stripVTControlCharacters } from 'node:util';
import { Box, Text } from 'ink';
import { marked, type Token, type Tokens } from 'marked';
import { highlight, supportsLanguage } from 'cli-highlight';
import { diffLines } from 'diff';
import type { PermissionRequest } from '../tools/buildTool.js';

export const mint = '#5dd6ba';
export const lilac = '#b4a6ff';
export const gold = '#ffbf75';
export const muted = '#94a2af';

export function clean(text: string) {
  for (const secret of [process.env.DEEPSEEK_API_KEY, process.env.AI_API_KEY]) {
    if (secret?.trim()) text = text.replaceAll(secret.trim(), '[已隐藏]');
  }
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

function inline(tokens: Token[]): React.ReactNode[] {
  return tokens.map((token, index) => {
    const inner = 'tokens' in token && token.tokens ? inline(token.tokens) : 'text' in token ? token.text : token.raw;
    switch (token.type) {
      case 'strong': return <Text key={index} bold>{inner}</Text>;
      case 'em': return <Text key={index} italic>{inner}</Text>;
      case 'codespan': return <Text key={index} color={gold}>{token.text}</Text>;
      case 'link': return <Text key={index} color={mint} underline>{inner} ({token.href})</Text>;
      case 'br': return '\n';
      default: return inner;
    }
  });
}

export function Markdown({ value }: { value: string }) {
  return <Box flexDirection="column" flexGrow={1}>
    {marked.lexer(clean(value)).map((block, i) => {
      switch (block.type) {
        case 'space': return <Text key={i}> </Text>;
        case 'heading': return <Text key={i} bold color={mint}>{inline(block.tokens ?? [])}</Text>;
        case 'paragraph': return <Text key={i}>{inline(block.tokens ?? [])}</Text>;
        case 'list': return <Box flexDirection="column" key={i}>{block.items.map((item: Tokens.ListItem, j: number) =>
          <Text key={j}><Text color={lilac}>{block.ordered ? Number(block.start) + j + '. ' : '• '}</Text>
            {inline(item.tokens)}</Text>)}</Box>;
        case 'code': {
          const language = block.lang?.split(/\s/)[0];
          const code = language && supportsLanguage(language)
            ? highlight(block.text, { language, ignoreIllegals: true }) : block.text;
          return <Box key={i} flexDirection="column" borderStyle="round" borderColor={muted} paddingX={1}>
            {language && <Text color={lilac}>{language}</Text>}
            <Text>{code}</Text>
          </Box>;
        }
        default: return <Text key={i}>{block.raw.trimEnd()}</Text>;
      }
    })}
  </Box>;
}

export type Entry = { kind: 'user' | 'answer' | 'local' | 'error' | 'notice'; text: string }
  | { kind: 'tool'; name: string; detail: string; success: boolean; time: string }
  | { kind: 'receipt'; title: string; lines: string[]; verified: boolean }
  | { kind: 'summary'; text: string };

export function Message({ entry }: { entry: Entry }) {
  if (entry.kind === 'receipt') return <Box flexDirection="column" paddingX={1}>
    <Text color={entry.verified ? mint : gold} bold>{clean(entry.title)}</Text>
    {entry.lines.map((line, i) => <Text key={i}>{clean(line)}</Text>)}
  </Box>;
  if (entry.kind === 'summary') return <Text color={muted} wrap="truncate-end">  └ {clean(entry.text)}</Text>;
  if (entry.kind === 'tool') return <Text wrap="truncate-end">
    <Text color={entry.success ? mint : 'red'}>{entry.success ? '  ✓ ' : '  × '}</Text>
    <Text bold>{clean(entry.name)}</Text> <Text color={muted}>{clean(entry.detail)}  ·  {entry.time}</Text>
  </Text>;
  if (entry.kind === 'user') return <Box marginTop={1} marginBottom={1}>
    <Text color={lilac} bold>❯  </Text><Text bold>{clean(entry.text)}</Text>
  </Box>;
  const [label, color] = ({
    answer: ['✦ ', mint], local: ['› ', mint],
    notice: ['◆ ', gold], error: ['× ', 'red'],
  } as const)[entry.kind];
  return <Box>
    <Text bold color={color}>{label}</Text>
    {entry.kind === 'answer' ? <Markdown value={entry.text}/> :
      <Text color={entry.kind === 'error' ? 'red' : undefined}>{clean(entry.text)}</Text>}
  </Box>;
}

export function detail(input: unknown) {
  if (!input || typeof input !== 'object') return '';
  const data = input as Record<string, unknown>;
  if (typeof data.action === 'string' && typeof data.app === 'string') return clean(data.app + ' · ' + data.action);
  if (typeof data.url === 'string') {
    try { return new URL(data.url).hostname; } catch { return ''; }
  }
  const value = data.query ?? data.path ?? data.pattern ?? data.command ?? data.name ?? data.title ?? data.server;
  if (typeof value === 'string') return clean(value).split('\n')[0] ?? '';
  if (typeof data.left === 'number') return [data.left, data.operator, data.right].join(' ');
  return '';
}

export function preview(request: PermissionRequest) {
  if (request.name === 'restoreFiles' && Array.isArray(request.input) && request.input.every(v => typeof v === 'string')) {
    return clean(request.input.join('\n')).split('\n');
  }
  if (request.name === 'merge' && typeof request.input === 'string') return clean(request.input).split('\n');
  const args = request.input as Record<string, unknown> | null;
  if (request.name === 'editFile' && typeof args?.oldText === 'string' && typeof args.newText === 'string') {
    return diffLines(args.oldText, args.newText).flatMap(part => {
      const sign = part.added ? '+ ' : part.removed ? '- ' : '  ';
      return clean(part.value).replace(/\n$/, '').split('\n').map(line => sign + line);
    });
  }
  if (request.name === 'writeFile' && typeof args?.content === 'string') {
    return [String(args.mode ?? 'create'), ...clean(args.content).split('\n').map(line => '+ ' + line)];
  }
  return clean(JSON.stringify(request.input, null, 2) ?? '').split('\n');
}

export function Approval({ request, yes, alwaysSelected, offset, size }: {
  request: PermissionRequest; yes: boolean; alwaysSelected?: boolean; offset: number; size: number;
}) {
  const lines = preview(request);
  if (request.name === 'continueRun') {
    const { 已完成轮数, 继续可用轮数 } = request.input as Record<string, number>;
    return <Box borderStyle="round" borderColor={gold} paddingX={1} flexDirection="column">
      <Text color={gold}>{request.reason}</Text>
      <Text>已完成 {已完成轮数} 轮。保留现有进度，继续最多 {继续可用轮数} 轮？</Text>
      <Text><Text inverse={yes}> Y 继续 </Text>  <Text inverse={!yes}> N 停止 </Text>  ← → 选择 · Enter 确认</Text>
    </Box>;
  }
  return <Box borderStyle="round" borderColor={gold} paddingX={1} flexDirection="column">
    <Text color={gold} bold>◇  需要授权   <Text color={lilac}>{clean(request.name)}</Text>  {detail(request.input)}</Text>
    <Text dimColor>{clean(request.actor ?? 'lead')} · {clean(request.workspace ?? process.cwd())}</Text>
    {request.reason && <Text color={gold}>{request.reason}</Text>}
    {lines.slice(offset, offset + size).map((line, i) =>
      <Text key={i} color={line.startsWith('+ ') ? 'green' : line.startsWith('- ') ? 'red' : undefined}>{line}</Text>)}
    {lines.length > size && <Text dimColor>PgUp / PgDn  {offset + 1}–{Math.min(lines.length, offset + size)} / {lines.length}</Text>}
    {request.grantKey && <Text color={gold}>A 本次会话允许相同命令和参数</Text>}
    {request.always && <Text color={gold}>始终允许范围 · 本项目 · {clean(request.always.label)}</Text>}
    <Text><Text inverse={yes} bold={yes}> Y 允许一次 </Text>
      {request.always && <Text inverse={alwaysSelected} bold={alwaysSelected}> A 始终允许 </Text>}
      <Text inverse={!yes && !alwaysSelected} bold={!yes && !alwaysSelected}> N 拒绝 </Text>   ← → 选择 · Enter 确认</Text>
  </Box>;
}
