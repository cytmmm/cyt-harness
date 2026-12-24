import { basename } from 'node:path';

const queries = new Set(['find', 'ls', 'tree', 'rg', 'grep', 'cat', 'head', 'tail', 'wc', 'fd']);
const readers = new Map([
  ['listDirectory', 'listDirectory({path:"."}) 查看目录'],
  ['glob', 'glob({pattern:"**/*.ts"}) 按实际文件类型查找文件'],
  ['searchFiles', 'searchFiles({query:"关键词"}) 搜索内容'],
  ['readFile', 'readFile({path:"文件路径"}) 读取文件'],
  ['projectInfo', 'projectInfo({}) 查看项目入口'],
]);

export function readAdvice(tools: string[]) {
  const choices = tools.flatMap(name => readers.get(name) ?? []);
  return choices.length ? '请使用文件工具继续。' + choices.join('，') + '。' : '';
}

// Classify an already denied request for guidance only. Never replay its arguments.
function deniedQuery(name: string, input: unknown, reason: string) {
  if (name !== 'executeCommand' || !/^(本次任务只读，禁止执行|没有执行权限|需要用户确认 · executeCommand|Hook checkPermission 拒绝执行|严格模式下命令或参数未获授权|本次任务仅允许用户指定的完整命令|进程失败|命令执行超时)/.test(reason)) return;
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch { return; }
  }
  const command = (input as { command?: unknown } | null)?.command;
  if (typeof command !== 'string') return;
  const program = basename(command.trim().split(/\s+/)[0]!);
  if (queries.has(program)) return program;
}

function deniedRead(name: string, reason: string) {
  return readers.has(name) && /^(没有执行权限|需要用户确认|Hook checkPermission 拒绝执行)|^(EACCES|EPERM)/.test(reason);
}


type Result = { toolName: string; input: unknown; output: unknown };
type Issue = { label: string; hint: string; blocked?: boolean; command?: boolean };

export function readIssue(name: string, input: unknown, error: unknown, reason: string): Issue | undefined {
  const command = deniedQuery(name, input, reason);
  if (command) return { label: command, hint: '命令未能完成，改用文件工具。', command: true };
  if (!readers.has(name) && name !== 'resultRead') return;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (deniedRead(name, reason) || code === 'EPERM' || code === 'EACCES') {
    return { label: '读取权限不足', hint: '尊重权限限制，不要用其他工具读取相同内容。', blocked: true };
  }
  switch (code) {
    case 'OUTSIDE': case 'HIDDEN': case 'LINK': case 'BAD_PATH':
      return { label: reason, hint: '跳过该路径，只使用工作区里允许读取的资料。', blocked: true };
    case 'ENOENT': return { label: '路径不存在', hint: '核对上级目录中的实际名称，跳过缺失的可选资料。' };
    case 'DIRECTORY': case 'EISDIR': return { label: '目标是目录', hint: '请改用目录浏览工具。' };
    case 'ENOTDIR': return { label: '目标不是目录', hint: '请核对文件名并使用文件读取工具。' };
    case 'BAD_PATTERN': return { label: '搜索模式无效', hint: '改用工作区相对模式。' };
    case 'ERR_ENCODING_INVALID_ENCODED_DATA':
      return { label: '文件不是 UTF-8 文本', hint: '跳过该文件，改查相关源码或文档。' };
    case 'ENAMETOOLONG': case 'ELOOP':
      return { label: '路径无效', hint: '使用目录里列出的相对路径。' };
  }
  if (reason.startsWith('工具结果超过预算')) return { label: '结果过大', hint: '缩小搜索范围后再查。' };
}

function inputPath(input: unknown) {
  const path = (input as { path?: unknown } | null)?.path;
  return typeof path === 'string' ? path.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '') : '';
}

// Scoped to one user goal. A failed read is never evidence and never invalidates other reads.
export class ReadRecovery {
  private evidence = new Set<string>();
  private missing = new Map<string, string>();
  private failures = new Set<string>();
  private waiting?: string;
  summarize = false;

  observe(results: readonly Result[]) {
    for (const {toolName, input, output} of results) {
      const find = toolName === 'executeCommand' && (input as {command?: string})?.command === 'find';
      if (!find && !readers.has(toolName) && toolName !== 'resultRead') continue;
      if ((output as {tool?: string} | null)?.tool === 'resultRead') continue;
      if (Array.isArray(output) && !output.length || find && !(output as {stdout?: string})?.stdout?.trim()) continue;
      const path = inputPath(input);
      const key = JSON.stringify([toolName, input]);
      if (!this.evidence.has(key)) this.failures.clear();
      this.evidence.add(key);
      this.waiting = undefined;
      if (path) this.missing.delete(path);
    }
  }

  handle(name: string, input: unknown, error: unknown, reason: string, goal: string, tools: string[]) {
    const issue = readIssue(name, input, error, reason);
    if (!issue) return;
    const path = inputPath(input);
    const target = path || issue.command && issue.label || name;
    const cause = issue.command ? '只读查询 ' + target + ' 未能完成' : target + ' · ' + issue.label;
    const explicit = path && path !== '.' && goal.split(/[\s，。；、,;:："'“”\x60()（）]+/).some(word =>
      word === path || word === './' + path || word.endsWith(path) && /[\u3400-\u9fff]/.test(word.at(-path.length - 1) ?? ''));
    if (explicit) this.missing.set(path, cause);
    const key = issue.command ? 'command' : JSON.stringify([name, path || input, issue.label]);
    const repeated = this.failures.has(key);
    this.failures.add(key);
    const advice = readAdvice(tools);
    const progress = this.evidence.size > 0;
    if (!progress) this.waiting = cause;
    if (!progress && (repeated || !advice || issue.blocked && (explicit || issue.label === '读取权限不足'))) {
      return { notice: cause, ask: cause + '。' };
    }
    this.summarize ||= repeated;
    const action = repeated ? '停止重复查询，根据现有资料给出分析，标明未核实部分。' :
      issue.hint + '不要重复失败的操作。' + (progress ? '保留已取得的结果，可直接基于现有证据回答。' : advice);
    const notice = cause + '。' + (repeated ? '正在整理已有结果。' :
      issue.command ? '正在改用文件工具继续分析。' : progress ? '保留已有结果，继续分析。' : '继续核对其他可用资料。');
    return { notice, advice: cause + '。' + action };
  }

  get gap() {
    if (this.missing.size) return '指定资料尚未核实，' + [...this.missing.values()].join('、') + '。';
    if (this.waiting) return this.waiting + '。尚未取得可以核实的项目资料。';
  }
}
