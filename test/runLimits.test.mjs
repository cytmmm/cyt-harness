import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { ask as run, createSession, dispatchTool } from '../dist/index.js';

const ask = (prompt, options) => run(prompt, { allowedTools: ['calculate','writeFile'], ...options });
import { createRunLimits, runSettings } from '../dist/runLimits.js';
import { fixture, toolRequest, temporaryWorkspace } from '../test-support/fixture.mjs';

const calc = n => toolRequest('calculate', { left: n, operator: '+', right: 1 });

test('默认第 100 轮才到限，原来第 6 轮之后仍可返回完整回答', async t => {
  const limits = createRunLimits(runSettings({}));
  for (let i = 1; i < 100; i++) await limits.afterTools(i, [{ toolName: 'calculate', input: i, output: i + 1 }]);
  await assert.rejects(limits.afterTools(100, []), /已调用 100 轮/);
  const { model, requests } = await fixture(t, [...Array.from({ length: 7 }, (_, i) => calc(i)), { content: '完成' }]);
  assert.equal(await ask('连续计算', { model }), '完成');
  assert.equal(requests.length, 8);
});

test('轮数配置只接受正整数，续跑保留进度，不重放追加操作', async t => {
  for (const invalid of ['0', '1.2', '-1', '', 'bad']) {
    assert.throws(() => createRunLimits(runSettings({ HARNESS_MAX_STEPS: invalid })), /HARNESS_MAX_STEPS/);
  }
  const workspace = temporaryWorkspace(t);
  const { model, requests } = await fixture(t, [
    toolRequest('writeFile', { path: 'out.txt', mode: 'append', content: '一次' }), calc(1), { content: '完成' },
  ]);
  const session = createSession();
  const rounds = [];
  const answer = await ask('写入再计算', {
    ...runSettings({ HARNESS_MAX_STEPS: '1' }), workspace, model, session,
    onLimit: async ({ round, extra }) => {
      assert.equal(session.messages.at(-1).role, 'tool');
      assert.equal(extra, 1);
      rounds.push(round);
      return true;
    },
  });
  assert.equal(answer, '完成');
  assert.deepEqual(rounds, [1, 2]);
  assert.equal(requests[1].messages.at(-1).tool_call_id, 'writeFile-id');
  assert.equal(dispatchTool('readFile', { path: 'out.txt' }, { workspace }), '一次');
});

test('工具和结果重复时可停止，参数变化时继续', async t => {
  const { model, requests } = await fixture(t, [calc(1), calc(2), calc(2), calc(2)]);
  const pauses = [];
  await assert.rejects(ask('连续计算', { model, maxStaleSteps: 3, onLimit: event => {
    pauses.push(event.round);
    return false;
  } }), /重复/);
  assert.deepEqual(pauses, [4]);
  assert.equal(requests.length, 4);
});

test('预算累计计入截断请求和续跑，达到预算后不再调用模型', async t => {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  for (const budget of [{ maxTokens: 30 }, { maxCostCny: 0.00004, pricePerMillion: () => ({ input: 1, output: 2 }) }]) {
    const { model, requests } = await fixture(t, [{ ...calc(1), usage }, { ...calc(2), usage }]);
    await assert.rejects(ask('按预算运行', { model, ...budget, maxSteps: 1, onLimit: () => true }), /预算/);
    assert.equal(requests.length, 2);
  }
  const { model, requests } = await fixture(t, [{ usage, content: '截断', finish: 'length' }]);
  await assert.rejects(ask('生成文本', { model, maxTokens: 15 }), /预算/);
  assert.equal(requests.length, 1);
});
