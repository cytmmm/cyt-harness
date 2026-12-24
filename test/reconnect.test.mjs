import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { APICallError, generateText } from 'ai';
import { ask, configuredModel } from '../dist/index.js';
import { createRecovery } from '../dist/recovery.js';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

async function endpoint(t, respond) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    respond(res, requests.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  return { requests, url, model: configuredModel({ AI_BASE_URL: url, AI_MODEL: 'reconnect' }) };
}

function reply(message) {
  return JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', ...message },
    finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] });
}

function chunk(delta, finish_reason = null) {
  return 'data: ' + JSON.stringify({ id: 'response', model: 'local', created: 1, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
}

test('写入后下轮请求断线，携带原工具结果重连且只追加一次', async t => {
  const workspace = temporaryWorkspace(t);
  const { model, requests } = await endpoint(t, (res, n) => {
    if (n === 2) return res.destroy();
    res.setHeader('content-type', 'application/json');
    res.end(reply(n === 1 ? toolRequest('writeFile', { path: 'log.txt', mode: 'append', content: 'once' })
      : { content: '完成' }));
  });
  const events = [];
  assert.equal(await ask('追加', { model, workspace, onEvent: e => events.push(e) }), '完成');
  assert.equal(readFileSync(join(workspace, 'log.txt'), 'utf8'), 'once');
  assert.equal(events.filter(e => e.type === 'toolEnd').length, 1);
  assert.ok(events.some(e => e.type === 'notice' && e.text.includes('重试')));
  assert.equal(requests.length, 3);
  assert.equal(requests[1].messages.at(-1).role, 'tool');
  assert.deepEqual(requests[2], requests[1]);
});

for (const ending of ['TCP 断开', '兼容接口缺少结束原因', 'DeepSeek 缺少结束原因']) {
  test(ending + '，丢弃断流前的工具调用和草稿', async t => {
    const workspace = temporaryWorkspace(t);
    const call = toolRequest('writeFile', { path: 'bad.txt', mode: 'append', content: 'unsafe' }).tool_calls[0];
    const { model, requests, url } = await endpoint(t, (res, n) => {
      res.setHeader('content-type', 'text/event-stream');
      if (n > 2) return res.end(chunk({ content: '恢复成功' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
      if (n === 2) {
        const good = toolRequest('writeFile', { path: 'ok.txt', mode: 'append', content: 'once' }).tool_calls[0];
        return res.end(chunk({ tool_calls: [{ index: 0, ...good }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
      }
      const partial = chunk({ content: '未完成' }) + chunk({ tool_calls: [{ index: 0, ...call }] });
      if (ending === 'TCP 断开') res.write(partial, () => res.destroy());
      else res.end(partial);
    });
    const source = ending.startsWith('DeepSeek')
      ? configuredModel({ DEEPSEEK_API_KEY: crypto.randomUUID() }, (_, init) => fetch(url, init)) : model;
    const events = [];
    assert.equal(await ask('写入', { workspace, stream: true, model: source, onEvent: e => events.push(e) }), '恢复成功');
    assert.equal(existsSync(join(workspace, 'bad.txt')), false);
    assert.equal(readFileSync(join(workspace, 'ok.txt'), 'utf8'), 'once');
    assert.equal(events.filter(e => e.type === 'toolStart').length, 1);
    assert.deepEqual(events.filter(e => e.type === 'request').map(e => e.prefix), ['', '', '']);
    assert.deepEqual(requests[0], requests[1]);
  });
}

test('断线后取消退避立即停止，不再请求模型', async t => {
  const { model, requests } = await endpoint(t, res => res.destroy());
  const controller = new AbortController();
  await assert.rejects(ask('你好', { workspace: temporaryWorkspace(t), model, signal: controller.signal,
    onEvent(event) {
      if (event.type === 'notice' && event.text.includes('重试')) controller.abort();
    },
  }), { name: 'AbortError' });
  assert.equal(requests.length, 1);
});

test('临时服务不可用后恢复，格式错误直接报错', async t => {
  const workspace = temporaryWorkspace(t);
  const { model, requests } = await fixture(t, [{ httpStatus: 503 }, { content: '已恢复' }]);
  assert.equal(await ask('提问', { model, workspace }), '已恢复');
  assert.equal(requests.length, 2);
  const malformed = await endpoint(t, res => res.end('invalid JSON'));
  await assert.rejects(ask('提问', { model: malformed.model, workspace }), e => e.statusCode === 200);
  assert.equal(malformed.requests.length, 1);
});

test('连续断线两次重试后保留原错误，不进入无限重试', async t => {
  const { model, requests } = await endpoint(t, res => res.destroy());
  await assert.rejects(ask('你好', { workspace: temporaryWorkspace(t), model }), e => APICallError.isInstance(e));
  assert.equal(requests.length, 3);
});

test('交付模型响应后的限流错误不触发整个步骤重放', async t => {
  const { model, requests } = await fixture(t, [{ content: '完成' }, { content: '不应发出' }]);
  const recover = createRecovery({ model, continuation: () => '' });
  const failure = new APICallError({ statusCode: 429, url: 'http://localhost', message: '后续服务限流', requestBodyValues: {} });
  await assert.rejects(recover([{ role: 'user', content: '请回答' }], async params => {
    await generateText({ ...params, maxRetries: 0 });
    if (requests.length === 1) throw failure;
  }), e => e === failure);
  assert.equal(requests.length, 1);
});
