import type { LanguageModelV4GenerateResult, LanguageModelV4StreamResult } from '@ai-sdk/provider';
import type { Emit } from './events.js';

// 文本即时交付，完整工具调用仍由 generateText 在结束原因检查后统一执行。
export async function collectStream(source: LanguageModelV4StreamResult, emit: Emit, signal?: AbortSignal) {
  type Result = LanguageModelV4GenerateResult;
  const content: Result['content'] = [];
  const blocks = new Map<string, Extract<Result['content'][number], { type: 'text' | 'reasoning' }>>();
  let finish: Pick<Result, 'finishReason' | 'usage' | 'providerMetadata'> | undefined;
  let response: Result['response'] = source.response;
  let warnings: Result['warnings'] = [];
  const reader = source.stream.getReader();
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value: part } = await reader.read();
      if (done) break;
      switch (part.type) {
        case 'error': throw part.error;
        case 'stream-start': warnings = part.warnings; break;
        case 'response-metadata': response = { ...response, ...part }; break;
        case 'text-start':
        case 'reasoning-start': {
          const block = { type: part.type === 'text-start' ? 'text' as const : 'reasoning' as const,
            text: '', providerMetadata: part.providerMetadata };
          blocks.set(part.id, block);
          content.push(block);
          break;
        }
        case 'text-end':
        case 'reasoning-end':
        case 'text-delta':
        case 'reasoning-delta': {
          const block = blocks.get(part.id);
          if (!block) throw new Error('流式响应缺少分段起点');
          if (part.providerMetadata) block.providerMetadata = { ...block.providerMetadata, ...part.providerMetadata };
          if ('delta' in part) {
            block.text += part.delta;
            if (part.type === 'text-delta') emit({ type: 'textDelta', text: part.delta });
          } else {
            if (part.type === 'text-end' && block.type === 'text') block.citations = part.citations;
            blocks.delete(part.id);
          }
          break;
        }
        case 'finish':
          finish = { finishReason: part.finishReason, usage: part.usage, providerMetadata: part.providerMetadata };
          break;
        case 'tool-input-start': case 'tool-input-delta': case 'tool-input-end':
        case 'ping': case 'raw': break;
        default: content.push(part);
      }
    }
  } catch (error) {
    await reader.cancel(error);
    throw error;
  } finally {
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  if (!finish || finish.finishReason.unified === 'error') throw new Error('流式响应未正常结束');
  return { ...finish, response, request: source.request, content, warnings };
}
