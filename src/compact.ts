import {
  createSummaryMessage, generateText, groupMessageExchanges, isSummaryMessage,
  mapToolResults, validateModelMessages, type LanguageModel, type ModelMessage,
} from 'ai';
import type { Emit } from './events.js';
import { guarded } from './recovery.js';
import { contextKind, contextMessage } from './context.js';
import { assemblePrompt } from './prompt.js';

type Options = {
  limits?: ReturnType<typeof import('./runLimits.js').createRunLimits>;
  onEvent?: Emit;
  promptFile?: string;
  model: LanguageModel;
  signal?: AbortSignal;
  contextBytes?: number;
  archive?: (title: string, content: string) => void | Promise<void>;
};
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

// 保留同一工具最后一次返回的完整值，旧结果仍与原调用 ID 成对。
function deduplicate(messages: ModelMessage[]) {
  const last = new Map<string, number>();
  const key = (name: string, output: unknown) => JSON.stringify([name, output]);
  mapToolResults(messages, ({ toolName, output, messageIndex }) => {
    last.set(key(toolName, output), messageIndex);
  });
  return mapToolResults(messages, ({ toolName, output, messageIndex, exchangesFromEnd }) => {
    if (!exchangesFromEnd || toolName === 'loadSkill' || toolName === 'todoWrite') return;
    if (last.get(key(toolName, output)) === messageIndex) return;
    const note = { type: 'text' as const, value: '[重复结果，见后续相同工具的返回值]' };
    if (bytes(note) < bytes(output)) return note;
  });
}

function shortenOldResults(messages: ModelMessage[], reactive: boolean) {
  return mapToolResults(messages, ({ exchangesFromEnd, toolName, output }) => {
    if ((!exchangesFromEnd && !reactive) || !['readFile', 'listDirectory', 'executeCommand', 'memoryRead'].includes(toolName)) return;
    if (output.type !== 'text' && output.type !== 'json') return;
    const text = output.type === 'text' ? output.value : JSON.stringify(output.value);
    if (text.length <= 2048 + '\n[旧输出中段已省略]\n'.length) return;
    return { type: 'text', value: text.slice(0, 1024) + '\n[旧输出中段已省略]\n' + text.slice(-1024) };
  });
}

async function checked(messages: ModelMessage[], previousMessages: ModelMessage[], archive: Options['archive']) {
  if (bytes(messages) >= bytes(previousMessages)) return;
  const check = validateModelMessages({ messages, previousMessages });
  if (!check.valid) throw new Error('压缩后的消息无效 · ' + check.issues.map(i => i.message).join('，'));
  if (archive) {
    // mapToolResults 保留未修改消息的引用。整组归档以保留调用参数及相应结果。
    const kept = new Set(messages);
    for (const group of groupMessageExchanges(previousMessages)) {
      if (group.kind !== 'tool-exchange' || group.messages.every(message => kept.has(message))) continue;
      const names = group.messages.flatMap(message => message.role === 'tool'
        ? message.content.flatMap(part => part.type === 'tool-result' ? [part.toolName] : [])
        : []);
      if (names.every(name => name.startsWith('memory'))) continue;
      await archive('压缩归档 · ' + names.join('、'), JSON.stringify(summaryInput(group.messages), null, 2));
    }
  }
  return { messages };
}

// 仅将可见文本和工具数据交给摘要模型，省略推理字段和供应商元数据。
function summaryInput(messages: ModelMessage[]) {
  return messages.map(({ role, content }) => ({
    role,
    content: typeof content === 'string' ? content : content.map(part => {
      if (part.type === 'text') return part.text;
      if (part.type === 'tool-call') return { name: part.toolName, input: part.input };
      if (part.type === 'tool-result') return { name: part.toolName, output: part.output };
    }).filter(value => value !== undefined),
  }));
}

// A summary can omit an already committed append. Keep a machine-derived
// receipt alongside it, without copying file bodies into the summary.
function writingHistory(messages: ModelMessage[]) {
  const operations = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || typeof message.content === 'string') continue;
    for (const call of message.content) {
      if (call.type !== 'tool-call' || !['writeFile', 'editFile'].includes(call.toolName)) continue;
      const input = call.input;
      if (!input || typeof input !== 'object' || !('path' in input) || typeof input.path !== 'string') continue;
      const mode = call.toolName === 'editFile' ? 'edit' : 'mode' in input ? input.mode : 'create';
      operations.push([input.path, mode]);
    }
  }
  return operations;
}

export function createCompactor({ limits, model, signal, onEvent, archive, promptFile, contextBytes = 65536 }: Options) {
  if (!Number.isSafeInteger(contextBytes) || contextBytes < 0) {
    throw new Error('HARNESS_CONTEXT_BYTES 必须为非负安全整数，0 表示关闭');
  }
  if (contextBytes === 0) return undefined;

  return async ({ messages, reactive = false, high = contextBytes, low = Math.floor(high * 55 / 85) }: {
    messages: ModelMessage[]; reactive?: boolean; high?: number; low?: number;
  }) => {
    const initial = bytes(messages);
    if (!reactive && initial <= high) return;
    const target = reactive ? Math.floor(initial / 2) : low;

    const unique = deduplicate(messages);
    const uniqueSize = bytes(unique);
    if (uniqueSize <= target) return checked(unique, messages, archive);

    // 按用户轮次切掉中间旧对话，保留首轮与最近两轮，工具调用和结果不拆开。
    const starts = unique.flatMap((message, index) =>
      message.role === 'user' && !contextKind(message) && !isSummaryMessage(message) ? [index] : []);
    let cropped = unique;
    if (starts.length > 3) {
      let firstKept = 1;
      let remaining = uniqueSize;
      while (remaining > target && firstKept < starts.length - 2) {
        const removed = unique.slice(starts[firstKept], starts[firstKept + 1]);
        remaining -= bytes(removed) - 1;
        firstKept++;
      }
      cropped = [...unique.slice(0, starts[1]), ...unique.slice(starts[firstKept])];
      const memory = unique.findLast(message => contextKind(message) === 'memory');
      if (memory && !cropped.includes(memory)) cropped.push(memory);
      if (bytes(cropped) <= target) return checked(cropped, messages, archive);
    }
    const trimmed = shortenOldResults(cropped, reactive);
    const size = bytes(trimmed);
    // Only pay for a summary when local compression cannot get below the trigger.
    if (size <= (reactive ? target : high)) return checked(trimmed, messages, archive);

    const groups = groupMessageExchanges(trimmed);
    const latest = groups.findLast(group => group.messages.some(message => !contextKind(message)));
    const older: ModelMessage[] = [];
    const keep: ModelMessage[] = [];
    let insertAt = -1;
    for (const group of groups) {
      const pinned = group.messages.some(message => message.role === 'tool' &&
        message.content.some(part => part.type === 'tool-result' &&
          (part.toolName === 'loadSkill' || part.toolName === 'todoWrite')));
      const canFold = group.kind === 'tool-exchange' || group.messages.some(isSummaryMessage);
      if (group === latest || pinned || !canFold) {
        keep.push(...group.messages);
      } else {
        if (insertAt === -1) insertAt = keep.length;
        older.push(...group.messages);
      }
    }
    if (!older.some(m => m.role === 'tool') || (!reactive && bytes(keep) >= high)) {
      return checked(trimmed, messages, archive);
    }

    const { system, prompt, summaryLabel } = assemblePrompt({
      role: 'summary', task: JSON.stringify(summaryInput(older)), promptFile,
    });
    limits?.beforeRequest(typeof model === 'string' ? model : model.modelId);
    const result = await generateText({
      model: onEvent || limits ? guarded(model, { onEvent, signal, limits }, { compacted: false }) : model,
      abortSignal: signal, maxRetries: 0, system, prompt,
    });
    if (result.finishReason !== 'stop' || !result.text.trim()) {
      throw new Error('上下文摘要未完成 · ' + result.finishReason);
    }
    const summary = createSummaryMessage(summaryLabel + '\n' + result.text.trim());
    keep.splice(insertAt, 0, summary);
    const writes = writingHistory(older);
    if (writes.length) keep.splice(insertAt + 1, 0, contextMessage('notice',
      '已尝试的写入，先回读现场，禁止直接重复追加。' + JSON.stringify(writes)));
    const finalSize = bytes(keep);
    if (finalSize >= size) {
      return checked(trimmed, messages, archive);
    }
    return checked(keep, messages, archive);
  };
}
