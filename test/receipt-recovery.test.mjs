import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { temporaryWorkspace, toolRequest, fixture } from '../test-support/fixture.mjs';
import { ask, createSession, dispatchTool, Profile } from '../dist/index.js';
import { Delivery, formatReport, report } from '../dist/agent/acceptance.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';

const argv = ['node', '--test', 'value.test.cjs'];
const input = { command: argv[0], args: argv.slice(1) };
const goal = '运行 node --test value.test.cjs';

test('无写入也回读原始测试，测试变化立即撤销交付证据', async t => {
  const workspace = temporaryWorkspace(t);
  const file = join(workspace, argv[2]);
  writeFileSync(file, "require('node:assert').ok(true)");
  const delivery = new Delivery(goal, () => {});
  await dispatchTool('executeCommand', input, { workspace, delivery, commands: [argv] });
  delivery.verifyFiles();
  delivery.finish();
  assert.equal(delivery.snapshot().verified, true);
  writeFileSync(file, "require('node:assert').fail()");
  assert.throws(() => delivery.verifyFiles(), /测试文件已发生变化/);
  const snapshot = delivery.snapshot();
  assert.equal(snapshot.verified, false);
  assert.equal(snapshot.evidence[0].current, false);
  assert.match(snapshot.checks[0], /需重验/);
});

test('跨会话复验关联失败，旧格式恢复不新增虚构检查、不沿用通过状态', async t => {
  const workspace = temporaryWorkspace(t);
  const file = join(workspace, argv[2]);
  writeFileSync(file, "require('node:assert').fail('output-marker')");
  const delivery = new Delivery(goal, () => {});
  delivery.beginRound(3);
  await assert.rejects(dispatchTool('executeCommand', input, { workspace, delivery, commands: [argv] }), /output-marker/);
  const previous = report.parse(delivery.snapshot());
  assert.equal(previous.checkHistory[0].exitCode, 1);
  assert.match(previous.checkHistory[0].digest, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(previous), /output-marker/);
  const resumed = new Delivery(goal, () => {});
  resumed.restore(previous);
  resumed.beginRound(1);
  assert.deepEqual(resumed.pendingCommands([argv]), [argv]);
  writeFileSync(file, "require('node:assert').ok(true)");
  await dispatchTool('executeCommand', input, { workspace, delivery: resumed, commands: [argv] });
  resumed.verifyFiles();
  resumed.finish();
  const result = report.parse(resumed.snapshot());
  assert.deepEqual(result.checkHistory.map(x => [x.round, x.result]), [[3, 'failed'], [4, 'passed']]);
  assert.match(formatReport(result), /复验 #1 通过/);
  const legacy = new Delivery(goal, () => {});
  legacy.restore(report.parse({ ...result, checkHistory: [{ argv, writes: 0, passed: true }] }));
  assert.equal(legacy.snapshot().checkHistory.length, 1);
  assert.equal(legacy.snapshot().verified, false);
  assert.deepEqual(legacy.pendingCommands([argv]), [argv]);
});

test('同轮写入成功、查询被拒时仍可恢复完整工具回执，只有写入需要核对', async t => {
  const profile = new Profile(temporaryWorkspace(t), temporaryWorkspace(t));
  const checkpoints = new Checkpoints(profile);
  const session = createSession();
  const task = '创建 log.txt 文件';
  const write = toolRequest('writeFile', { path: 'log.txt', content: 'X', mode: 'create' });
  const read = toolRequest('readFile', { path: 'other.txt' });
  const { model } = await fixture(t, [{ content: null, tool_calls: [...write.tool_calls, ...read.tool_calls] }]);
  const options = { model, workspace: profile.root, session, checkpoints,
    permission: ({name}) => name === 'readFile' ? 'deny' : 'allow' };
  checkpoints.begin(task);
  await assert.rejects(ask(task, options), /权限/);
  checkpoints.finish('失败');
  const saved = checkpoints.load('auto');
  assert.equal(readFileSync(join(profile.root, 'log.txt'), 'utf8'), 'X');
  assert.deepEqual(saved.progress.pending, ['writeFile log.txt']);
  assert.ok(saved.progress.delivery.tools.includes('writeFile'));
  assert.equal(saved.messages.at(-1).role, 'tool');
  await checkpoints.restore('auto', options);
  assert.deepEqual(session.resumeDelivery.pending, ['writeFile log.txt']);
});
