import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Profile, dispatchTool, getAllBaseTools, runCommand } from '../dist/index.js';
import { runHooks } from '../dist/hooks/registry.js';

process.env.HARNESS_PLUGINS = 'desktop';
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

test('不支持的桌面命令在申请授权前返回可用操作', () => {
  assert.throws(() => runCommand('/desktop unsupported', undefined, undefined, {
    approve: () => assert.fail('无效操作不应申请授权'),
  }), /不支持的桌面操作.*inspect.*setText/);
});
