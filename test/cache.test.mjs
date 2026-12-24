import assert from 'node:assert/strict';
import test from '../test-support/case.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ask, createSession, dispatchTool, Profile, Router } from '../dist/index.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

test('切换记忆和触发待办提醒时逐轮保留请求前缀，相同召回只追加一次', async t => {
  const workspace = temporaryWorkspace(t);
  for (const title of ['部署约定', '发布流程']) {
    dispatchTool('memoryWrite', { title, content: title.repeat(10) }, { workspace });
  }
  const { model, requests } = await fixture(t, Array(6).fill({ content: '完成' }));
  const session = createSession();
  const events = [];
  const options = { model, workspace, session, allowedTools: ['memorySearch', 'memoryRead', 'todoWrite'],
    onEvent: event => events.push(event) };
  for (const query of ['部署约定', '发布流程', '发布流程', '部署约定', '发布流程', '发布流程']) {
    await ask(query, options);
  }
  for (const [i, previous] of requests.slice(0, -1).entries()) {
    assert.deepEqual(requests[i + 1].messages.slice(0, previous.messages.length), previous.messages);
    assert.deepEqual(requests[i + 1].tools, previous.tools);
  }
  const messages = requests.at(-1).messages;
  assert.equal(messages.filter(m => m.content.startsWith('记忆参考数据')).length, 4);
  assert.equal(messages.filter(m => m.content.includes('连续三轮')).length, 1);
  const traces = events.filter(e => e.type === 'cacheTrace');
  assert.equal(traces.length, 6);
  assert.equal(new Set(traces.map(e => e.systemHash + e.toolsHash)).size, 1);
});

test('缓存折扣影响实际预算，零命中与未报告分开，截断仍计量', async t => {
  const usage = { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 90 } };
  const { model } = await fixture(t, [
    { content: '中断', finish: 'length', usage },
    { ...toolRequest('calculate', { left: 2, operator: '+', right: 1 }),
      usage: { ...usage, prompt_tokens_details: { cached_tokens: 0 } } },
    { content: '3', usage: { prompt_tokens: 100, completion_tokens: 5 } },
  ]);
  const events = [];
  const answer = await ask('计算', { model, allowedTools: ['calculate'], workspace: temporaryWorkspace(t), maxCostCny: 0.00015,
    pricePerMillion: () => ({ input: 1, cachedInput: 0.1, output: 2 }),
    onEvent: event => events.push(event) });
  assert.equal(answer, '3');
  assert.deepEqual(events.filter(e => e.type === 'usage').map(e => e.cached), [90, 0, undefined]);
});

test('命令行统计按输入加权，兼容旧统计，日志只存用量和诊断字段', async t => {
  const workspace = temporaryWorkspace(t);
  const home = temporaryWorkspace(t);
  const { requests, baseURL } = await fixture(t, [
    { ...toolRequest('calculate', { left: 2, operator: '+', right: 1 }),
      usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } } },
    { content: '3', usage: { prompt_tokens: 900, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 800 } } },
  ]);
  const profile = new Profile(workspace, home);
  const router = new Router(profile, {});
  router.record({ name: 'default', category: 'default', ok: true, ms: 1, cost: 0, tokens: 10 });
  const config = { model: 'cli-test', baseURL, input: 1, cachedInput: 0.1, output: 2 };
  const env = { ...process.env, HARNESS_WORKSPACE: workspace, CYT_HOME: home, CYT_MODE: 'auto',
    HARNESS_ALLOWED_TOOLS: 'calculate', CYT_MODELS: JSON.stringify({ default: config }) };
  const cli = input => promisify(execFile)(process.execPath, ['dist/cli.js', input], { env, timeout: 60000 });
  assert.equal((await cli('计算 2+1 test-private-marker')).stdout.trim(), '3');
  assert.equal(requests.length, 2);
  const row = router.rows().at(-1);
  assert.equal(row.tokens, 1010);
  assert.ok(Math.abs(row.cost - 0.0003) < 1e-12);
  assert.doesNotMatch(JSON.stringify(row), /test-private-marker/);
  assert.match((await cli('/stats')).stdout, /缓存 80.0%.*命中 800.*未命中 200.*部分请求有统计/);
});

test('配置模型窗口时，超出触发线后只裁剪足够的旧轮次，保留最新用户问题', async t => {
  const { model, requests } = await fixture(t, [{ content: '好' }, { content: '完成' }]);
  const session = createSession();
  for (let i = 0; i < 7; i++) {
    session.messages.push({ role: 'user', content: '问题' + i }, { role: 'assistant', content: 'X'.repeat(900) });
  }
  const events = [];
  const options = { model, session, workspace: temporaryWorkspace(t), contextTokens: 10500,
    allowedTools: [], onEvent: event => events.push(event) };
  await ask('最新问题', options);
  await ask('继续', options);
  const history = requests[0].messages;
  assert.ok(history.some(m => m.content === '问题0'));
  assert.ok(!history.some(m => m.content === '问题1'));
  assert.equal(history.at(-1).content, '最新问题');
  assert.deepEqual(requests[1].messages.slice(0, history.length), history);
  assert.deepEqual(events.filter(e => e.type === 'cacheTrace').map(e => e.compacted), [true, false]);
});
