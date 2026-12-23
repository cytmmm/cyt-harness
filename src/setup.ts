import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { Profile, publish } from './personal/profile.js';
import { Router } from './personal/routing.js';
import { builtins, common } from './tui/commands.js';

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
    return ['CYT Harness ' + version, 'cyt [问题]    cyt init    cyt doctor    cyt resume 继续指令    cyt --version',
      '运行 cyt 进入交互模式。输入 / 浏览命令，使用 /resume auto 恢复上次进度。',
      '也可以直接说「继续上次任务」「刚才为什么失败」「刚才改了什么」「撤销刚才的修改」。',
      '输入 / 后可按用途搜索，/help all 查看全部命令。', ...(command.endsWith(' all') ? builtins : common).map(item => item.value + '  ' + item.label)].join('\n');
  }
}

export async function init(args: string[]) {
  let [provider, model, baseURL] = args;
  if (!args.length && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      provider = (await rl.question('模型服务 deepseek / compatible [deepseek] ')).trim() || 'deepseek';
      model = (await rl.question(provider === 'deepseek' ? '模型名称 [deepseek-flash] ' : '模型名称 ')).trim();
      if (provider === 'compatible') baseURL = (await rl.question('接口根地址 ')).trim();
    } finally {
      rl.close();
    }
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

export function doctor(profile: Profile, router: Router) {
  const route = router.choose('');
  const key = route.config.keyEnv;
  if (route.config.baseURL && key && key !== 'AI_API_KEY' && !process.env[key]) {
    throw new Error('请设置环境变量 ' + key);
  }
  return ['CYT ' + version + ' · Node.js ' + process.version, '工作区 ' + profile.root,
    '当前模型 ' + route.model.modelId + ' · ' + (route.config.baseURL ? new URL(route.config.baseURL).origin : 'DeepSeek'),
    '本地配置检查通过。未发起模型请求，接口鉴权与可用性请用实际提问验证。',
    '自动保存 ' + (process.env.HARNESS_AUTOSAVE === '0' ? '关闭' : '开启') + ' · 项目数据 ' + profile.project].join('\n');
}
