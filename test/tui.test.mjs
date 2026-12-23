import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { createElement } from 'react';
import { render, renderToString } from 'ink';
import stringWidth from 'string-width';
import { Editor, Picker, useEditorInput } from '../dist/tui/editor.js';
import { builtins, matchOptions, subcommands } from '../dist/tui/commands.js';
import { Welcome, Status } from '../dist/tui/chrome.js';
import { clean } from '../dist/tui/display.js';

test('Ink 接收真实按键序列，区分退格、向前删除和批量输入', async t => {
  const editor = new Editor();
  function Input() {
    useEditorInput((input, key) => editor.edit(input, key));
    return null;
  }
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true, ref() {}, unref() {}, setRawMode() {},
  });
  const app = render(createElement(Input), { stdin, stdout: new PassThrough(), patchConsole: false });
  t.after(() => app.unmount());
  await setImmediate();
  async function press(sequence, value, cursor) {
    stdin.write(sequence);
    await setImmediate();
    assert.deepEqual([editor.value, editor.cursor], [value, cursor], JSON.stringify(sequence));
  }
  await press('cf', 'cf', 2);
  await press('\x7f', 'c', 1);
  await press('\x1b[3~', 'c', 1);
  await press('中👩‍💻文', 'c中👩‍💻文', 4);
  await press('\x1b[D', 'c中👩‍💻文', 3);
  await press('\x7f', 'c中文', 2);
  await press('\x1b[3~', 'c中', 2);
  await press('\x08', 'c', 1);
  await press('文a\x7f字\b', 'c文', 2);
  await press('\x7f\x7f\x7f', '', 0);
  await press('\x7f', '', 0);
  await press('ab', 'ab', 2);
  await press('\x1b[127;1:2u', 'a', 1);
  await press('\x1b[127;1:3u', 'a', 1);
});

test('命令按中文用途搜索，优先完整匹配，模型选项来自配置', () => {
  assert.equal(matchOptions(builtins, '计算')[0].value, '/calc');
  assert.equal(matchOptions(builtins, 'skill')[0].value, '/skill');
  assert.equal(matchOptions(builtins, 'ckpt')[0].value, '/checkpoint');
  assert.ok(matchOptions(builtins, '写入未知指令').length === 0);
  const models = subcommands('/model ', { default: 'local', fast: 'v1' });
  assert.deepEqual(models.map(item => item.value), ['/model auto', '/model custom default', '/model custom fast']);
});

test('路径插入保留光标两边的中文和组合字符，历史排除个人档案', () => {
  const editor = new Editor();
  editor.set('请读 @a📂');
  editor.edit('', { leftArrow: true });
  editor.replaceLeft(2, '@"src/文件.ts" ');
  assert.equal(editor.submit(), '请读 @"src/文件.ts" 📂');
  editor.set('/profile import private-marker');
  editor.submit();
  assert.deepEqual(editor.search('private'), []);
  assert.equal(editor.search('文件').length, 1);
});

test('窄屏和宽屏都能看到所选命令、工作区与状态', () => {
  for (const cols of [36, 60, 80, 120]) {
    const props = { cols, model: 'deepseek-flash', mode: 'auto' };
    const frame = (component, values) => clean(renderToString(createElement(component, { ...props, ...values }), { columns: cols }));
    const header = frame(Welcome, { rows: 24, path: '/home/work/测试' });
    const status = frame(Status, { tokens: 35, cache: { input: 20, cached: 15 }, bytes: 1024, budget: 2048, hint: '任务' });
    const palette = frame(Picker, { options: builtins, selected: 5, title: '命令', height: 4 });
    assert.match(header, /测试/);
    assert.match(status, /50%/);
    if (cols >= 80) assert.match(status, /缓存 75.0%/);
    assert.match(palette, /❯ .*checkpoint/);
    for (const line of [header, status, palette].join('\n').split('\n')) assert.ok(stringWidth(line) <= cols);
  }
});
