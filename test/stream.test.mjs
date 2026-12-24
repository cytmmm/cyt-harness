import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'ink';
import { ask, configuredModel } from '../dist/index.js';
import { temporaryWorkspace } from '../test-support/fixture.mjs';
import { Editor } from '../dist/tui/editor.js';
import { Approval, Markdown, clean } from '../dist/tui/display.js';

function streaming(chunks, requests) {
  return configuredModel({ AI_BASE_URL: 'http://localhost/v1', AI_MODEL: 'test' }, async (_, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    assert.equal(request.stream, true);
    assert.equal(request.stream_options.include_usage, true);
    const response = chunks.shift();
    assert.ok(response);
    const parts = response.map(([delta, finish_reason = null]) => ({
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason && { usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } }),
    }));
    return new Response(parts.map(part => 'data: ' + JSON.stringify(part) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
}

test('流式工具调用在完整结束后只执行一次，截断结果不落盘', async t => {
  const workspace = temporaryWorkspace(t);
  const events = [];
  const requests = [];
  const write = path => ({ tool_calls: [{ index: 0, id: 'write', type: 'function', function: {
    name: 'writeFile', arguments: JSON.stringify({ path, content: 'ok', mode: 'append' }),
  } }] });
  const model = streaming([
    [[write('bad.txt')], [{}, 'length']],
    [[write('good.txt')], [{}, 'tool_calls']],
    [[{ content: '已' }], [{ content: '完成' }], [{}, 'stop']],
  ], requests);
  const text = await ask('写入', { workspace, model, stream: true, onEvent: event => events.push(event) });
  assert.equal(text, '已完成');
  assert.equal(existsSync(join(workspace, 'bad.txt')), false);
  assert.equal(readFileSync(join(workspace, 'good.txt'), 'utf8'), 'ok');
  assert.deepEqual(requests.map(r => r.max_tokens), [8192, 65536, 8192]);
  assert.deepEqual(events.filter(e => e.type === 'textDelta').map(e => e.text), ['已', '完成']);
  assert.deepEqual(events.filter(e => e.type === 'toolEnd'), [{ type: 'toolEnd', id: 'write', success: true }]);
  assert.equal(events.findLast(e => e.type === 'usage').tokens, 16);
  assert.ok(events.findLast(e => e.type === 'delivery').report.verified);
  assert.deepEqual(events.filter(e => e.type === 'usage').map(e => e.cached), [undefined, undefined, undefined]);
});

test('收到首段后可中断，后续工具不执行', async t => {
  const workspace = temporaryWorkspace(t);
  const controller = new AbortController();
  const model = streaming([[[{ content: '一' }], [{ content: '二' }], [{}, 'stop']]], []);
  const seen = [];
  await assert.rejects(ask('中断', { workspace, model, stream: true, signal: controller.signal,
    onEvent(event) {
      if (event.type === 'textDelta') { seen.push(event.text); controller.abort(); }
    },
  }), /abort/i);
  assert.deepEqual(seen, ['一']);
});

test('中文和组合表情可编辑，历史向下恢复未提交内容', () => {
  const editor = new Editor();
  editor.edit('文件👨‍👩‍👧', {});
  editor.edit('', { backspace: true });
  assert.equal(editor.submit(), '文件');
  editor.edit('/cal', {});
  editor.edit('', { tab: true });
  editor.edit('', { upArrow: true });
  assert.equal(editor.value, '文件');
  editor.edit('', { downArrow: true });
  assert.equal(editor.value, '/calc ');
});

test('Markdown 与变更审批可在终端渲染，过滤外部控制序列', () => {
  const markdown = renderToString(createElement(Markdown, { value: '# 结果\n\n- **成功**\n\n~~~js\nconst x = 1;\n~~~' }));
  assert.match(clean(markdown), /结果[\s\S]*成功[\s\S]*const x = 1/);
  const decision = renderToString(createElement(Approval, { request: {
    name: 'editFile', input: { path: 'test.txt', oldText: '旧内容', newText: '新内容' },
  }, yes: false, offset: 0, size: 10 }));
  assert.match(clean(decision), /- 旧内容[\s\S]*\+ 新内容/);
  assert.equal(clean('a\x1b[2Jb'), 'ab');
});

test('DeepSeek 流式响应保留工具协议字段，仅向界面发送可见正文', async t => {
  const requests = [];
  const events = [];
  const model = configuredModel({ DEEPSEEK_API_KEY: crypto.randomUUID() }, async (_, init) => {
    requests.push(JSON.parse(init.body));
    const parts = requests.length === 1
      ? [{ reasoning_content: 'private-marker' }, { tool_calls: [{ index: 0, id: 'calc-1', type: 'function',
        function: { name: 'calculate', arguments: '{"left":84,"operator":"/","right":4}' } }] }]
      : [{ content: '答案' }, { content: '是 21' }];
    const chunks = [...parts, {}].map((delta, index) => JSON.stringify({
      id: 'sample', model: 'deepseek-flash', created: 1, object: 'chat.completion.chunk',
      usage: { prompt_tokens: 300, completion_tokens: 5, prompt_cache_hit_tokens: 256 },
      choices: [{ index: 0, delta, finish_reason: index < parts.length ? null :
        requests.length === 1 ? 'tool_calls' : 'stop' }],
    }));
    return new Response(chunks.map(chunk => 'data: ' + chunk + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const workspace = temporaryWorkspace(t);
  const answer = await ask('计算', { model, workspace, allowedTools: ['calculate'], stream: true, onEvent: event => events.push(event) });
  assert.equal(answer, '答案是 21');
  assert.equal(events.at(-1).cached, 256);
  assert.equal(events.at(-1).missed, 44);
  assert.equal(requests[1].messages.at(-2).reasoning_content, 'private-marker');
  assert.equal(requests[1].messages.at(-1).content, '21');
  assert.doesNotMatch(JSON.stringify(events), /private-marker/);
});
