import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { createTwoFilesPatch, diffLines } from 'diff';
import { z } from 'zod';
import { dispatchTool } from '../tools.js';
import type { ToolContext } from '../tools/buildTool.js';
import { workspacePath } from '../tools/workspace.js';
import { checkWrite } from './rules.js';

export const revision = z.strictObject({
  path: z.string().min(1), before: z.string().nullable(), after: z.string().nullable(),
});
export type Revision = z.infer<typeof revision>;

export function squash(changes: Revision[]) {
  const files = new Map<string, Revision>();
  for (const item of changes) {
    if (/(^|[\\/])\.\.([\\/]|$)/.test(item.path)) throw new Error('路径不能包含上级目录');
    const path = posix.normalize(item.path.replaceAll('\\', '/'));
    const prior = files.get(path);
    if (prior && prior.after !== item.before) throw new Error('存在外部修改 · ' + path);
    files.set(path, { path, before: prior ? prior.before : item.before, after: item.after });
  }
  return [...files.values()].filter(r => r.before !== r.after);
}

export function patch(r: Revision) {
  return createTwoFilesPatch(r.before === null ? '/dev/null' : r.path,
    r.after === null ? '/dev/null' : r.path, r.before ?? '', r.after ?? '');
}

function edits(base: string, target: string) {
  let offset = 0;
  const list: { start: number; end: number; text: string }[] = [];
  for (const part of diffLines(base, target)) {
    if (part.added || part.removed) {
      let last = list.at(-1);
      if (!last || last.end !== offset) {
        last = { start: offset, end: offset, text: '' };
        list.push(last);
      }
      if (part.added) last.text += part.value;
      else last.end += part.value.length;
    }
    if (!part.added) offset += part.value.length;
  }
  return list;
}

export function merge(r: Revision, local: string | null): Revision {
  if (local === r.before || local === r.after) return { ...r, before: local };
  const conflict = new Error('冲突 · ' + r.path + ' · 两边修改重叠，请核对差异后处理');
  if (local === null || r.before === null || r.after === null) throw conflict;
  const combined = edits(r.before, local);
  for (const incoming of edits(r.before, r.after)) {
    if (combined.some(e => e.start === incoming.start && e.end === incoming.end && e.text === incoming.text)) continue;
    if (combined.some(e => e.start === incoming.start || (incoming.start < e.end && e.start < incoming.end))) throw conflict;
    combined.push(incoming);
  }
  let after = r.before;
  for (const edit of combined.sort((a,b) => b.start - a.start)) {
    after = after.slice(0, edit.start) + edit.text + after.slice(edit.end);
  }
  return { path: r.path, before: local, after };
}

export async function applyChanges(changes: Revision[], ctx: ToolContext, allowMerge = false, notice = '') {
  if (!changes.length) return 0;
  if (ctx.checkpoints?.tracking) throw new Error('当前有手动检查点，不能覆盖其文件记录');
  const planned: Revision[] = [];
  const conflicts: string[] = [];
  for (const r of squash(changes)) {
    const path = workspacePath(r.path, ctx.workspace);
    let local: string | null = null;
    if (existsSync(path)) {
      await dispatchTool('readFile', { path: r.path }, ctx);
      local = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
    }
    if (local === r.after) continue;
    checkWrite('writeFile', r, ctx);
    if (local !== r.before && !allowMerge) conflicts.push('文件已变更 · ' + r.path);
    else {
      try { planned.push(merge(r, local)); }
      catch (error) { conflicts.push(String(error)); }
    }
  }
  if (conflicts.length) throw new Error(conflicts.join('\n'));
  if (!planned.length) return 0;
  if (!ctx.approve || !await ctx.approve({ name: 'restoreFiles', workspace: ctx.workspace,
    reason: notice + '按以下差异写入当前工作区，删除标为 /dev/null 的目标。', input: planned.map(patch) })) {
    throw new Error('未批准文件恢复');
  }
  const attempted: string[] = [];
  try {
    for (const { path, before, after } of planned) {
      ctx.signal?.throwIfAborted();
      attempted.push(path);
      await dispatchTool('writeFile', { path, content: after ?? '', mode: before === null ? 'create' : 'overwrite' },
        { ...ctx, restoring: before === null ? undefined : { expected: before, remove: after === null } });
    }
  } catch (error) {
    throw new Error('写入中断，请核对已尝试的文件 · ' + attempted.join('、') + '\n' + String(error), { cause: error });
  }
  return planned.length;
}
