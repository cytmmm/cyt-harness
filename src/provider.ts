import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
export function configuredModel(env: NodeJS.ProcessEnv = process.env, transport?: typeof fetch) {
  const baseURL = env.AI_BASE_URL?.trim();
  const model = env.AI_MODEL?.trim();
  const provider = env.AI_PROVIDER?.trim() || (baseURL ? 'compatible' : 'deepseek');
  if (provider === 'deepseek') {
    const apiKey = env.DEEPSEEK_API_KEY?.trim();
    if (!apiKey) throw new Error('请设置环境变量 DEEPSEEK_API_KEY，或运行 cyt init 配置其他服务');
    return createDeepSeek({ apiKey, fetch: transport }).chat(model || 'deepseek-flash');
  }
  if (provider !== 'compatible') {
    throw new Error('AI_PROVIDER 仅支持 deepseek 或 compatible');
  }
  if (!baseURL || !model) {
    throw new Error('请在 .env 中配置 AI_BASE_URL 和 AI_MODEL，示例见 .env.example');
  }
  const url = URL.parse(baseURL);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username ||
      url.password || url.search || url.hash) {
    throw new Error('AI_BASE_URL 应为不含凭据、查询或片段的 HTTP(S) 接口根地址');
  }
  return createOpenAICompatible({
    name: 'compatible', baseURL, includeUsage: env.HARNESS_STREAM_USAGE !== '0', apiKey: env.AI_API_KEY?.trim(), fetch: transport,
  }).chatModel(model);
}
