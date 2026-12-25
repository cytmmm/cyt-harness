import { Steering } from '../steering.js';
import type { Buddy } from '../personal/buddy.js';
import { Companion } from './buddy.js';
import { contextMessage } from '../context.js';
import { category } from '../personal/routing.js';
import { Welcome, Status, Activity, toolName, duration, type Tool } from './chrome.js';
import { builtins, common, matchOptions, subcommands, type Option } from './commands.js';
import { completed, evidenceSummary, fileSummary, Journal, logRows, phase } from './delivery.js';
import { useEffect, useRef, useState } from 'react';
import { Box, Text, Static, render, useApp, useStdout } from 'ink';
import stringWidth from 'string-width';
import type { AskOptions, HarnessEvent, Runtime, Session } from '../index.js';
import { dispatchTool } from '../tools.js';
import type { PermissionRequest } from '../tools/buildTool.js';
import { taskSchema } from '../state.js';
import { Editor, Composer, Picker, help, shortcuts, useEditorInput } from './editor.js';
import { Approval, Message, clean, detail, preview, mint, gold, lilac, muted, type Entry } from './display.js';

type Props = {
  startup?: string;
  setupIssue?: string;
  canCalculate?: boolean;
  timeline(): { name: string; goal: string; created: string; done: boolean; parent?: string;
    steps: { step: number; label: string; detail?: string; boundary: boolean }[] }[];
  buddy(): Buddy;
  respond(line: string, controls: Pick<AskOptions, 'approve' | 'onEvent' | 'signal' | 'takeInput' | 'steering'>): Promise<string>;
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

export function App(props: Props) {
  const { runtime, session, allowedTools, budget, describe } = props;
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [regular] = useState(() => new Editor());
  const [privateEditor] = useState(() => new Editor());
  const [search] = useState(() => new Editor());
  const [searching, setSearching] = useState(false);
  const [pick, setPick] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [round, setRound] = useState(0);
  const [files, setFiles] = useState<{ dir: string; values: Option[]; error?: string }>();
  const privateMode = props.currentSession() !== session;
  const editor = privateMode ? privateEditor : regular;
  const inputEditor = searching ? search : editor;
  const [, redraw] = useState(0);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [model, setModel] = useState(props.model);
  const [tokens, setTokens] = useState<number>();
  const [cache, setCache] = useState({ input: 0, cached: 0 });
  const [bytes, setBytes] = useState(0);
  const [currentBudget, setCurrentBudget] = useState(budget);
  const [draft, setDraft] = useState('');
  const [started, setStarted] = useState(0);
  const [taskPage, setTaskPage] = useState(0);
  const [history, setHistory] = useState<ReturnType<Props['timeline']>>();
  const [runIndex, setRunIndex] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const selectedRun = history?.[runIndex];
  const [panel, setPanel] = useState(false);
  const [selection, setSelection] = useState(0);
  const [approval, setApproval] = useState<'no' | 'yes' | 'always'>('no');
  const [offset, setOffset] = useState(0);
  const [delivery, setDelivery] = useState<import('../agent/acceptance.js').Report>();
  const journal = useRef<Journal | undefined>(undefined);
  const [details, setDetails] = useState(false);
  const [logPage, setLogPage] = useState(0);
  const [actions, setActions] = useState<Option[]>();
  const [active, setActive] = useState<Tool[]>([]);
  const pending = useRef<Decision[]>([]);
  const grants = useRef(new Set<string>());
  const running = useRef<AbortController | null>(null);
  const additions = useRef<string[]>([]);
  const steering = useRef(false);
  const controller = useRef(new Steering());
  const [buddy, setBuddy] = useState(props.buddy);
  const [mood, setMood] = useState('(^.^) 就绪');
  const stopped = useRef(false);
  const current = pending.current[0];
  const suggestion = !searching && !started && !current && !actions && !editor.value && props.mode() !== 'private' && props.suggestion();
  const choices = [
    ['仅本次', '/rules once'], ['保存到项目', '/rules save project'],
    ['保存到个人', '/rules save personal'], ['忽略', '/rules ignore'],
  ] as const;
  const cols = stdout.columns || 80;
  const rows = stdout.rows || 24;
  const page = Math.max(1, rows - 12);
  const left = inputEditor.left;
  const fileQuery = !hidden && !searching && !current && !started && (!left.startsWith('/') || /^\/(read|echo) /.test(left))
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
  const options = actions ?? (searching ? editor.search(search.value).map(value => ({ value, label: '历史' } as Option))
    : fileQuery != null ? matchOptions(files?.dir === dir ? files?.values ?? [] : [], fileQuery.slice(dir?.length ?? 0))
    : commandSearch ? left === '/' ? common : matchOptions([...builtins, ...props.workflows()], left.slice(1))
    : palette ? subcommands(left, props.models) : []);
  const showPicker = !current && (searching || fileQuery != null || commandSearch || options.length > 0);
  const title = actions ? '本次任务' : searching ? '搜索历史' : fileQuery != null
    ? files?.dir !== dir ? '读取目录…' : files?.error ?? '引用文件' : '命令';
  const focus = Math.min(pick, Math.max(0, options.length - 1));
  const height = Math.max(1, Math.min(6, rows - 10));
  const latest = journal.current?.session === props.currentSession() ? journal.current : undefined;
  const showLog = details && latest && !current && !history && !showPicker && !panel;
  const lines = showLog ? logRows(latest.lines.map(clean), Math.max(1, cols - 2)) : [];
  const pages = Math.max(1, Math.ceil(lines.length / height));
  const end = lines.length - Math.min(pages - 1, logPage) * height;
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
      stop(); clearInterval(timer); stdout.off('resize', resize);
    };
  }, []);

  async function submit(line: string) {
    if (!line) return;
    setDetails(false);
    setActions(undefined);
    setLogPage(0);
    if (line.startsWith('/permissions ')) grants.current.clear();
    if (line === '/exit') { stop(); exit(); return; }
    if (line === '/timeline') {
      try { setHistory(props.timeline()); setRunIndex(0); setStepIndex(0); setPanel(false); }
      catch (error) { append({ kind: 'error', text: describe(error) }); }
      return;
    }
    if (line === '/tasks') { setTaskPage(0); setPanel(open => !open); return; }
    const visible = line.match(/^\/(?:profile|dna)\s+import(?=\s)/)?.[0] ?? line;
    append({ kind: 'user', text: visible });
    if (line === '/help') { append({ kind: 'local', text: help }); return; }
    const abort = new AbortController();
    running.current = abort;
    steering.current = !line.startsWith('/');
    controller.current = new Steering();
    const tools = new Map<string, Tool>();
    const log = new Journal(visible, props.currentSession());
    const start = log.started;
    if (!/^\/result(?: |$)/.test(line)) journal.current = log;
    const verbose = process.env.HARNESS_VERBOSE === '1';
    let calls = 0;
    let passedTools = 0;
    let requests = 0;
    let usage = 0;
    let cacheInput = 0;
    let cacheHits = 0;
    setRound(0);
    setStarted(start);
    function onEvent(event: HarnessEvent) {
      if (abort.signal.aborted || stopped.current) return;
      log.session = props.currentSession();
      switch (event.type) {
        case 'request':
          log.lines.push('请求 ' + (requests + 1) + ' · ' + event.model);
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
        case 'delivery':
          log.delivery(event.report);
          setDelivery(event.report);
          break;
        case 'notice':
          if (!log.notice(event.text) && (verbose || !/^(?:本次已返回用量|项目索引 · |可复用流程 · |可用 \/lessons save |相关经验 · )/.test(event.text)))
            append({ kind: 'notice', text: event.text });
          break;
        case 'toolStart':
          calls++;
          tools.set(event.id, { name: event.name, detail: detail(event.input), start: Date.now() });
          setActive([...tools.values()]);
          break;
        case 'toolEnd': {
          const tool = tools.get(event.id);
          if (tool && event.success) passedTools++;
          if (tool) log.lines.push([event.success ? '✓' : '×', toolName(tool.name), tool.detail, duration(Date.now() - tool.start)].join(' '));
          if (tool && (verbose || (!event.success && !event.recoverable))) append({ kind: 'tool', name: toolName(tool.name), detail: tool.detail,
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
        steering: steering.current ? controller.current : undefined,
        takeInput: () => additions.current.splice(0),
        approve: request => new Promise<boolean>(resolve => {
          if (stopped.current || abort.signal.aborted) return resolve(false);
          if (request.grantKey && grants.current.has(request.grantKey)) return resolve(true);
          pending.current.push({ request, resolve });
          redraw(n => n + 1);
        }),
      });
      abort.signal.throwIfAborted();
      if (line.startsWith('/buddy') || steering.current) setBuddy(props.buddy());
      setMood(log.report ? phase(log.report) : line === '/buddy pet' ? '(^3^) 咕噜咕噜' : '(^o^) 完成');
      if (line.startsWith('/model ')) {
        setModel(props.models[props.mode()] ?? props.models.default ?? props.model);
        setBytes(Buffer.byteLength(JSON.stringify(props.currentSession().messages)));
      }
      const local = requests === 0;
      const output = line === '/help all' ? help + '\n' + shortcuts + '\n\n' + text : text;
      append({ kind: local || line.startsWith('/parallel ') ? 'local' : 'answer', text: output });
      if (/^\/result (undo|commit)\b/.test(line)) journal.current = undefined;
    } catch (error) {
      log.stopped = abort.signal.aborted ? '中断' : '失败';
      setMood(abort.signal.aborted ? '(-.-) 已停止' : '(>_<) 出错了');
      append(abort.signal.aborted ? { kind: 'notice', text: '已中断，已完成的工具操作仍然生效。' }
        : { kind: 'error', text: describe(error) });
    } finally {
      log.ended = Date.now();
      const r = log.report;
      if (r) {
        const title = log.stopped ?? phase(r);
        append({ kind: 'receipt', title: title + ' · ' + duration(log.ended - start),
          verified: !log.stopped && completed(r),
          lines: [fileSummary(r), evidenceSummary(r)].filter(Boolean) });
      }
      const stats = [
        !r && duration(log.ended - start), calls && '工具成功 ' + passedTools + '/' + calls,
        usage && usage.toLocaleString() + ' tokens', cacheInput && '命中 ' + cacheHits + ' · 未命中 ' + (cacheInput - cacheHits),
      ].filter(Boolean).join('  ·  ');
      if (stats && (requests || r)) {
        log.lines.push(stats);
        if (verbose) append({ kind: 'summary', text: stats });
      }
      if (editor === regular && props.currentSession() !== session && !line.startsWith('/')) {
        editor.forgetLast(line);
      }
      steering.current = false;
      if (additions.current.length) {
        const target = props.currentSession() === session ? regular : privateEditor;
        target.set([...additions.current.splice(0), target.value].filter(Boolean).join('\n'));
        append({ kind: 'notice', text: '尚未接收的补充要求已放回输入框。' });
      }
      running.current = null;
      setDelivery(undefined);
      setStarted(0);
      setActive([]);
      setDraft('');
    }
  }

  const welcome = !history && !entries.length && !started && !panel && !current && !showPicker && !suggestion
    && !(editor.value.startsWith('/') && editor.value.includes(' ')) && !editor.value.includes('\n') && stringWidth(editor.value) < cols - 5;
  const example = props.setupIssue ? (props.canCalculate === false ? '/help' : '/calc 1 + 2')
    : props.startup ? '/brief' : cols >= 36 ? '只读分析这个项目，怎么启动？' : '项目怎么启动？';
  const offer = welcome && !editor.value && cols >= 20;

  useEditorInput((input, key) => {
    if (offer && key.tab && !key.shift && !key.ctrl && !key.meta) {
      editor.set(example);
      setHidden(true);
      redraw(n => n + 1);
      return;
    }
    if (key.ctrl && (input === 'c' || input === 'd')) {
      if (running.current && input === 'c') {
        running.current.abort();
        while (pending.current.length) decide(false);
      } else { stop(); exit(); }
      return;
    }
    if (history) {
      if (key.escape) { setHistory(undefined); return; }
      if (!selectedRun) return;
      if (key.leftArrow || key.rightArrow) {
        setRunIndex(Math.max(0, Math.min(history.length - 1, runIndex + (key.leftArrow ? -1 : 1))));
        setStepIndex(0);
      } else if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
        const delta = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -height : height;
        setStepIndex(Math.max(0, Math.min(selectedRun.steps.length - 1, stepIndex + delta)));
      } else if (key.return || ['r','v','b'].includes(input)) {
        const step = selectedRun.steps[stepIndex];
        if ((input === 'r' || input === 'b') && !step?.boundary) return;
        const name = selectedRun.name;
        const command = input === 'r' ? '/timeline rewind ' + name + ' ' + step!.step :
          input === 'b' ? '/timeline ' + name + ' ' + step!.step :
          input === 'v' ? '/blackbox replay ' + name + ' ' + (stepIndex + 1) : '/blackbox ' + name;
        setHistory(undefined);
        void submit(command);
      }
      return;
    }
    if (actions) {
      if (key.escape || (key.ctrl && input === 'g')) setActions(undefined);
      else if (key.upArrow || key.downArrow) setPick((focus + (key.upArrow ? -1 : 1) + options.length) % options.length);
      else if (key.return || key.tab) {
        const option = actions[focus]!;
        setPick(0);
        setActions(undefined);
        if (option.needsInput || key.tab) {
          editor.set(option.value + (option.needsInput ? ' ' : ''));
          setHidden(true);
        } else void submit(option.value);
      }
      return;
    }
    if (!current && key.ctrl && input === 'g' && !running.current && !editor.value && !searching) {
      try {
        const choices = latest?.saved ? latest.actions(props.timeline()) : [];
        if (!choices.length) append({ kind: 'notice', text: '无法唯一定位本次任务，请用 Ctrl+L 核对时间轴。' });
        else { setPick(0); setPanel(false); setActions(choices); }
      } catch (error) { append({ kind: 'error', text: describe(error) }); }
      return;
    }
    if (!current && !showPicker && key.ctrl && input === 'o' && latest) {
      setDetails(value => !value);
      setPanel(false);
      setLogPage(0);
      return;
    }
    if (showLog && (key.pageUp || key.pageDown)) {
      setLogPage(n => Math.max(0, Math.min(pages - 1, n + (key.pageUp ? 1 : -1))));
      return;
    }
    if (showLog && key.escape && !running.current) { setDetails(false); return; }
    if (key.ctrl && input === 'l' && !running.current) { void submit('/timeline'); return; }
    if (key.ctrl && input === 'p' && steering.current && running.current) {
      const pause = !controller.current.waiting;
      controller.current.interrupt(pause);
      while (pending.current.length) decide(false);
      setActive([]);
      setDraft('');
      journal.current?.lines.push(pause ? '请求暂停' : '继续任务');
      redraw(n => n + 1);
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
          append({ kind: 'notice', text: '本项目已始终允许 · ' + always.label + '  ·  /permissions 管理授权' });
          decide(true);
        } catch (error) {
          append({ kind: 'error', text: '保存授权失败 · ' + describe(error) });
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
      else if (key.return && steering.current && editor.value.trim() && !running.current.signal.aborted) {
        const text = editor.value.trim();
        if (text.startsWith('/') || (!privateMode && category(text) === 'private')) {
          append({ kind: 'notice', text: '命令或私密请求请等当前任务结束后单独发送。' });
        } else {
          additions.current.push(editor.submit());
          append({ kind: 'user', text: '补充 · ' + text });
          controller.current.interrupt();
          setActive([]);
          setDraft('');
          append({ kind: 'notice', text: '已请求中断当前步骤，正在按新要求调整计划。' });
        }
      }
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
            /^\/(read|echo) /.test(left) ? option.value : '@"' + option.value + '" ';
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

  const firstStep = Math.max(0, stepIndex - Math.floor(height / 2));
  const draftHeight = Math.min(Math.max(2, (stdout.rows || 24) - 10),
    draft.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(stringWidth(line) / cols)), 0));
  const commandHint = /^\/result commit run-[a-f0-9-]{36} $/.test(editor.value) ? '填写提交说明，按 Enter 核对差异' :
    builtins.find(item => editor.value === item.value + ' ')?.hint;
  const hint = commandHint ? '参数  ' + commandHint : panel ? 'Ctrl+T 收起' :
    started ? '' : searching ? 'Esc 返回' : editor.value ? 'Ctrl+J 换行' : '/ 命令   @ 文件';
  const paused = controller.current.waiting;
  const evidence = delivery && evidenceSummary(delivery);
  const controls = [steering.current && 'Enter 补充', steering.current && (paused ? 'Ctrl+P 继续' : 'Ctrl+P 暂停'),
    'Esc 停止', showLog ? 'Ctrl+O 收起' : 'Ctrl+O 明细'].filter(Boolean).join(' · ');
  return <>
    <Static items={entries}>{(item, i) => <Message entry={item} key={i}/>}</Static>
    {history && <Box flexDirection="column" borderStyle="round" borderColor={lilac} paddingX={1}>
      <Text color={mint} bold>任务时间轴  {selectedRun ? (runIndex + 1) + '/' + history.length : '暂无记录'}   ← → 切换任务   Esc 关闭</Text>
      {selectedRun && <>
        <Text wrap="truncate-end">{selectedRun.done ? '✓' : '○'} {new Date(selectedRun.created).toLocaleString()}  {clean(selectedRun.goal)}</Text>
        <Text color={muted}>{selectedRun.name}</Text>
        {selectedRun.parent && <Text color={gold}>└─ 来自 {clean(selectedRun.parent)}</Text>}
        {selectedRun.steps.slice(firstStep, firstStep + height).map(item =>
          <Text key={item.step} color={item.step === stepIndex + 1 ? mint : item.label.includes('失败') ? 'red' : undefined} wrap="truncate-end">
            {item.step === stepIndex + 1 ? '❯ ' : '  '}{item.boundary ? '◆' : '│'} {item.step}  {clean(item.label + ' ' + (item.detail ?? ''))}
          </Text>)}
        <Text color={muted}>↑↓ 选步骤 · Enter 详情 · v 从此回放 · ◆ b 分支 / r 回退文件</Text>
      </>}
    </Box>}
    {welcome && <Welcome cols={cols} rows={rows} model={props.model} path={runtime.root} mode={props.mode()}
      issue={props.setupIssue} startup={props.startup} buddy={buddy}/>}
    {panel && !started && !current && !showPicker && <Tasks {...props} session={props.currentSession()}
      page={taskPage} size={Math.max(1, rows - 13)}
      allowedTools={privateMode ? !allowedTools || allowedTools.includes('todoWrite') ? privatePanelTools : noTools : allowedTools}/>}
    {!!draft && !showLog && !current && (!delivery || process.env.HARNESS_VERBOSE === '1') && <Box flexDirection="column" height={draftHeight} overflow="hidden" justifyContent="flex-end">
      <Box flexShrink={0}><Text>{delivery ? '草稿 · 尚未验收  ' : ''}{clean(draft)}</Text></Box>
    </Box>}
    {showLog && <Box paddingX={1} flexDirection="column">
      <Text color={lilac}>执行明细 {pages > 1 && (pages - logPage) + '/' + pages + ' · PgUp/PgDn'}</Text>
      {lines.slice(Math.max(0, end - height), end).map((line, i) => <Text key={i}>{line}</Text>)}
    </Box>}
    {!!started && !current && !showLog && delivery && <Box paddingX={1} flexDirection="column">
      {!!delivery.files.length && <Text color={lilac} wrap="truncate-middle">{clean(fileSummary(delivery))}</Text>}
      {evidence && <Text dimColor>{evidence}</Text>}
      {process.env.HARNESS_VERBOSE === '1' && <Text dimColor wrap="truncate">{clean(delivery.plan.join(' → '))}</Text>}
    </Box>}
    {!!started && !current && <Activity stage={delivery && phase(delivery)} paused={paused}
      start={started} tools={active} writing={!!draft} round={round} verbose={process.env.HARNESS_VERBOSE === '1'}/>}
    {suggestion && <Box flexDirection="column" borderStyle="round" borderColor={gold} paddingX={1}>
      <Text color={gold}>◆ 保存这条规则？  {clean(suggestion.text)}</Text>
      <Text>{choices.map(([label], index) => <Text key={label} inverse={index === selection}> {label} </Text>)}</Text>
      <Text dimColor>← → 选择 · Enter 确认 · Esc 忽略</Text>
    </Box>}
    {showPicker && <Picker pending={fileQuery !== undefined && (files?.dir !== dir || !!files?.error)} options={options} selected={focus} title={title} height={height} cols={cols}/>}
    {!welcome && buddy.enabled && <Companion pet={buddy} mood={current ? '(o_?) 等你确认' : started && paused ? '(-.-) 已暂停' : started ?
      active.length ? '(o.o) 正在操作' : '(-_-) 思考中' : mood}/>}
    {!!started && !current && <Text color={muted}> {controls}</Text>}
    {current ? <Approval request={current.request} yes={approval === 'yes'} alwaysSelected={approval === 'always'} offset={offset} size={page}/> :
      <Composer editor={inputEditor} busy={!!started} cols={cols} history={searching}
        hint={offer ? ' ' + example : started ? steering.current ? ' 输入补充要求' : undefined : latest && (latest.report || latest.lines.length) ?
          (latest.saved && !latest.stopped ? ' Ctrl+G 本次结果 ·' : '') + (showLog ? ' Ctrl+O 收起' : ' Ctrl+O 执行明细') : undefined}/>}
    {!current && commandHint && <Text color={gold}>  {hint}</Text>}
    {welcome ? <Text color={muted} wrap="truncate-end">
      {offer ? <Text color={mint}> Tab 填入示例</Text> : ' Enter 发送'}
      {cols >= 48 ? '    / 命令    @ 文件    /help 帮助' : cols >= 31 ? '   / 命令   @ 文件' : ''}
    </Text> : <Status compact={!details && process.env.HARNESS_VERBOSE !== '1'} mode={props.mode()} model={model} tokens={tokens} cache={cache} bytes={bytes} budget={currentBudget} cols={cols}
      hint={current || commandHint ? '' : hint}/>}
  </>;
}

export async function interactive(props: Props) {
  const app = render(<App {...props}/>, { exitOnCtrlC: false, incrementalRendering: false });
  await app.waitUntilExit();
}
