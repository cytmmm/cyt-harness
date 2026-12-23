import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parseCommandLine } from '../tools/commandLine.js';
import { commandScope } from '../tools/commandChanges.js';
import { status } from '../personal/history.js';
import { dispatchTool } from '../tools.js';
import { workspacePath } from '../tools/workspace.js';
import type { ToolContext } from '../tools/buildTool.js';
import { applyChanges, patch, squash } from '../personal/changes.js';
import { lookup } from '../personal/replay.js';
import type { Checkpoints } from '../personal/checkpoint.js';
import { formatReport } from './acceptance.js';

export async function actions(input: string, history: Checkpoints, ctx: ToolContext) {
  const [action, ...args] = input.trim().split(/\s+/);
  const id = args[0] === '--' ? undefined : args.shift();
  const run = lookup(history, ctx, id);
  const report = run.progress.delivery;
  const observations = run.progress.log.filter(item => item.label === '命令期间');
  if (!action || action === 'show') return [run.name, status(run),
    report && (report.contract || report.files.length || report.checks.length || report.missing.length) ? formatReport(report) : run.progress.goal,
    ...(observations.length ? [...observations.map(item => item.details), commandScope] : []),
    ...(run.progress.revisions.length ? ['按文件查看或回退 · /result diff|undo ' + run.name + ' -- 路径…'] : []),
    run.progress.done && report?.verified && report.evidence && !report.gaps.length
      ? '/result diff  ·  /result commit ' + run.name + ' 提交说明  ·  /result undo ' + run.name
      : '/result diff ' + run.name + '  ·  /result undo ' + run.name].join('\n');
  let revisions = run.progress.revisions;
  if ((action === 'diff' || action === 'undo') && args.length) {
    if (args[0] !== '--' || args.length === 1) throw new Error('用法 /result ' + action + ' [run-编号] -- 文件路径…');
    const parsed = parseCommandLine(input.trim()).args;
    const requested = new Set(parsed.slice(id ? 2 : 1).map(path => {
      workspacePath(path, ctx.workspace);
      return posix.normalize(path.replaceAll('\\', '/'));
    }));
    revisions = revisions.filter(r => requested.has(posix.normalize(r.path.replaceAll('\\', '/'))));
    const selected = new Set(squash(revisions).map(r => r.path));
    for (const path of requested) if (!selected.has(path)) throw new Error('任务没有该文件的可回退改动 · ' + path);
  }
  const changes = squash(revisions);
  const diff = changes.map(patch).join('\n');
  if (action === 'diff') return diff || '暂无记录的改动';
  if (!changes.length || !['undo','commit'].includes(action)) throw new Error('请使用 /result show|diff|undo|commit [run-编号] [提交说明]');
  if (!ctx.approve) throw new Error('请在交互终端确认操作');
  if (action === 'undo') {
    const n = await applyChanges(changes.map(r => ({ path: r.path, before: r.after, after: r.before })), ctx, false,
      observations.length ? '命令期间可能同时存在其他来源的修改，请核对每个文件。' + commandScope : '');
    return '已回退 ' + n + ' 个文件';
  }
  if (!args.length || !run.progress.done || !report?.verified || !report.evidence || report.gaps.length) throw new Error('提交需要已核对的任务和提交说明');
  const paths = changes.map(r => r.path);
  const git = async (...args: string[]) => {
    const result = await dispatchTool('executeCommand', { command: 'git', args: ['--literal-pathspecs', ...args] }, ctx) as { stdout: string };
    return result.stdout;
  };
  const verify = () => {
    for (const r of changes) {
      const file = workspacePath(r.path, ctx.workspace);
      const info = lstatSync(file, { throwIfNoEntry: false });
      if (r.after === null ? info : !info?.isFile() || !readFileSync(file).equals(Buffer.from(r.after))) {
        throw new Error('当前文件与交付记录不一致 · ' + r.path);
      }
    }
  };
  verify();
  const message = args.join(' ');
  const tracked = new Set((await git('ls-files','-z','--',...paths)).split('\0'));
  for (const change of changes) {
    if (change.before === null ? tracked.has(change.path) :
        !tracked.has(change.path) || await git('show','HEAD:./' + change.path) !== change.before) {
      throw new Error('目标文件在任务开始前已有修改，不能单独提交 · ' + change.path);
    }
  }
  if (!await ctx.approve({ name: 'commit', input: { message, diff }, reason: '仅提交列出的文件。提交失败时这些文件可能保留在暂存区。不会推送。' })) throw new Error('未批准提交');
  if (await git('diff','--cached','--name-only','--',...paths)) throw new Error('目标文件有已暂存修改，请先核对');
  verify();
  await git('add','--',...paths);
  verify();
  return git('commit','--only','-m',message,'--',...paths);
}
