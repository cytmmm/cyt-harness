import { posix } from 'node:path';
import type { Checkpoints, Run } from './checkpoint.js';
import type { Router } from './routing.js';
import type { ToolContext } from '../tools/buildTool.js';

export function status(run: Run) {
  const { status, delivery, done } = run.progress;
  if (status) return status;
  if (delivery?.state) return delivery.state;
  if (delivery?.outcome === 'unverified') return '待验证';
  return done ? '完成' : '未完成';
}

const date = (time: string) => new Date(time).toLocaleString('zh-CN', { hour12: false });
const normalize = (path: string) => posix.normalize(path.replaceAll('\\', '/'));
const files = (run: Run) => [...new Set(run.progress.changed.map(normalize))];
const headline = (run: Run) => [date(run.created), status(run), run.progress.goal].join(' · ');
const resume = (run: Run) => '/resume ' + run.name;
const empty = '当前权限下暂无自动进度。HARNESS_AUTOSAVE=0 时不记录新任务。';

export function remaining(run: Run) {
  return [...run.todos.filter(t => t.status !== 'completed').map(t => '当时待办 · ' + t.content),
    ...run.progress.pending.map(name => '待核对 · ' + name)];
}

function echo(history: Iterable<Run>, input: string) {
  const path = input ? normalize(input.replace(/^"(.*)"$/, '$1')) : '';
  if (path && /^(?:\/|[a-z]:)|(?:^|\/)\./i.test(path)) throw new Error('请使用工作区相对文件路径');
  const counts = new Map<string, number>();
  const lines: string[] = [];
  for (const run of history) {
    const paths = files(run);
    if (path && !paths.includes(path)) continue;
    for (const other of paths) if (other !== path) counts.set(other, (counts.get(other) ?? 0) + 1);
    if (path) lines.push(headline(run), ...(run.answer ? ['任务结论 · ' + run.answer] : []), ...remaining(run), resume(run));
  }
  if (!lines.length && !counts.size) return '暂无文件回忆 · 仅统计已记录的文件改动';
  const related = [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => name + ' × ' + count);
  return [path ? '文件回忆 · ' + path : '文件回忆 · /echo 文件路径', ...lines,
    ...(path && related.length ? ['共同修改'] : []), ...related].join('\n');
}

export function brief(history: Iterable<Run>, startup = false) {
  if (startup) {
    for (const { progress } of history) {
      if (progress.pending.length) return '有 ' + progress.pending.length + ' 项中断操作待核对 · /brief 查看';
      if (!progress.done) return '上次任务未完成 · 输入「继续上次任务」或 /brief 查看';
      return;
    }
    return;
  }
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  let latest: Run | undefined;
  const touched = new Set<string>();
  const goals: string[] = [];
  let done = 0;
  for (const run of history) {
    latest ??= run;
    const time = new Date(run.created);
    if (time < new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate())) continue;
    if (time.toDateString() !== yesterday.toDateString()) continue;
    if (run.progress.done) done++;
    goals.push(status(run) + ' · ' + run.progress.goal);
    files(run).forEach(path => touched.add(path));
  }
  if (!latest) return empty;
  return ['开工简报 · ' + today.toLocaleDateString('zh-CN'),
    '昨天完成 ' + done + '/' + goals.length + ' 个请求 · 改动 ' + touched.size + ' 个文件',
    ...goals, ...touched,
    '最近 · ' + headline(latest), ...remaining(latest),
    ...(latest.progress.pending.length ? ['优先核对中断操作，再继续未完成的待办'] :
      latest.progress.done ? [] : ['建议先接续上次中断的任务']), resume(latest) + '  恢复对话   /timeline  查看历史'].join('\n');
}

function trace(run: Run, router: Router) {
  const { log, runId } = run.progress;
  const usage = runId ? router.rows().find(row => row.runId === runId) : undefined;
  return [headline(run), ...log.map((e, i) => [i + 1, date(e.at), e.label, e.details,
    e.boundary ? '/timeline ' + run.name + ' ' + (i + 1) : ''].filter(Boolean).join(' · ')),
    ...(!log.length ? ['该记录没有事件明细'] : []),
    ...(log.some(e => e.label === '工具失败') ? ['首次工具失败 · 第 ' + (log.findIndex(e => e.label === '工具失败') + 1) + ' 步'] : []),
    ...remaining(run), usage ? [usage.ms + ' ms', usage.tokens === null ? '用量不全' : usage.tokens + ' tokens',
      usage.cost === null ? '未计价' : '估算 ¥' + usage.cost.toFixed(6)].join(' · ') : '无用量记录',
    resume(run)].join('\n');
}

export function historyCommand(command: string, input: string, checkpoints: Checkpoints, ctx: ToolContext, router: Router) {
  if (command === '/brief') return brief(checkpoints.history(ctx));
  if (command === '/echo') return echo(checkpoints.history(ctx), input);
  if (command === '/blackbox' || (command === '/timeline' && input)) {
    if (command === '/timeline' && /\s/.test(input)) {
      const [name, step, extra] = input.split(/\s+/);
      if (extra || !name?.startsWith('run-') || !ctx.approve) throw new Error('在交互终端使用 /timeline run-编号 步骤号');
      return checkpoints.branch(name, Number(step), ctx);
    }
    const run = checkpoints.history(ctx, input || undefined).next().value;
    if (!run && input) throw new Error('找不到当前权限下的任务 · ' + input);
    return run ? trace(run, router) : empty;
  }
  if (command === '/timeline') {
    const lines: string[] = [];
    for (const run of checkpoints.history(ctx)) {
      lines.push((run.progress.parent ? '├─ 来自 ' + run.progress.parent + ' → ' : '● ') + headline(run), '│ ' + files(run).length + ' 个文件 · ' + resume(run));
    }
    return lines.length ? ['任务时间轴 · /blackbox run-编号 查看详情', ...lines].join('\n') : empty;
  }
}
