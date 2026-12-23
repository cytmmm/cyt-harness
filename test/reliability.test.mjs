import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { ask, createSession, dispatchTool, Profile, Router } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { capsule } from '../dist/personal/capsule.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { setup as setupCli } from '../test-support/cli.mjs';

function setup(t) {
  const profile = new Profile(temporaryWorkspace(t), temporaryWorkspace(t));
  return { workspace: profile.root, profile, session: createSession(), checkpoints: new Checkpoints(profile),
    permission: ({ name }) => name === 'writeFile' ? 'ask' : 'allow', approve: () => true };
}

test('手动检查点恢复在部分写入后中断，重启后只恢复剩余文件并保护外部改动', async t => {
  const ctx = setup(t);
  const path = name => join(ctx.workspace, name);
  const read = name => readFileSync(path(name), 'utf8');
  writeFileSync(path('first'), 'original');
  writeFileSync(path('last'), 'original');
  ctx.checkpoints.save('before', ctx);
  for (const name of ['first', 'created', 'last']) {
    await dispatchTool('writeFile', { path: name, content: 'modified', mode: name === 'created' ? 'create' : 'overwrite' }, ctx);
  }
  ctx.session.turns = 3;
  await assert.rejects(ctx.checkpoints.restore('before', {
    ...ctx, approve: request => request.input.path !== 'last',
  }, true), /拒绝/);
  assert.equal(ctx.session.turns, 3);
  assert.equal(read('first'), 'original');
  assert.equal(existsSync(path('created')), false);
  assert.equal(read('last'), 'modified');

  const restarted = new Checkpoints(ctx.profile);
  const writes = [];
  const retry = () => restarted.restore('before', { ...ctx, checkpoints: restarted, approve(request) {
    if (request.name === 'writeFile') writes.push(request.input.path);
    return true;
  } }, true);
  writeFileSync(path('last'), 'external');
  await assert.rejects(retry(), /已变更.*last/);
  assert.equal(read('last'), 'external');
  assert.deepEqual(writes, []);
  writeFileSync(path('last'), 'modified');
  await retry();
  assert.equal(ctx.session.turns, 0);
  assert.equal(read('last'), 'original');
  assert.equal(existsSync(path('created')), false);
  await retry();
  assert.deepEqual(writes, ['last']);
});

test('用量日志损坏时仍能自动选模型，保留有效记录并报告行号，追加不覆盖残行', async t => {
  const { profile } = setup(t);
  const env = { AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'local',
    CYT_MODELS: JSON.stringify({ quality: { baseURL: 'http://127.0.0.1:11434/v1', model: 'review' } }) };
  const router = new Router(profile, env);
  const path = join(profile.folder('project', true), 'usage.jsonl');
  const failed = { name: 'default', category: 'default', ok: false, ms: 1, tokens: 10, cost: null };
  const line = JSON.stringify(failed);
  const broken = [line, '{}', line, '{"name":'].join('\n');
  writeFileSync(path, broken);
  const warnings = [];
  assert.equal(router.choose('写两段', undefined, message => warnings.push(message)).name, 'quality');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /usage\.jsonl.*\/stats/);
  router.record({ ...failed, name: 'quality', ok: true });
  assert.ok(readFileSync(path, 'utf8').startsWith(broken + '\n'));
  const reopened = new Router(profile, env);
  assert.equal(reopened.choose('写两段').name, 'default');
  assert.deepEqual(reopened.rows().map(row => row.ok), [false, false, true]);
  const stats = reopened.stats();
  assert.match(stats, /usage\.jsonl.*2.*4/);
  assert.match(stats, /完成 1\/1/);
});

test('自动路由跨多块读取长记录，忽略后台补报，遇到明确结果即停止回读', t => {
  const { profile } = setup(t);
  const router = new Router(profile, { AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'local',
    CYT_MODELS: JSON.stringify({ quality: { baseURL: 'http://127.0.0.1:11434/v1', model: 'review' } }) });
  const path = join(profile.folder('project', true), 'usage.jsonl');
  writeFileSync(path, 'broken\n');
  const failed = { name: 'default', category: 'default', ok: false, ms: 1, tokens: 10, cost: null };
  router.record(failed);
  const runId = randomUUID();
  router.record({ ...failed, runId, requests: [
    { model: '中文模型'.repeat(4000), systemHash: 's', toolsHash: 't', compacted: false },
  ] });
  router.record({ ...failed, runId, supplement: true, ok: true });
  router.record({ ...failed, category: 'economy', ok: true });
  assert.equal(router.choose('一般问题', undefined, assert.fail).name, 'quality');
  assert.match(router.stats(), /完成 0\/2.*30 tokens/);
});

test('真实 CLI 遇到残行在标准错误提示，仍正常请求并将后续用量写到独立行', async t => {
  const { env, workspace, home, cli } = setupCli(t);
  const { baseURL, requests } = await fixture(t, [{ content: '正常回答' }]);
  const profile = new Profile(workspace, home);
  const path = join(profile.folder('project', true), 'usage.jsonl');
  writeFileSync(path, '{"name":');
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'protocol-test', HARNESS_STREAM: '0' });
  const result = await promisify(execFile)(process.execPath, ['dist/cli.js', '普通提问'],
    { env, signal: t.signal, timeout: 60000 });
  assert.equal(result.stdout.trim(), '正常回答');
  assert.match(result.stderr, /usage\.jsonl.*\/stats/);
  assert.equal(requests.length, 1);
  const stats = await cli('/stats');
  assert.match(stats, /usage\.jsonl 第 1 行/);
  assert.match(stats, /完成 1\/1/);
});

test('真正发生紧急压缩时旧工具轮接续点失效，之后的工具轮仍可接续', async t => {
  const ctx = setup(t);
  writeFileSync(join(ctx.workspace, 'document.txt'), 'z'.repeat(6000));
  const { model } = await fixture(t, [
    toolRequest('readFile', { path: 'document.txt' }), { httpStatus: 413 },
    toolRequest('writeFile', { path: 'new.txt', content: 'ok' }), { content: '已完成' },
  ]);
  ctx.checkpoints.begin('先读后写');
  assert.equal(await ask('先读后写', { ...ctx, model }), '已完成');
  ctx.checkpoints.finish();
  const run = ctx.checkpoints.history(ctx).next().value;
  const rounds = run.progress.log.filter(e => e.label === '工具轮结束');
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].boundary, undefined);
  assert.ok(rounds[1].boundary);
  ctx.checkpoints.branch(run.name, run.progress.log.indexOf(rounds[1]) + 1, ctx);
  assert.equal(ctx.session.messages.at(-2).role, 'tool');
});

test('连续续写保留工具轮接续点，终端、历史、胶囊与下一轮收到同一份完整回答', async t => {
  const ctx = setup(t);
  const { model, requests } = await fixture(t, [
    toolRequest('writeFile', { path: 'note', content: 'v1' }),
    { content: '扩大上限前', finish: 'length' },
    { content: '前半', finish: 'length' }, { content: '中段', finish: 'length' }, { content: '后半' },
    { content: '收到' },
  ]);
  const answer = '前半中段后半';
  ctx.checkpoints.begin('写字');
  assert.equal(await ask('写字', { ...ctx, model }), answer);
  ctx.checkpoints.finish();
  const run = ctx.checkpoints.history(ctx).next().value;
  assert.equal(run.answer, answer);
  const step = run.progress.log.findIndex(e => e.boundary) + 1;
  assert.ok(step);
  await capsule('/pack', 'sample', ctx.checkpoints, ctx);
  const data = JSON.parse(readFileSync(join(ctx.workspace, 'sample.cyt'), 'utf8'));
  assert.equal(data.conclusion, answer);
  assert.deepEqual(data.conversation.filter(m => m.role === 'assistant').map(m => m.content), [answer]);
  await ctx.checkpoints.restore(run.name, ctx);
  await ask('继续', { ...ctx, model });
  assert.deepEqual(requests.at(-1).messages.filter(m => m.role === 'assistant' && typeof m.content === 'string' && m.content)
    .map(m => m.content), [answer]);
  ctx.checkpoints.branch(run.name, step, ctx);
  assert.equal(ctx.session.messages.at(-2).role, 'tool');
});
