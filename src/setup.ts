import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { APICallError, generateText } from 'ai';
import { z } from 'zod';
import { Profile, publish } from './personal/profile.js';
import { Router } from './personal/routing.js';
import { configureProject, projectSettings, yes, type Questions } from './projectSetup.js';
import { builtins } from './tui/commands.js';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const settings = z.strictObject({
  provider: z.enum(['deepseek', 'compatible']),
  model: z.string().trim().min(1).regex(/^[^\s\x00-\x1f]+$/),
  baseURL: z.string().optional(),
}).superRefine(({ provider, baseURL }, ctx) => {
  if (provider === 'deepseek' && baseURL === undefined) return;
  const url = baseURL && URL.parse(baseURL);
  if (provider !== 'compatible' || !url || !['https:', 'http:'].includes(url.protocol)
      || url.search || url.hash || url.username || url.password) {
    ctx.addIssue({ code: 'custom', message: '请提供不含凭据或查询参数的 HTTP(S) 接口根地址' });
  }
});
const file = join(process.env.CYT_HOME || join(homedir(), '.cyt'), 'model.json');

export function localHelp(command: string) {
  if (['-v', '--version', '/version'].includes(command)) return version;
  if (['-h', '--help', '/help', '/help all', '--help all'].includes(command)) {
    const quick = [
      'CYT Harness ' + version,
      'cyt                   进入项目，直接描述任务',
      'cyt "这个项目怎么启动？"   单次提问',
      'cyt /calc 1 + 2       本地试用，无需密钥',
      'cyt setup             可选设置 · 模型、连接检查与测试授权',
      'cyt init              配置模型服务',
      'cyt doctor            检查本地配置',
      'cyt resume 继续       接续上次任务',
      '交互时输入 / 搜索命令，/help 查看操作，/help all 查看全部命令。',
    ];
    if (command.endsWith(' all')) quick.push('cyt doctor --connect 会发起一次可能计费的检查。',
      'cyt --version 查看版本', ...builtins.map(item => item.value + '  ' + item.label));
    return quick.join('\n');
  }
}

async function terminal<T>(run: (io: Questions) => Promise<T>) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const controller = new AbortController();
  rl.once('close', () => controller.abort());
  rl.once('SIGINT', () => rl.close());
  try {
    return await run({ ask: message => rl.question(message, { signal: controller.signal }), write: console.log });
  } finally {
    rl.close();
  }
}

export async function init(args: string[], io?: Questions): Promise<string> {
  let [provider, model, baseURL] = args;
  if (!args.length && !io && process.stdin.isTTY) return terminal<string>(questions => init([], questions));
  if (!args.length && io) {
    provider = (await io.ask('模型服务 deepseek / compatible [deepseek] ')).trim() || 'deepseek';
    model = (await io.ask(provider === 'deepseek' ? '模型名称 [deepseek-flash] ' : '模型名称 ')).trim();
    if (provider === 'compatible') baseURL = (await io.ask('接口根地址 ')).trim();
  }
  provider ??= 'deepseek';
  if (provider === 'deepseek' && !model) model = 'deepseek-flash';
  const result = settings.safeParse({ provider, model, baseURL });
  if (!result.success || args.length > 3) {
    throw new Error('用法 cyt init deepseek [模型] 或 cyt init compatible 模型 接口根地址。地址请使用无凭据的 HTTP(S) URL。');
  }
  const profile = new Profile(process.cwd());
  profile.folder('personal', true);
  publish(file, result.data);
  const key = provider === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'AI_API_KEY（按服务要求）';
  return '模型设置已保存到 ' + file + '。请在环境变量中设置 ' + key + '，然后运行 cyt doctor。';
}

export function loadSettings() {
  const env = process.env;
  if (env.AI_PROVIDER || env.AI_BASE_URL || !existsSync(file)) return;
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error('模型配置格式错误，请运行 cyt init 重新配置');
  }
  const config = settings.safeParse(saved);
  if (!config.success) throw new Error('模型配置无效，请运行 cyt init 重新配置');
  env.AI_PROVIDER = config.data.provider;
  env.AI_MODEL ||= config.data.model;
  if (config.data.baseURL) env.AI_BASE_URL = config.data.baseURL;
}

function localRoute(router: Router) {
  const route = router.choose('');
  const key = route.config.keyEnv;
  if (route.config.baseURL && key && key !== 'AI_API_KEY' && !process.env[key]) {
    throw new Error('请设置环境变量 ' + key);
  }
  return route;
}

export function startupModel(router: Router) {
  try {
    return { model: localRoute(router).model.modelId };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { model: '模型待配置', issue: error.message };
  }
}

export async function doctor(profile: Profile, router: Router, args: string[] = [], signal?: AbortSignal) {
  if (args.length && (args.length !== 1 || args[0] !== '--connect')) throw new Error('用法 cyt doctor [--connect]');
  const route = localRoute(router);
  let status = '本地配置检查通过。未发起模型请求。运行 cyt doctor --connect 检查连通性，可能计费。';
  if (args.length) {
    const timeout = AbortSignal.timeout(15_000);
    try {
      const result = await generateText({
        model: route.model, prompt: 'Reply with OK.', maxOutputTokens: 16, maxRetries: 0,
        abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!result.text.trim()) throw new Error('empty');
    } catch (error) {
      signal?.throwIfAborted();
      const reason = timeout.aborted ? '请求超时' :
        APICallError.isInstance(error) && error.statusCode ? 'HTTP ' + error.statusCode :
        error instanceof Error && error.message === 'empty' ? '模型未返回文本' : '请求失败或响应无效';
      throw new Error('模型连接检查失败 · ' + reason + '。请检查服务地址、模型名、密钥和网络。');
    }
    status = '模型连接检查通过，已收到文本响应。';
  }
  return ['CYT ' + version + ' · Node.js ' + process.version, '工作区 ' + profile.root,
    '当前模型 ' + route.model.modelId + ' · ' + (route.config.baseURL ? new URL(route.config.baseURL).origin : 'DeepSeek'),
    status,
    '自动保存 ' + (process.env.HARNESS_AUTOSAVE === '0' ? '关闭' : '开启') + ' · 项目数据 ' + profile.project].join('\n');
}

export async function onboarding(profile: Profile, router: Router, permissions: Parameters<typeof configureProject>[1]) {
  if (router.mode === 'private' || router.custom === 'private') throw new Error('私密模式下不提供项目设置');
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互终端运行 cyt setup');
  const saved = projectSettings(profile);
  return terminal(async io => {
    io.write('CYT 设置 · 回车跳过可选项。密钥请通过环境变量提供。');
    const env = process.env;
    if (!env.AI_PROVIDER && !env.AI_BASE_URL && !env.DEEPSEEK_API_KEY && !env.CYT_MODELS &&
        yes(await io.ask('现在配置模型服务？[y/N] '))) {
      io.write(await init([], io));
      loadSettings();
      router = new Router(profile);
    }
    try {
      io.write(await doctor(profile, router));
      if (yes(await io.ask('发送一次固定短提示验证连接？可能计费，不发送项目内容 [y/N] '))) {
        io.write(await doctor(profile, router, ['--connect']));
      }
    } catch (error) {
      if (!(error instanceof Error) || error.name === 'AbortError') throw error;
      io.write('模型尚未通过检查 · ' + error.message);
    }
    if (saved?.commands.length && !yes(await io.ask('已保存本项目的测试授权，重新选择并替换？[y/N] '))) {
      return '保留原有授权。运行 cyt 开始使用。';
    }
    await configureProject(profile, permissions, io);
    return '运行 cyt 开始使用。';
  });
}
