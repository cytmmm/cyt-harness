import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { buildTool } from './buildTool.js';
import { runDraft } from '../desktop/draft.js';
import { parseCommandLine } from './commandLine.js';

const schema = z.strictObject({
  action: z.enum(['status', 'list', 'open', 'inspect', 'click', 'setText', 'draft', 'watch', 'unwatch']),
  app: z.string().trim().min(1).regex(/^[^/\\:\x00-\x1f]+$/, '请使用应用名称或 Bundle ID').optional(),
  recipient: z.string().trim().min(1).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u).optional(),
  target: z.string().regex(/^[a-f0-9]{20}$/, '请使用 inspect 返回的 target').optional(),
  text: z.string().min(1).optional(),
});

const run = promisify(execFile);
const native = (file: string) => fileURLToPath(new URL('../../src/desktop/' + file, import.meta.url));

export const desktopControl = buildTool({
  name: 'desktopControl',
  description: 'macOS 桌面。status 查辅助功能权限，list 列出运行应用。open 打开或激活 app，inspect 查看首个窗口。click 或 setText 必须使用该 app 的 inspect 结果中支持此操作的 target。setText 用 text 替换输入框全部文字。微信草稿用 draft，app 固定为 com.tencent.xinWeChat，recipient 须为当前会话完整标题，text 为单行草稿。本机识别后填写并核实，不发送。watch 持续监听该微信会话的新增可见文字，仅在本机交互终端提示。unwatch 停止。',
  schema,
  validate({ action, app, target, text, recipient }) {
    if (action === 'watch' || action === 'unwatch') {
      if (text !== undefined || target !== undefined || (action === 'watch'
        ? app !== 'com.tencent.xinWeChat' || !recipient : app !== undefined || recipient !== undefined)) {
        throw new Error('watch 需要微信和会话名，unwatch 不接受参数');
      }
      return;
    }
    if (action === 'draft') {
      if (app !== 'com.tencent.xinWeChat' || !recipient || target !== undefined) throw new Error('draft 需要微信和会话名称，不接受控件标识');
      if (!text?.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) throw new Error('请提供单行草稿，不含控制字符');
      return;
    }
    if (recipient !== undefined) throw new Error('仅 draft 使用 recipient');
    if ((action !== 'status' && action !== 'list') !== !!app) throw new Error('仅 open、inspect、click、setText 需要 app');
    if ((action === 'click' || action === 'setText') !== !!target) throw new Error('仅 click、setText 需要 target');
    if ((action === 'setText') !== (text !== undefined)) throw new Error('仅 setText 需要 text');
  },
  async execute(input, { signal, runtime, desktopProgress }) {
    if (process.platform !== 'darwin') throw new Error('桌面控制目前支持 macOS');
    signal?.throwIfAborted();
    const script = native(['draft', 'watch'].includes(input.action) ? 'wechat.swift' : 'macos.swift');
    const args = ['-module-cache-path', join(tmpdir(), 'cyt-swift-modules'), script];
    const env = { PATH: '/usr/bin:/bin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
    if (input.action === 'draft') return runDraft(args, env, input, signal, desktopProgress);
    if (input.action === 'watch' || input.action === 'unwatch') {
      if (!runtime) throw new Error('请在交互终端中管理微信监听');
      const status = input.action === 'watch' ? await runtime.wechat.start(input.recipient!, args, env, signal)
        : runtime.wechat.stop();
      return { status };
    }
    const task = run('/usr/bin/swift', args, { encoding: 'utf8', signal, env });
    // Neither shell syntax nor command-line arguments carry the user's text.
    const send = new Promise<void>((resolve, reject) => {
      const stdin = task.child.stdin;
      if (!stdin) return reject(new Error('无法打开桌面操作输入流'));
      stdin.once('error', reject);
      stdin.end(JSON.stringify(input), resolve);
    });
    const [{ stdout }] = await Promise.all([task, send]).catch(error => {
      signal?.throwIfAborted();
      if (typeof error.stderr === 'string' && error.stderr.trim()) throw new Error(error.stderr.trim(), { cause: error });
      throw error;
    });
    const result = JSON.parse(stdout) as Record<string, unknown>;
    if (input.action === 'status' && runtime) result.wechat = runtime.wechat.status();
    return result;
  },
});

export function parseDesktopCommand(line: string) {
  if (!line.trim()) return { action: 'status' };
  const { command: action, args } = parseCommandLine(line);
  if (action === 'watch') {
    if (args.length !== 1) throw new Error('用法 /desktop watch "微信会话名"');
    return { action, app: 'com.tencent.xinWeChat', recipient: args[0] };
  }
  if (action === 'draft') {
    if (args.length !== 2) throw new Error('用法 /desktop draft "微信会话名" "单行草稿"');
    return { action, app: 'com.tencent.xinWeChat', recipient: args[0], text: args[1] };
  }
  const [app, target, text] = args;
  if (args.length > 3) throw new Error('包含空格的应用名和文本请使用双引号');
  return { action, app, target, text };
}
