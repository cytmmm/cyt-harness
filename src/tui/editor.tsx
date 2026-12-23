import { useEffect, useLayoutEffect, useRef } from 'react';
import { Text, Box, useInput, useStdin, type Key } from 'ink';
import { clean, mint, gold, muted, lilac } from './display.js';
import { commands, common, type Option } from './commands.js';
import stringWidth from 'string-width';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const split = (s: string) => Array.from(segmenter.segment(s), part => part.segment);

export function useEditorInput(handle: (input: string, key: Key) => void) {
  // A key arriving after an Ink commit must use the menu in that frame.
  const handler = useRef(handle);
  useLayoutEffect(() => { handler.current = handle; }, [handle]);
  // Ink 6 reports both terminal Backspace (DEL) and forward Delete (CSI 3~)
  // as key.delete and drops the sequence before calling useInput.
  const { internal_eventEmitter: events } = useStdin();
  const backspace = useRef(false);
  useEffect(() => {
    const capture = (raw: string) => {
      backspace.current = raw === '\x7f' || raw === '\x1b\x7f' || /^\x1b\[127[;:0-9]*u$/.test(raw);
    };
    events.prependListener('input', capture);
    return () => { events.off('input', capture); };
  }, [events]);

  useInput((input, key) => {
    if (key.eventType === 'release') return;
    handler.current(input, key.delete && backspace.current ? { ...key, delete: false, backspace: true } : key);
  });
}

export const help = [
  '  /  搜命令或中文用途     @  选择文件路径     Ctrl+R  搜索历史',
  '  ↑ ↓  移动选择     Tab  补全     Enter  确认     Esc  返回或中断',
  '  Ctrl+L  时间轴     Ctrl+T  任务面板     Ctrl+U  清空输入     Ctrl+J  换行',
  '  Ctrl+A / E  跳到首尾     Ctrl+D  退出',
  '  执行中按 Enter 补充要求，Ctrl+P 暂停或继续，Esc 停止任务，确认框内 Esc 拒绝',
  '  Ctrl+O 展开或收起执行明细，PgUp / PgDn 翻页',
  '  任务结束后按 Ctrl+G 查看已保存的结果、差异和操作',
  '  直接说「继续上次任务」「刚才为什么失败」「刚才改了什么」「撤销刚才的修改」',
  '  /help all  查看全部命令',
  '', ...common.map(x => '  ' + x.value.padEnd(15) + x.label + (x.hint ? '  ·  ' + x.hint : '')),
].join('\n');

export class Editor {
  value = '';
  cursor = 0;
  private history: string[] = [];
  private position = 0;
  private draft = '';

  suggestions() {
    return this.value.startsWith('/') ? commands.filter(c => c.startsWith(this.value)) : [];
  }

  set(value: string) {
    this.value = value;
    this.cursor = split(value).length;
  }

  forgetLast(value: string) {
    if (this.history.at(-1) === value) this.history.pop();
    this.position = this.history.length;
  }

  search(query: string) {
    return [...new Set(this.history.slice().reverse())].filter(line => line.toLowerCase().includes(query.toLowerCase()));
  }

  get left() { return split(this.value).slice(0, this.cursor).join(''); }

  replaceLeft(count: number, insert: string) {
    const left = this.left;
    const before = left.slice(0, left.length - count) + insert;
    this.value = before + this.value.slice(left.length);
    this.cursor = split(before).length;
  }

  submit() {
    const line = this.value.trim();
    if (line && !/^\/(profile|dna)\s+import\s/.test(line) && this.history.at(-1) !== line) this.history.push(line);
    this.position = this.history.length;
    this.draft = '';
    this.set('');
    return line;
  }

  edit(input: string, key: Key) {
    const chars = split(this.value);
    if (key.ctrl && input === 'j') this.replaceLeft(0, '\n');
    else if (key.upArrow || key.downArrow) {
      if (this.position === this.history.length) this.draft = this.value;
      this.position = Math.max(0, Math.min(this.history.length, this.position + (key.upArrow ? -1 : 1)));
      this.set(this.history[this.position] ?? this.draft);
    } else if (key.tab) {
      const match = this.suggestions()[0];
      if (match) this.set(match + ' ');
    } else if (key.home || (key.ctrl && input === 'a')) this.cursor = 0;
    else if (key.end || (key.ctrl && input === 'e')) this.cursor = chars.length;
    else if (key.leftArrow) this.cursor = Math.max(0, this.cursor - 1);
    else if (key.rightArrow) this.cursor = Math.min(chars.length, this.cursor + 1);
    else if (key.escape || (key.ctrl && input === 'u')) this.set('');
    else if (key.backspace || key.delete) {
      if (key.backspace && this.cursor === 0) return;
      chars.splice(key.backspace ? --this.cursor : this.cursor, 1);
      this.value = chars.join('');
    } else if (!key.ctrl && !key.meta && input) {
      // A single read may contain text interleaved with repeated Backspace.
      const insert = input.replace(/\r\n?/g, '\n').replace(/[\x00-\x07\x0b-\x1f\x80-\x9f]/g, '');
      const left: string[] = [];
      for (const char of split(chars.slice(0, this.cursor).join('') + insert)) {
        if (char === '\x7f' || char === '\b') left.pop();
        else left.push(char);
      }
      this.value = left.join('') + chars.slice(this.cursor).join('');
      this.cursor = left.length;
    }
  }
}

export function Composer({ editor, busy, cols, history, hint }: {
  editor: Editor; busy: boolean; cols: number; history: boolean; hint?: string;
}) {
  const chars = split(editor.value);
  const before = clean(chars.slice(0, editor.cursor).join(''));
  const after = clean(chars.slice(editor.cursor + 1).join(''));
  const cursor = chars[editor.cursor] ?? ' ';
  const color = history ? gold : busy ? muted : mint;
  const rule = '─'.repeat(Math.max(0, cols - 1));
  const placeholder = hint ?? (busy ? ' 可先写下一条，完成后按 Enter' : ' 描述任务，或输入 / 搜索命令');
  return <Box flexDirection="column">
    <Text color={color}>{rule}</Text>
    <Box paddingX={1}>
      <Text color={color} bold>{history ? '⌕ ' : '❯ '}</Text>
      <Text>{before}<Text inverse>{cursor === '\n' ? ' ' : cursor}</Text>{cursor === '\n' ? '\n' : ''}{after}
        {!editor.value && <Text color={muted}>{history ? ' 搜索本次会话' : placeholder}</Text>}
      </Text>
    </Box>
    <Text color={color}>{rule}</Text>
  </Box>;
}

export function Picker({ options, selected, title, height, cols, pending }: {
  options: Option[]; selected: number; title: string; height: number; cols: number; pending?: boolean;
}) {
  const start = Math.max(0, Math.min(selected - Math.floor(height / 2), options.length - height));
  const visible = options.slice(start, start + height);
  const width = title === '搜索历史' ? Math.max(1, cols - 11) : Math.min(Math.max(14, ...visible.map(o => stringWidth(o.value) + 2)), Math.floor(cols * 0.58));
  return <Box flexDirection="column" paddingX={1}>
    <Box justifyContent="space-between">
      <Text color={lilac} bold>{title}</Text>
      <Text color={muted}>{options.length ? (selected + 1) + ' / ' + options.length : '0'}</Text>
    </Box>
    {!pending && !options.length && <Text dimColor> 没有匹配项，Esc 返回</Text>}
    {visible.map((item, i) => {
      const focus = i + start === selected;
      return <Box key={i}>
        <Text bold color={focus ? mint : muted}>{focus ? '❯ ' : '  '}</Text>
        <Box width={width} flexShrink={0}>
          <Text color={focus ? mint : undefined} bold={focus} wrap="truncate-middle">
            {clean(item.value).replaceAll('\n', ' ↵ ')}
          </Text>
        </Box>
        <Text color={focus ? undefined : muted} wrap="truncate-end">{clean(item.label)}</Text>
      </Box>;
    })}
    {visible.length > 0 && <Text color={muted} wrap="truncate-end">
      {options[selected]?.hint ? ' 参数  ' + options[selected]!.hint : ' ↑↓ 选择   Tab 补全   Enter 确认   Esc 收起'}
    </Text>}
  </Box>;
}
