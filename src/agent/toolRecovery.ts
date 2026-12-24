import type { ToolDiscovery } from '../tools/discovery.js';
import { CheckFailure, type Delivery } from './acceptance.js';
import { checkKind } from './checks.js';
import { failureAdvice } from './evidence.js';
import type { ReadRecovery } from './readOnly.js';
import { SkippedTool } from './schedule.js';
import { diagnosis } from '../personal/insights.js';
import { getAllBaseTools } from '../tools.js';
import type { AskOptions } from './runner.js';
import type { ToolContext } from '../tools/buildTool.js';

type Failure = { toolName: string; input: unknown; error: unknown };
type RecoveryContext = {
  delivery: Delivery; reads: ReadRecovery; goalText: string; options: AskOptions;
  activeTools: string[]; discovery: ToolDiscovery; allowed: (name: string) => boolean;
  remember: boolean; notify: ToolContext['notify'];
};

export function recoverTools(errors: Failure[], state: RecoveryContext) {
  const { delivery, reads, goalText, activeTools, discovery, allowed, options, remember, notify } = state;
  const { checkpoints: checkpoint, signal } = options;
  const { goal } = delivery;
  const adjustments: string[] = [];
  let needsInput: string | undefined;
  const reading = delivery.required.readOnly;
  let adjustedRead = false;
  for (const part of errors) {
    if (activeTools.includes('loadTools') && discovery.selectable(part.toolName)) {
      const message = part.toolName + ' 尚未执行。先用 loadTools 加载，下一轮按定义调用。';
      discovery.missed(part.toolName);
      adjustments.push(message);
      checkpoint?.note('工具发现', message);
      continue;
    }
    const reason = delivery.required.readOnly && !activeTools.includes(part.toolName) && discovery.known.has(part.toolName)
      ? (allowed(part.toolName) ? '本次任务只读，禁止执行 · ' : '没有执行权限 · ') + part.toolName
      : part.error instanceof Error ? part.error.message : String(part.error);
    if (reading) {
      const adjustment = reads.handle(part.toolName, part.input, part.error, reason, goalText, activeTools);
      if (adjustment) {
        adjustedRead = true;
        checkpoint?.note('读取受限', reason);
        checkpoint?.note('调整策略', adjustment.notice);
        if (adjustment.ask) needsInput = adjustment.ask;
        if (adjustment.advice) {
          adjustments.push(adjustment.advice);
          notify?.(adjustment.notice);
        }
        continue;
      }
      if (part.error instanceof SkippedTool && adjustedRead) {
        adjustments.push(reason);
        continue;
      }
    }
    if (!allowed(part.toolName)) throw new Error('没有执行权限 · ' + part.toolName, { cause: part.error });
    if (part.toolName === 'readFile' && (part.error as NodeJS.ErrnoException)?.code === 'ENOENT' &&
        typeof part.input === 'object' && part.input && 'path' in part.input && delivery.required.change) {
      const path = String(part.input.path);
      if (goalText.split(/新建|创建|\bcreate\b/i).slice(1).some(s => s.trimStart().startsWith(path))) {
        const message = '已确认待新建的文件不存在 · ' + path + '。可按要求创建，无需重复读取。';
        adjustments.push(message);
        checkpoint?.note('核对新建路径', message);
        continue;
      }
    }
    if (remember && options.profile && options.autoMemory !== false &&
        allowed('memoryWrite') && !signal?.aborted && getAllBaseTools().some(t => t.name === part.toolName)) {
      options.profile.lastFailure = part.toolName;
      notify?.('可用 /lessons save 解决办法 记录 ' + part.toolName + ' 的经验');
    }
    checkpoint?.note('失败定位', diagnosis(reason));
    checkpoint?.note('失败原因', reason);
    notify?.('失败定位 · ' + diagnosis(reason));
    if (part.error instanceof SkippedTool) {
      adjustments.push(reason);
      continue;
    }
    const check = part.error instanceof CheckFailure;
    const readPath = part.toolName === 'readFile' && typeof part.input === 'object' && part.input &&
      'path' in part.input ? String(part.input.path) : undefined;
    const directoryRead = !!readPath && reason === '请指定文件路径';
    const optionalRead = (delivery.enabled || delivery.required.readOnly) && readPath &&
      (directoryRead || (part.error as NodeJS.ErrnoException)?.code === 'ENOENT' && !goal.includes(readPath));
    const candidates = options.commands?.filter(cmd => delivery.permitsCommand(cmd) &&
      !(delivery.required.skipTests && checkKind(cmd) === 'test'));
    const wrongCommand = part.toolName === 'executeCommand' &&
      /^(严格模式下命令或参数未获授权|本次任务仅允许用户指定的完整命令)/.test(reason) &&
      !!candidates?.length && delivery.enabled && !delivery.required.readOnly;
    const fixable = optionalRead || wrongCommand || delivery.enabled && (
      (part.toolName === 'editFile' && reason === '原文必须唯一匹配') ||
      (['editFile','readFile','listDirectory'].includes(part.toolName) && (part.error as NodeJS.ErrnoException)?.code === 'ENOENT') ||
      (part.toolName === 'writeFile' && (part.error as NodeJS.ErrnoException)?.code === 'EEXIST'));
    if (!fixable && !check) throw new Error(part.toolName + ' 调用失败，' + reason);
    const failed = check ? 'executeCommand' : part.toolName;
    delivery.recovery(failed, check ? (part.error as CheckFailure).argv : part.input, reason);
    if (optionalRead) delivery.dismissFailure(part.toolName, part.input);
    const adjustment = wrongCommand ? '该命令未执行。只能选择符合本次要求且已授权的完整命令 ' + JSON.stringify(candidates) :
      directoryRead ? 'readFile 只能读取文件。' + (activeTools.includes('listDirectory') ?
        '先用 listDirectory 查看目录。' : '请直接读取任务中指定的文件 ' + delivery.required.targets.join('、')) :
      optionalRead ? '可选文件不存在。不要重复读取，基于已找到的文件继续分析。' : check ? (part.toolName === 'executeCommand' ? '' : '写入已生效，禁止重复追加。') +
      (delivery.required.readOnly ? '指定检查未通过，请据实报告失败原因。不要修改文件或重复检查。' : failureAdvice(part.error as CheckFailure)) : '先检索目录和最新原文，换用正确路径或唯一匹配再操作。';
    adjustments.push(adjustment);
    checkpoint?.note('调整策略', adjustment);
    notify?.(adjustment);
  }
  return { adjustments, needsInput };
}
