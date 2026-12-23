import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Profile, dispatchTool, getAllBaseTools, runCommand } from '../dist/index.js';
import { runHooks } from '../dist/hooks/registry.js';

const desktop = getAllBaseTools().find(tool => tool.name === 'desktopControl');
const app = 'com.apple.TextEdit';
const target = '0123456789abcdefabcd';

test('始终允许跨进程配置复用，隔离应用和项目，尊重强制询问并支持撤销', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cyt-desktop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const other = join(root, 'other');
  mkdirSync(other);
  const profile = new Profile(root, home);
  const check = (input, ctx = {}) => runHooks('beforeToolUse', {
    tool: desktop, input, context: { profile, ...ctx },
  });
  await check({ action: 'open', app }, { approve: request => {
    request.always.save();
    return true;
  } });
  const click = { action: 'click', app, target };
  await check(click, { profile: new Profile(root, home) });
  await check({ action: 'inspect', app });
  assert.throws(() => check({ ...click, app: 'com.apple.calculator' }), /需要用户确认/);
  assert.throws(() => check({ action: 'list' }), /需要用户确认/);
  assert.throws(() => check(click, { profile: new Profile(other, home) }), /需要用户确认/);
  assert.throws(() => check(click, { permission: () => 'ask' }), /需要用户确认/);
  assert.throws(() => check(click, { allowedTools: [] }), /没有执行权限/);
  assert.throws(() => check(click, { permission: () => 'deny' }), /没有执行权限/);
  profile.resetDesktopGrants();
  assert.throws(() => check(click), /需要用户确认/);
});

test('桌面操作逐次授权，Trusted 也不能静默点击或读取窗口', async () => {
  for (const input of [
    { action: 'list' }, { action: 'open', app }, { action: 'inspect', app },
    { action: 'click', app, target }, { action: 'setText', app, target, text: '示例' },
  ]) {
    const ctx = { commandMode: 'trusted', permission: () => 'allow' };
    assert.throws(() => desktop.execute(input, ctx), /需要用户确认/);
    await assert.rejects(desktop.execute(input, { ...ctx, approve: async request => {
      assert.deepEqual(request.input, input);
      assert.equal(request.grantKey, undefined);
      return false;
    } }), /拒绝执行/);
  }
  assert.throws(() => dispatchTool('desktopControl', { action: 'status' }, { allowedTools: [] }), /没有执行权限/);
});

test('桌面命令保留空格和中文并在审批时锁定参数', () => {
  const line = '/desktop setText "Text Edit" ' + target + ' "你好 CYT"';
  assert.throws(() => runCommand(line, undefined, undefined, {
    approve({ input }) {
      assert.deepEqual(input, { action: 'setText', app: 'Text Edit', target, text: '你好 CYT' });
      assert.throws(() => { input.text = '修改'; }, TypeError);
      return false;
    },
  }), /拒绝执行/);
});

test('拒绝路径、无目标点击、错误动作和无文字写入', () => {
  for (const input of [
    { action: 'open', app: '/tmp/App.app' }, { action: 'click', app },
    { action: 'click', app, target: '1' }, { action: 'setText', app, target },
    { action: 'open', app, text: 'extra' }, { action: 'runScript', app },
  ]) assert.throws(() => desktop.validate(input));
});

test('取消时不启动原生桌面操作', { skip: process.platform !== 'darwin' }, async () => {
  await assert.rejects(runCommand('/desktop list', undefined, undefined, {
    approve: () => true, signal: AbortSignal.abort(),
  }), { name: 'AbortError' });
});

test('微信草稿需要单行文字和明确会话，原有应用授权不涵盖窗口截图', () => {
  const wechat = 'com.tencent.xinWeChat';
  const input = { action: 'draft', app: wechat, recipient: '文件传输助手', text: '早上好' };
  assert.deepEqual(desktop.validate(input), input);
  for (const changes of [{ app }, { recipient: '' }, { target }, { text: '早上好\n' }, { text: '  ' }]) {
    assert.throws(() => desktop.validate({ ...input, ...changes }));
  }
  assert.throws(() => runCommand('/desktop draft "文件传输助手" "早上好"', undefined, undefined, {
    profile: { desktopGrants: () => [wechat] },
    approve(request) {
      assert.deepEqual(request.input, input);
      assert.equal(request.always, undefined);
      assert.match(request.reason, /截取微信窗口/);
      return false;
    },
  }), /拒绝执行/);
});

test('本地 Vision 核验中文聊天标题、侧栏误匹配和 Retina 草稿区域', { skip: process.platform !== 'darwin' }, async () => {
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const source = readFileSync('src/desktop/wechat.swift', 'utf8').split('// Desktop entry point')[0];
  const check = readFileSync('test-support/wechat-layout.swift', 'utf8');
  const result = execFileSync('/usr/bin/swift', ['-module-cache-path', join(tmpdir(), 'cyt-swift-modules'), '-'], {
    input: source + check, encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024,
  });
  assert.equal(result.trim(), 'verified');
});

test('微信监听独立确认，应用授权不允许自动启动，停止时不要求重新授权', async () => {
  const app = 'com.tencent.xinWeChat';
  const input = { action: 'watch', app, recipient: '团队 群' };
  assert.deepEqual(desktop.validate(input), input);
  assert.throws(() => desktop.validate({ ...input, text: '不应发送' }));
  assert.throws(() => desktop.validate({ action: 'watch', app }));
  assert.throws(() => runCommand('/desktop watch "团队 群"', undefined, undefined, {
    profile: { desktopGrants: () => [app] },
    approve(request) {
      assert.deepEqual(request.input, input);
      assert.equal(request.always, undefined);
      return false;
    },
  }), /拒绝执行/);
  await runHooks('beforeToolUse', { tool: desktop, input: { action: 'unwatch' }, context: {} });
});

test('草稿助手卡住时终止进程并报告最后阶段，正常退出则清除进度', { skip: process.platform !== 'darwin' }, async () => {
  const { runDraft } = await import('../dist/desktop/draft.js');
  const args = ['-module-cache-path', join(tmpdir(), 'cyt-swift-modules'), '-e'];
  const progress = [];
  const script = 'import Foundation\nlet data = FileHandle.standardInput.readDataToEndOfFile()\n' +
    'FileHandle.standardError.write(Data("CYT_STAGE 本地测试\\n".utf8))\n';
  const run = (code, timeout) => runDraft([...args, script + code], process.env, {}, undefined, stage => progress.push(stage), timeout);
  assert.deepEqual(await run('print("{}")', 45000), {});
  assert.equal(progress.at(-1), '');
  await assert.rejects(run('Thread.sleep(forTimeInterval: 15)', 2500), /微信草稿超时 · 本地测试.*未进入填写阶段/);
  const writing = 'FileHandle.standardError.write(Data("CYT_STAGE 填写草稿\\nCYT_STAGE 识别顶部会话标题\\n".utf8))\n';
  await assert.rejects(run(writing + 'Thread.sleep(forTimeInterval: 15)', 2500), /识别顶部会话标题.*避免重复填写/);
  assert.equal(progress.at(-1), '');
});
