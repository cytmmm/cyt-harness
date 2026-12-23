import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import type { Checkpoints } from '../personal/checkpoint.js';
import type { Revision } from '../personal/changes.js';
import type { ToolContext } from '../tools/buildTool.js';
import { workspacePath } from '../tools/workspace.js';
import { permits, sensitivePath } from './projectFiles.js';

function sameVersion(ctx: ToolContext, files: string[], revisions: Revision[]) {
  const versions = new Map(revisions.map(r => [posix.normalize(r.path.replaceAll('\\','/')), r.after]));
  return files.every(path => {
    const after = versions.get(path);
    if (after === undefined) return false;
    const file = workspacePath(path, ctx.workspace);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    return after === null ? !stat : !!stat?.isFile() && readFileSync(file).equals(Buffer.from(after));
  });
}

// Keep evidence tied to its original run and retention settings.
export function experience(history: Checkpoints, ctx: ToolContext, query?: string) {
  const rows = [];
  const seen = new Set<string>();
  const specified = query?.toLowerCase().match(/[\w/-]+(?:\.[\w-]+)*\.[a-z][a-z0-9]*/gu) ?? [];
  const terms = query?.toLowerCase().replace(/(?:并|然后|接着)?(?:运行|执行|跑|通过)(?:单元)?测试/g, '').match(/[\w./-]+|[\p{Script=Han}]{2}/gu)
    ?.filter(term => term.length > 1 && !/^(修复|处理|修改|优化|更新|通过|运行|测试|文件|请帮|fix|update|test|the|and)$/i.test(term)) ?? [];
  for (const run of history.history(ctx)) {
    ctx.signal?.throwIfAborted();
    const report = run.progress.delivery;
    if (!run.progress.done || !report?.verified || !report.evidence || report.gaps.length || !report.files.length ||
        !report.evidence.some(e => e.current && e.passed) || !permits(ctx, 'memoryRead', { id: run.name })) continue;
    const text = [report.goal, ...report.files].join(' ').toLowerCase();
    if (specified.length) {
      if (!report.files.some(path => specified.some(name => path.toLowerCase() === name || path.toLowerCase().endsWith('/' + name)))) continue;
    } else if (query && !terms.some(term => text.includes(term))) continue;
    const key = JSON.stringify(report.files.slice().sort());
    if (seen.has(key) || report.files.some(path => sensitivePath(path) || !permits(ctx, 'readFile', { path }))) continue;
    const current = sameVersion(ctx, report.files, run.progress.revisions);
    if (ctx.delivery && !current) continue;
    seen.add(key);
    rows.push({ run: run.name, goal: report.goal, files: report.files, checks: report.checks, current,
      changes: report.recoveries, reason: ctx.delivery ? undefined : run.answer, modules: report.impact });
  }
  return rows;
}
