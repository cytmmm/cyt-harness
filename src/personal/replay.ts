import { setTimeout as wait } from 'node:timers/promises';
import type { Checkpoints, Run } from './checkpoint.js';
import type { ToolContext } from '../tools/buildTool.js';
import { applyChanges, patch, squash } from './changes.js';

export function lookup(checkpoints: Checkpoints, ctx: ToolContext, name?: string) {
  const run = checkpoints.history(ctx, name === 'latest' ? undefined : name).next().value;
  if (!run) throw new Error('找不到当前权限下的任务');
  return run;
}

function comparison(a: Run, b: Run) {
  const left = squash(a.progress.revisions);
  const right = squash(b.progress.revisions);
  const lines = [a.progress.goal + ' ↔ ' + b.progress.goal];
  for (const path of new Set([...left, ...right].map(r => r.path))) {
    const x = left.find(f => f.path === path);
    const y = right.find(f => f.path === path);
    if (x && y && x.before !== y.before) lines.push('起点不同 · ' + path);
    const before = x ? x.after : y!.before;
    const after = y ? y.after : x!.before;
    if (before !== after) lines.push(patch({ path, before, after }));
  }
  if (!left.length && !right.length) lines.push('没有可比较的文件快照');
  else if (lines.length === 1) lines.push('文件结果一致');
  return lines.join('\n');
}

export async function replay(input: string, checkpoints: Checkpoints, ctx: ToolContext) {
  const [action, name, arg, speedText, extra] = input.split(/\s+/);
  const run = lookup(checkpoints, ctx, name);
  const p = run.progress;
  if (extra) throw new Error('参数过多');
  if (action === 'compare' && arg && !speedText) return comparison(run, lookup(checkpoints, ctx, arg));
  if (action === 'rewind' && arg && !speedText) {
    const index = Number(arg);
    const temporary = { ...ctx, session: structuredClone(ctx.session!) };
    checkpoints.branch(run.name, index, temporary);
    const start = p.log[index - 1]?.revision;
    if (start === undefined) throw new Error('旧记录缺少可恢复的文件版本');
    const reverse = squash(p.revisions.slice(start)).map(r => ({ path: r.path, before: r.after, after: r.before }));
    const count = await applyChanges(reverse, ctx);
    Object.assign(ctx.session!, temporary.session);
    return '已恢复对话和待办 · 回退 ' + count + ' 个文件 · 外部操作请另行核对';
  }
  if (action === 'replay') {
    const start = Number(arg ?? 1);
    const speed = Number(speedText ?? 1);
    if (!Number.isInteger(start) || start < 1 || start > p.log.length || !Number.isFinite(speed) || speed <= 0) {
      throw new Error('用法 /blackbox replay run-编号 起始事件 倍速');
    }
    const lines: string[] = [];
    for (let i = start - 1; i < p.log.length; i++) {
      const event = p.log[i]!;
      const details = [event.details, event.payload, event.label === '写入' && event.revision ? p.patches[event.revision - 1] : undefined];
      const line = [i + 1, event.at, event.label, ...details].filter(Boolean).join(' · ');
      if (ctx.notify && ctx.approve) {
        if (i >= start) await wait(Math.max(0, Date.parse(event.at) - Date.parse(p.log[i - 1]!.at)) / speed, undefined, { signal: ctx.signal });
        ctx.notify(line);
      } else lines.push(line);
    }
    return [...lines, '回放结束 · ' + (run.answer ?? p.status ?? '未完成')].join('\n');
  }
  throw new Error('请指定任务编号与有效步骤');
}
