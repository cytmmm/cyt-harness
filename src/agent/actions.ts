import { readFileSync } from 'node:fs';
import { dispatchTool } from '../tools.js';
import { workspacePath } from '../tools/workspace.js';
import type { ToolContext } from '../tools/buildTool.js';
import { applyChanges, patch, squash } from '../personal/changes.js';
import { lookup } from '../personal/replay.js';
import type { Checkpoints } from '../personal/checkpoint.js';
import { formatReport } from './acceptance.js';

export async function actions(input: string, history: Checkpoints, ctx: ToolContext) {
  const [action, id, ...args] = input.trim().split(/\s+/);
  const run = lookup(history, ctx, id);
  const report = run.progress.delivery;
  const changes = squash(run.progress.revisions);
  const diff = changes.map(patch).join('\n');
  if (!action || action === 'show') return [run.name, run.progress.done ? '已结束' : '未完成',
    report && (report.files.length || report.checks.length || report.missing.length) ? formatReport(report) : run.progress.goal,
    '/result diff  ·  /result commit latest 提交说明  ·  /result undo'].join('\n');
  if (action === 'diff') return diff || '暂无记录的改动';
  if (!changes.length || !['undo','commit'].includes(action)) throw new Error('请使用 /result show|diff|undo|commit [run-编号] [提交说明]');
  if (!ctx.approve) throw new Error('请在交互终端确认操作');
  if (action === 'undo') {
    const n = await applyChanges(changes.map(r => ({ path: r.path, before: r.after, after: r.before })), ctx);
    return '已回退 ' + n + ' 个文件';
  }
  if (!args.length || !run.progress.done || !report?.verified) throw new Error('提交需要已核对的任务和提交说明');
  const paths = changes.map(r => r.path);
  const git = async (...args: string[]) => {
    const result = await dispatchTool('executeCommand', { command: 'git', args: ['--literal-pathspecs', ...args] }, ctx) as { stdout: string };
    return result.stdout;
  };
  const verify = () => {
    for (const r of changes) {
      if (r.after === null || !readFileSync(workspacePath(r.path, ctx.workspace)).equals(Buffer.from(r.after))) {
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
