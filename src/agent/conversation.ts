import type { Checkpoints, Run } from '../personal/checkpoint.js';
import type { ToolContext } from '../tools/buildTool.js';
import { status } from '../personal/history.js';
import { actions } from './actions.js';

function explain(run: Run) {
  const { log, delivery, goal, done } = run.progress;
  const lastError = log.findLast(item => item.label === '失败原因');
  const reason = lastError?.details ?? log.findLast(item => item.label === '失败定位')?.details;
  const strategy = log.findLast(item => item.label === '调整策略')?.details;
  return [goal, status(run), reason ?? (delivery?.gaps.length ? undefined : '没有记录到具体错误'),
    ...delivery?.checks ?? [], ...delivery?.missing ?? [], ...delivery?.gaps ?? [], strategy,
    done ? '' : '可直接说「继续上次任务」'].filter(Boolean).join('\n');
}

export async function conversation(input: string, history: Checkpoints, ctx: ToolContext) {
  const text = input.trim().replace(/^(?:请|麻烦|帮我|请帮我)\s*/, '').replace(/[。？?！!]+$/, '');
  const resume = /^(?:继续|接着|恢复)(?:做|完成)?(?:上次|刚才|昨天|之前)(?:没做完|未完成|中断|没完成)?的?(?:任务|工作|进度)?$/.test(text);
  const cause = /^(?:看看|查一下|解释一下)?(?:上次|刚才|刚刚)(?:的任务)?(?:为什么|为啥|怎么)(?:会)?(?:失败|报错|没成功)(?:了|的)?$/.test(text);
  const diff = /^(?:看看|查看)?(?:上次|刚才|刚刚)(?:都)?(?:改了什么|改了哪些文件|修改了什么|的改动|的修改|的差异)$/.test(text);
  const undo = /^(?:撤销|回退|撤回)(?:上次|刚才|刚刚|上一次)的?(?:改动|修改|变更)$/.test(text);
  if (!resume && !cause && !diff && !undo) return;
  const superseded = new Set<string>();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  for (const run of history.history(ctx)) {
    if (run.progress.parent) superseded.add(run.progress.parent.split(' ')[0]!);
    if (superseded.has(run.name)) continue;
    if (resume) {
      if (run.progress.done || text.includes('昨天') && new Date(run.created).toDateString() !== yesterday.toDateString()) continue;
      if (history.tracking) throw new Error('当前有手动检查点，请先结束当前会话再恢复');
      return { resume: run.name, goal: run.progress.delivery?.goal ?? run.progress.goal };
    }
    if (cause) return { answer: explain(run) };
    if (run.progress.revisions.length) return { answer: await actions((undo ? 'undo ' : 'diff ') + run.name, history, ctx) };
  }
  return { answer: resume ? '当前项目和权限下没有符合条件的未完成任务。' : '当前项目和权限下没有对应的记录。' };
}
