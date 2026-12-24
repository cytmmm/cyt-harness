import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createTools, dispatchTool, getAllBaseTools, runCommand } from '../dist/tools.js';
import { assemblePrompt } from '../dist/prompt.js';

const require = createRequire(import.meta.url);
const name = 'desktopControl';
const prompt = () => assemblePrompt({ role: 'parent', task: '查看窗口', activeTools: [name] }).system;

test('默认不加载桌面代码，白名单和直接命令不能启用插件', async t => {
  const previous = process.env.HARNESS_PLUGINS;
  t.after(() => {
    if (previous === undefined) delete process.env.HARNESS_PLUGINS;
    else process.env.HARNESS_PLUGINS = previous;
  });
  delete process.env.HARNESS_PLUGINS;
  assert.equal(getAllBaseTools().some(tool => tool.name === name), false);
  assert.equal(createTools({ allowedTools: [name] })[name], undefined);
  assert.throws(() => dispatchTool(name, { action: 'status' }, { allowedTools: [name] }), /未知工具/);
  assert.throws(() => runCommand('/desktop status'), /未知命令/);
  assert.doesNotMatch(prompt(), /desktopControl/);
  const menu = await import('../dist/tui/commands.js?off');
  assert.ok(!menu.commands.includes('/desktop'));
  assert.deepEqual(menu.subcommands('/permissions des', {}), []);
  assert.equal(require.cache[require.resolve('../dist/plugins/desktop.js')], undefined);

  process.env.HARNESS_PLUGINS = '../desktop';
  assert.throws(() => getAllBaseTools(), /未知 HARNESS_PLUGINS/);
  process.env.HARNESS_PLUGINS = 'desktop, desktop';
  assert.equal(getAllBaseTools().filter(tool => tool.name === name).length, 1);
  const enabled = await import('../dist/tui/commands.js?on');
  assert.equal(enabled.commands.includes('/desktop'), process.platform === 'darwin');
  assert.equal(!!createTools()[name], process.platform === 'darwin');
  assert.equal(prompt().includes(name), process.platform === 'darwin');
  assert.throws(() => runCommand('/desktop list', ['readFile']), /没有执行权限/);
  assert.throws(() => runCommand('/desktop list', undefined, undefined, { approve: () => false }), /拒绝执行/);
  delete process.env.HARNESS_PLUGINS;
  assert.throws(() => dispatchTool(name, { action: 'status' }), /未知工具/);
  assert.doesNotMatch(prompt(), /desktopControl/);
});
