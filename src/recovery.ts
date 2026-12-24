import { contextKind, contextMessage } from './context.js';
import { readUsage } from './usage.js';
import { signature, type createRunLimits } from './runLimits.js';
import { collectStream } from './stream.js';
import type { Emit } from './events.js';
import { setTimeout as wait } from 'node:timers/promises';
import { APICallError, InvalidResponseDataError, gateway, wrapLanguageModel, type LanguageModel, type ModelMessage } from 'ai';

export type RecoveryOptions = {
  model: LanguageModel;
  limits?: ReturnType<typeof createRunLimits>;
  fallbackModel?: LanguageModel;
  onEvent?: Emit;
  stream?: boolean;
  contextTokens?: number;
  signal?: AbortSignal;
  continuation: () => string;
  onCompact?: () => void;
  compact?: (input: { messages: ModelMessage[]; reactive: boolean }) =>
    Promise<{ messages: ModelMessage[] } | undefined>;
};

class Truncated extends Error {
  constructor(readonly text: string, readonly hasToolCall: boolean, readonly input?: number) {
    super('模型输出达到 token 上限');
  }
}

type RequestState = { compacted: boolean; modelError?: unknown };
class InterruptedResponse extends Error {}
const reconnectLimit = 2;
const transientCodes = new Set([
  'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT',
]);

function transientFailure(error: unknown) {
  if (error instanceof InterruptedResponse) return true;
  // 兼容接口在缺少结束标记时抛出此错误，其他响应格式错误仍需原样报告。
  if (InvalidResponseDataError.isInstance(error)) return error.message === 'Response stream ended without a finish reason.';
  // SDK 保留流式响应头的 HTTP 200，即使读取响应体时套接字已经断开。
  if (APICallError.isInstance(error) && error.statusCode !== undefined && error.statusCode >= 300) {
    return [408, 500, 502, 503, 504].includes(error.statusCode);
  }
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error)) {
    if (error.name === 'AbortError') return false;
    if ('code' in error && typeof error.code === 'string' && transientCodes.has(error.code)) return true;
    seen.add(error);
    error = error.cause;
  }
  return false;
}

// 在 SDK 解析和执行工具之前拦截被截断的响应。
export function guarded(model: LanguageModel, options: Pick<RecoveryOptions, 'limits' | 'onEvent' | 'signal' | 'stream'>, state: RequestState) {
  return wrapLanguageModel({
    model: typeof model === 'string' ? gateway(model) : model,
    middleware: {
      specificationVersion: 'v4',
      async wrapGenerate({ doGenerate, doStream, params, model: active }) {
        const id = active.modelId;
        options.onEvent?.({
          type: 'cacheTrace', model: id, compacted: state.compacted,
          systemHash: signature(params.prompt.filter(message => message.role === 'system')),
          toolsHash: signature(params.tools ?? []),
        });
        state.compacted = false;
        let result;
        try {
          result = options.stream
            ? await collectStream(await doStream(), options.onEvent ?? (() => {}), options.signal)
            : await doGenerate();
        } catch (error) {
          state.modelError = error;
          throw error;
        }
        const usage = readUsage(result.usage);
        options.onEvent?.({ type: 'usage', model: id, ...usage });
        options.limits?.record(id, usage.input, usage.output, usage.cached);
        if (result.finishReason.unified === 'interrupted') {
          state.modelError = new InterruptedResponse('模型响应中断，已丢弃未完成的输出和工具调用');
          throw state.modelError;
        }
        if (result.finishReason.unified === 'length' || result.finishReason.raw === 'max_tokens') {
          const text = result.content.map(part => part.type === 'text' ? part.text : '').join('');
          throw new Truncated(text, result.content.some(part => part.type === 'tool-call'), usage.input);
        }
        return result;
      },
    },
  });
}

type Request = { model: LanguageModel; messages: ModelMessage[]; maxOutputTokens: number };

export function createRecovery(options: RecoveryOptions) {
  const { signal, compact } = options;
  const state: RequestState = { compacted: false };
  let model = guarded(options.model, options, state);
  let switched = false;

  return async function recoverStep<T>(initial: ModelMessage[], invoke: (request: Request) => Promise<T>, changed = false, high?: number) {
    state.compacted = changed;
    // Retry the same step at most once after shrinking. Later steps may fill the window again.
    let compacted = false;
    let maxOutputTokens = 8192;
    let messages = initial;
    let retries = 0;
    let reconnects = 0;
    let overloaded = 0;
    let continuations = 0;
    let prefix = '';
    while (true) {
      signal?.throwIfAborted();
      state.modelError = undefined;
      try {
        options.limits?.beforeRequest(model.modelId);
        options.onEvent?.({ type: 'request', model: model.modelId, prefix,
          contextBytes: Buffer.byteLength(JSON.stringify(messages)), contextBudget: high });
        const result = await invoke({ model, messages, maxOutputTokens });
        return { result, messages, prefix };
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof Truncated) {
          const maxRetryTokens = options.contextTokens
            ? Math.min(65536, options.contextTokens - (error.input ?? options.contextTokens))
            : 65536;
          if (maxOutputTokens === 8192 && maxOutputTokens < maxRetryTokens) {
            maxOutputTokens = maxRetryTokens;
            continue;
          }
          if (error.hasToolCall || !error.text.trim() || continuations >= 3) {
            throw new Error('输出截断且无法安全续写，已续写 ' + continuations + ' 次', { cause: error });
          }
          if (options.contextTokens) maxOutputTokens = 8192;
          prefix += error.text;
          messages = [...messages, { role: 'assistant', content: error.text },
            contextMessage('continuation', options.continuation())];
          continuations++;
          continue;
        }

        // 同样的网络异常也可能由执行工具或回调引发，只有模型请求本身可以重放。
        if (error !== state.modelError) throw error;
        if (transientFailure(error)) {
          if (reconnects >= reconnectLimit) throw error;
          overloaded = 0;
          const delay = 500 * 2 ** reconnects + Math.floor(Math.random() * 250);
          reconnects++;
          options.onEvent?.({ type: 'notice', text: '模型请求中断，正在重试当前请求 · ' + reconnects + '/' + reconnectLimit });
          await wait(delay, undefined, { signal });
          continue;
        }
        if (!APICallError.isInstance(error)) throw error;
        const status = error.statusCode;
        const tooLong = status === 413 || (status === 400 &&
          /context_length_exceeded|prompt_too_long|maximum context length|prompt is too long/i
            .test(error.message + ' ' + (error.responseBody ?? '')));
        if (tooLong) {
          if (compacted || !compact) throw error;
          compacted = true;
          const reduced = await compact({ messages, reactive: true });
          if (!reduced || Buffer.byteLength(JSON.stringify(reduced.messages)) >= Buffer.byteLength(JSON.stringify(messages))) {
            throw new Error('上下文超限，缺少可压缩记录，已停止重试', { cause: error });
          }
          messages = reduced.messages;
          options.onCompact?.();
          state.compacted = true;
          continue;
        }

        if ((status !== 429 && status !== 529) || retries >= 10) throw error;
        overloaded = status === 529 ? overloaded + 1 : 0;
        if (overloaded === 3 && !switched && options.fallbackModel) {
          model = guarded(options.fallbackModel, options, state);
          switched = true;
        }
        const delay = Math.min(500 * 2 ** retries, 32000) + Math.floor(Math.random() * 500);
        retries++;
        await wait(delay, undefined, { signal });
      }
    }
  };
}

// 续写请求中的片段和提示只供模型接着生成。完成后以一条完整回答进入会话。
export function completedTurn(messages: ModelMessage[], prefix: string, text: string) {
  let end = messages.length;
  while (prefix && end >= 2 && contextKind(messages[end - 1]!) === 'continuation' &&
    messages[end - 2]?.role === 'assistant') {
    end -= 2;
  }
  const answer = (prefix + text).trim();
  const history = messages.slice(0, end);
  history.push({ role: 'assistant', content: answer });
  return { answer, history };
}
