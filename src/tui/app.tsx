import { contextMessage } from '../context.js';
import { Welcome, Status, Activity, toolName, duration, type Tool } from './chrome.js';
import { builtins, matchOptions, subcommands, type Option } from './commands.js';
import { useEffect, useRef, useState } from 'react';
import { Box, Text, Static, render, useApp, useStdout } from 'ink';
import stringWidth from 'string-width';
import type { AskOptions, HarnessEvent, Runtime, Session } from '../index.js';
import { dispatchTool } from '../tools.js';
import type { PermissionRequest } from '../tools/buildTool.js';
import { taskSchema } from '../state.js';
import { Editor, Composer, Picker, help, useEditorInput } from './editor.js';
import { Approval, Message, clean, detail, preview, mint, gold, lilac, muted, type Entry } from './display.js';

type Props = {
  startup?: string;
  respond(line: string, controls: Pick<AskOptions, 'approve' | 'onEvent' | 'signal'>): Promise<string>;
  describe(error: unknown): string;
  runtime: Runtime;
  session: Session;
  allowedTools?: readonly string[];
  model: string;
  models: Record<string, string>;
  workflows(): Option[];
  list(path: string): Promise<string[]>;
  budget: number;
  mode(): string;
  suggestion(): { text: string; scope: string } | undefined;
  currentSession(): Session;
};
type Decision = { request: PermissionRequest; resolve: (allow: boolean) => void };

function Tasks({ runtime, session, allowedTools, describe, page, size }: Props & { page: number; size: number }) {
  const [data, setData] = useState({ lines: ['正在读取任务…'], total: 0, done: 0 });
  useEffect(() => {
    let mounted = true;
    const ask = process.env.HARNESS_ASK_TOOLS?.split(',').map(item => item.trim());
    const allowed = (name: string) => (!allowedTools || allowedTools.includes(name)) && !ask?.includes(name);
    async function refresh() {
      const lines: string[] = [];
      let total = 0;
      let done = 0;
      const ctx = { runtime, session, allowedTools, workspace: runtime.root };
      const row = (status: string, title: string, extra = '') => {
        total++;
        if (status === 'completed') done++;
        const icon = status === 'completed' ? '✓' : status === 'in_progress' ? '◉' : '○';
        lines.push(icon + '  ' + title + extra);
      };
      if (allowed('todoWrite')) {
        for (const item of session.todos) row(item.status, item.status === 'in_progress' ? item.activeForm ?? item.content : item.content);
      }
      if (allowed('taskList')) {
        const tasks = taskSchema.array().parse(await dispatchTool('taskList', {}, ctx));
        const finished = new Set(tasks.filter(t => t.status === 'completed').map(t => t.id));
        for (const task of tasks) {
          const blocked = task.dependencies.filter(id => !finished.has(id)).length;
          row(task.status, task.title, blocked ? '  ·  等待 ' + blocked + ' 项依赖' : task.owner ? '  ·  ' + task.owner : '');
        }
      }
      if (allowed('teamList')) {
        const members = await dispatchTool('teamList', {}, ctx);
        if (Array.isArray(members)) for (const m of members) lines.push('◆  ' + m.name + ' · ' + m.status);
      }
      if (mounted) setData({ lines: lines.length ? lines : [allowed('todoWrite') ? '输入 /todo add 内容，创建第一项待办' : '当前无可见任务'], total, done });
    }
    const tick = () => refresh().catch(error => { if (mounted) setData({ lines: [describe(error)], done: 0, total: 0 }); });
    void tick();
    const timer = setInterval(tick, 1500);
    return () => { mounted = false; clearInterval(timer); };
  }, [runtime, session, allowedTools, describe]);
  const pages = Math.ceil(data.lines.length / size);
  const index = page % pages;
  const filled = data.total ? Math.round(10 * data.done / data.total) : 0;
  return <Box flexDirection="column" paddingX={1} marginTop={1}>
    <Text color={lilac} bold>任务与队友  <Text color={mint}>{'━'.repeat(filled)}<Text color={muted}>{'┄'.repeat(10 - filled)}</Text> {data.done}/{data.total}</Text></Text>
    {data.lines.slice(index * size, (index + 1) * size).map((line, i) =>
      <Text key={i} color={line.startsWith('✓') ? mint : line.startsWith('◉') ? gold : undefined} wrap="truncate-end">{clean(line)}</Text>)}
    <Text color={muted}>Ctrl+T 收起{pages > 1 ? '  ·  PgUp/PgDn  ' + (index + 1) + '/' + pages : ''}</Text>
  </Box>;
}

const noTools: string[] = [];
const privatePanelTools = ['todoWrite'];

function App(props: Props) {
  const { runtime, session, allowedTools, budget, describe } = props;
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [regular] = useState(() => new Editor());
  const [privateEditor] = useState(() => new Editor());
  const [search] = useState(() => new Editor());
  const [begun, setBegun] = useState(false);
  const [searching, setSearching] = useState(false);
  const [pick, setPick] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [round, setRound] = useState(0);
  const [files, setFiles] = useState<{ dir: string; values: Option[]; error?: string }>();
  const privateMode = props.currentSession() !== session;
  const editor = privateMode ? privateEditor : regular;
  const inputEditor = searching ? search : editor;
  const [, redraw] = useState(0);
  const [entries, setEntries] = useState<Entry[]>(props.startup ? [{ kind: 'notice', text: props.startup }] : []);
  const [model, setModel] = useState(props.model);
  const [tokens, setTokens] = useState<number>();
  const [cache, setCache] = useState({ input: 0, cached: 0 });
  const [bytes, setBytes] = useState(0);
  const [currentBudget, setCurrentBudget] = useState(budget);
  const [draft, setDraft] = useState('');
  const [started, setStarted] = useState(0);
  const [taskPage, setTaskPage] = useState(0);
  const [panel, setPanel] = useState(false);
  const [selection, setSelection] = useState(0);
  const [approval, setApproval] = useState<'no' | 'yes' | 'always'>('no');
  const [offset, setOffset] = useState(0);
  const [desktopStage, setDesktopStage] = useState('');
  const [active, setActive] = useState<Tool[]>([]);
  const pending = useRef<Decision[]>([]);
  const grants = useRef(new Set<string>());
  const running = useRef<AbortController | null>(null);
  const stopped = useRef(false);
  const current = pending.current[0];
  const suggestion = !searching && !started && !current && !editor.value && props.mode() !== 'private' && props.suggestion();
  const choices = [
    ['仅本次', '/rules once'], ['保存到项目', '/rules save project'],
    ['保存到个人', '/rules save personal'], ['忽略', '/rules ignore'],
  ] as const;
  const cols = stdout.columns || 80;
  const rows = stdout.rows || 24;
  const page = Math.max(1, rows - 12);
  const left = inputEditor.left;
  const fileQuery = !hidden && !searching && !current && !started && (!left.startsWith('/') || left.startsWith('/read '))
    ? left.match(/(?:^|\s)@"([^"\n]*)$/)?.[1] ?? left.match(/(?:^|\s)@([^\s@"]*)$/)?.[1] : undefined;
  const dir = fileQuery?.slice(0, fileQuery.lastIndexOf('/') + 1);
  useEffect(() => {
    if (dir === undefined) { setFiles(undefined); return; }
    let cancelled = false;
    props.list(dir || '.').then(paths => {
      if (!cancelled) setFiles({ dir, values: paths.filter(name => !/[\x00-\x1f\x7f"]/.test(name)).map(name => ({
        value: dir + name, label: name.endsWith('/') ? '目录  ›' : '文件',
      })) });
    }).catch(error => {
      if (!cancelled) setFiles({ dir, values: [], error: describe(error) });
    });
    return () => { cancelled = true; };
  }, [dir, privateMode]);
  const atEnd = left === inputEditor.value;
  const palette = !hidden && !current && !started && !searching && atEnd && left.startsWith('/');
  const commandSearch = palette && !/\s/.test(left);
  const options = searching ? editor.search(search.value).map(value => ({ value, label: '历史' } as Option))
    : fileQuery != null ? matchOptions(files?.dir === dir ? files?.values ?? [] : [], fileQuery.slice(dir?.length ?? 0))
    : commandSearch ? matchOptions([...builtins, ...props.workflows()], left.slice(1))
    : palette ? subcommands(left, props.models) : [];
  const showPicker = !current && (searching || fileQuery != null || commandSearch || options.length > 0);
  const title = searching ? '搜索历史' : fileQuery != null
    ? files?.dir !== dir ? '读取目录…' : files?.error ?? '引用文件' : '命令';
  const focus = Math.min(pick, Math.max(0, options.length - 1));
  const height = Math.max(1, Math.min(6, rows - 10));
  const append = (entry: Entry) => setEntries(items => [...items, entry]);
  function decide(allow: boolean) {
    pending.current.shift()?.resolve(allow);
    setApproval('no');
    setOffset(0);
    redraw(n => n + 1);
  }
  function stop() {
    stopped.current = true;
    running.current?.abort();
    pending.current.splice(0).forEach(item => item.resolve(false));
  }
  useEffect(() => {
    const resize = () => redraw(n => n + 1);
    stdout.on('resize', resize);
    runtime.wechat.onNotice = text => append({ kind: 'notice', text });
    const timer = setInterval(() => {
      if (running.current || pending.current.length || props.currentSession() !== session) return;
      try {
        const notices = runtime.drain(!allowedTools || allowedTools.includes('cronCreate'));
        if (notices.length) session.messages.push(contextMessage('notice', '运行通知数据 ' + JSON.stringify(notices)));
        for (const text of notices) append({ kind: 'notice', text });
      } catch (error) {
        clearInterval(timer);
        append({ kind: 'error', text: describe(error) });
      }
    }, 1000);
    return () => {
      runtime.wechat.onNotice = undefined;
      runtime.wechat.stop();
      stop(); clearInterval(timer); stdout.off('resize', resize);
    };
  }, []);

  async function submit(line: string) {
    if (!line) return;
    if (line.startsWith('/permissions ')) grants.current.clear();
    if (line === '/exit') { stop(); exit(); return; }
    if (line === '/tasks') { setTaskPage(0); setPanel(open => !open); return; }
    append({ kind: 'user', text: line.startsWith('/profile import ') ? '/profile import' : line });
    if (line === '/help') { append({ kind: 'local', text: help }); return; }
    const abort = new AbortController();
    running.current = abort;
    const tools = new Map<string, Tool>();
    const start = Date.now();
    let calls = 0;
    let requests = 0;
    let usage = 0;
    let cacheInput = 0;
    let cacheHits = 0;
    setRound(0);
    setStarted(start);
    function onEvent(event: HarnessEvent) {
      if (abort.signal.aborted || stopped.current) return;
      switch (event.type) {
        case 'request':
          setRound(++requests);
          setModel(event.model);
          setBytes(event.contextBytes);
          setCurrentBudget(event.contextBudget ?? budget);
          setDraft(event.prefix);
          break;
        case 'textDelta': setDraft(value => value + event.text); break;
        case 'usage':
          if (event.cached !== undefined && event.input !== undefined) {
            const { input, cached } = event;
            cacheInput += input;
            cacheHits += cached;
            setCache(previous => ({ input: previous.input + input, cached: previous.cached + cached }));
          }
          if (event.tokens !== undefined) {
            usage += event.tokens;
            setTokens(total => (total ?? 0) + event.tokens!);
          }
          break;
        case 'desktopProgress': setDesktopStage(event.text); break;
        case 'notice': append({ kind: 'notice', text: event.text }); break;
        case 'toolStart':
          calls++;
          tools.set(event.id, { name: event.name, detail: detail(event.input), start: Date.now() });
          setActive([...tools.values()]);
          break;
        case 'toolEnd': {
          const tool = tools.get(event.id);
          if (tool) append({ kind: 'tool', name: toolName(tool.name), detail: tool.detail,
            time: duration(Date.now() - tool.start), success: event.success });
          tools.delete(event.id);
          setActive([...tools.values()]);
          break;
        }
      }
    }
    try {
      const text = await props.respond(line, {
        signal: abort.signal, onEvent,
        approve: request => new Promise<boolean>(resolve => {
          if (stopped.current || abort.signal.aborted) return resolve(false);
          if (request.grantKey && grants.current.has(request.grantKey)) return resolve(true);
          pending.current.push({ request, resolve });
          redraw(n => n + 1);
        }),
      });
      abort.signal.throwIfAborted();
      if (line.startsWith('/model ')) {
        setModel(props.models[props.mode()] ?? props.models.default ?? props.model);
        setBytes(Buffer.byteLength(JSON.stringify(props.currentSession().messages)));
      }
      const local = requests === 0;
      append({ kind: local ? 'local' : 'answer', text });
      if (!local) append({ kind: 'summary', text: [duration(Date.now() - start),
        calls ? calls + ' 次工具调用' : '', usage ? usage.toLocaleString() + ' tokens' : '',
        cacheInput ? '命中 ' + cacheHits + ' · 未命中 ' + (cacheInput - cacheHits) : ''].filter(Boolean).join('  ·  ') });
    } catch (error) {
      append(abort.signal.aborted ? { kind: 'notice', text: '已中断，已完成的工具操作仍然生效。' }
        : { kind: 'error', text: describe(error) });
    } finally {
      if (editor === regular && props.currentSession() !== session && !line.startsWith('/')) {
        editor.forgetLast(line);
      }
      running.current = null;
      setDesktopStage('');
      setStarted(0);
      setActive([]);
      setDraft('');
    }
  }

  useEditorInput((input, key) => {
    setBegun(true);
    if (key.ctrl && (input === 'c' || input === 'd')) {
      if (running.current && input === 'c') {
        running.current.abort();
        while (pending.current.length) decide(false);
      } else { stop(); exit(); }
      return;
    }
    if (current) {
      const { always } = current.request;
      const choices = always ? ['yes', 'always', 'no'] as const : ['yes', 'no'] as const;
      if (key.eventType === 'repeat') return;
      if (key.escape || input.toLowerCase() === 'n') decide(false);
      else if (always && (input.toLowerCase() === 'a' || (key.return && approval === 'always'))) {
        try {
          always.save();
          append({ kind: 'notice', text: '本项目已始终允许 · ' + always.label + '  ·  /permissions reset-desktop 可撤销' });
          decide(true);
        } catch (error) {
          append({ kind: 'error', text: '保存桌面授权失败 · ' + describe(error) });
          decide(false);
        }
      }
      else if (input.toLowerCase() === 'a' && current.request.grantKey) {
        grants.current.add(current.request.grantKey);
        decide(true);
      }
      else if (input.toLowerCase() === 'y') decide(true);
      else if (key.return) decide(approval === 'yes');
      else if (key.leftArrow || key.rightArrow || key.tab) {
        const index = choices.findIndex(choice => choice === approval);
        setApproval(choices[(index + (key.leftArrow ? -1 : 1) + choices.length) % choices.length]!);
      }
      else if (key.pageDown) setOffset(n => Math.min(n + page, Math.max(0, preview(current.request).length - page)));
      else if (key.pageUp) setOffset(n => Math.max(0, n - page));
      return;
    }
    if (suggestion && !running.current) {
      if (key.leftArrow || key.rightArrow || key.tab) {
        setSelection(index => (index + (key.leftArrow ? -1 : 1) + choices.length) % choices.length);
        return;
      }
      if (key.return || key.escape) {
        void submit(key.escape ? '/rules ignore' : choices[selection]![1]);
        setSelection(0);
        return;
      }
    }
    if (key.ctrl && input === 't') { setTaskPage(0); setPanel(open => !open); return; }
    if (running.current) {
      if (key.escape) running.current.abort();
      else if (!key.return) editor.edit(input, key);
      redraw(n => n + 1);
      return;
    }
    if (key.ctrl && input === 'r') {
      search.set('');
      setSearching(!searching);
      setPick(0);
      setHidden(false);
      return;
    }
    if (!showPicker && panel && (key.pageUp || key.pageDown)) {
      setTaskPage(n => Math.max(0, n + (key.pageUp ? -1 : 1)));
      return;
    }
    if (showPicker) {
      if (key.escape) {
        if (searching) setSearching(false);
        else setHidden(true);
        setPick(0);
        return;
      }
      if (options.length && (key.upArrow || key.downArrow || key.pageUp || key.pageDown)) {
        const delta = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -height : height;
        setPick((focus + delta + options.length * height) % options.length);
        return;
      }
      const option = options[focus];
      if (option && (key.tab || key.return)) {
        setPick(0);
        if (searching) {
          editor.set(option.value);
          setSearching(false);
          setHidden(true);
        } else if (fileQuery !== undefined) {
          const folder = option.value.endsWith('/');
          const path = folder ? '@"' + option.value :
            left.startsWith('/read ') ? option.value : '@"' + option.value + '" ';
          editor.replaceLeft(fileQuery.length + (left.endsWith('@"' + fileQuery) ? 2 : 1), path);
        } else if (key.tab || option.needsInput || (left !== option.value && pick === 0 && left !== '/') ||
            (option.value === '/exit' && left !== '/exit')) {
          const complete = key.tab || option.needsInput;
          editor.set(option.value + (complete ? ' ' : ''));
          setHidden(!complete);
        } else {
          editor.set(option.value);
          void submit(editor.submit());
        }
        redraw(n => n + 1);
        return;
      }
      if ((searching || fileQuery !== undefined) && key.return) return;
    }
    setPick(0);
    setHidden(false);
    if (key.return) {
      const line = editor.submit();
      void submit(line);
    }
    else inputEditor.edit(input, key);
    redraw(n => n + 1);
  });

  const draftHeight = Math.min(Math.max(2, (stdout.rows || 24) - 10),
    draft.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(stringWidth(line) / cols)), 0));
  const commandHint = builtins.find(item => editor.value === item.value + ' ')?.hint;
  const hint = commandHint ? '参数  ' + commandHint : panel ? 'Ctrl+T 收起' :
    started ? 'Esc 中断' : searching ? 'Esc 返回' : editor.value ? 'Ctrl+J 换行' : '/ 命令   @ 文件';
  return <>
    <Static items={entries}>{(item, i) => <Message entry={item} key={i}/>}</Static>
    {!begun && !entries.length && !started && !panel && !current && !showPicker && !suggestion &&
      <Welcome cols={cols} rows={rows} model={props.model} path={runtime.root} mode={props.mode()}/>}
    {panel && !started && !current && !showPicker && <Tasks {...props} session={props.currentSession()}
      page={taskPage} size={Math.max(1, rows - 13)}
      allowedTools={privateMode ? !allowedTools || allowedTools.includes('todoWrite') ? privatePanelTools : noTools : allowedTools}/>}
    {!!draft && !current && <Box flexDirection="column" height={draftHeight} overflow="hidden" justifyContent="flex-end">
      <Box flexShrink={0}><Text>{clean(draft)}</Text></Box>
    </Box>}
    {!!started && !current && <Activity stage={desktopStage} start={started} tools={active} writing={!!draft} round={round}/>}
    {suggestion && <Box flexDirection="column" borderStyle="round" borderColor={gold} paddingX={1}>
      <Text color={gold}>◆ 保存这条规则？  {clean(suggestion.text)}</Text>
      <Text>{choices.map(([label], index) => <Text key={label} inverse={index === selection}> {label} </Text>)}</Text>
      <Text dimColor>← → 选择 · Enter 确认 · Esc 忽略</Text>
    </Box>}
    {showPicker && <Picker pending={fileQuery !== undefined && (files?.dir !== dir || !!files?.error)} options={options} selected={focus} title={title} height={height} cols={cols}/>}
    {current ? <Approval request={current.request} yes={approval === 'yes'} alwaysSelected={approval === 'always'} offset={offset} size={page}/> :
      <Composer editor={inputEditor} busy={!!started} cols={cols} history={searching}/>}
    {!current && commandHint && <Text color={gold}>  {hint}</Text>}
    <Status mode={props.mode()} model={model} tokens={tokens} cache={cache} bytes={bytes} budget={currentBudget} cols={cols}
      hint={commandHint ? '' : hint}/>
  </>;
}

export async function interactive(props: Props) {
  const app = render(<App {...props}/>, { exitOnCtrlC: false, incrementalRendering: false });
  await app.waitUntilExit();
}
