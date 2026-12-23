import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ask, Profile, Router, createSession, dispatchTool } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { classify, detect } from '../dist/personal/profile.js';
import { lessons } from '../dist/personal/lessons.js';
import { capsule } from '../dist/personal/capsule.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

function setup(t) {
  const home = temporaryWorkspace(t);
  const profile = new Profile(temporaryWorkspace(t), home);
  return { profile, workspace: profile.root, session: createSession() };
}

test('补充要求在工具回执后和最终回复前各处理一次，接续胶囊只导入参考信息', async t => {
  const ctx = setup(t);
  const checkpoints = new Checkpoints(ctx.profile);
  checkpoints.begin('写说明');
  const queue = [];
  const { model, requests } = await fixture(t, req => {
    if (!req.messages.some(m => m.role === 'tool')) {
      queue.push('保留原文', '补充中文');
      return toolRequest('writeFile', { path: 'note', content: 'text' });
    }
    if (!req.messages.some(m => m.content === '再核对一次')) {
      queue.push('再核对一次');
      return { content: '初稿' };
    }
    return { content: '终稿' };
  });
  const answer = await ask('写说明', { ...ctx, model, checkpoints, takeInput: () => queue.splice(0) });
  assert.equal(answer, '终稿');
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[1].messages.slice(-2).map(m => m.content), ['保留原文', '补充中文']);
  assert.equal(requests[2].messages.filter(m => m.content === '保留原文').length, 1);
  checkpoints.finish();
  const first = checkpoints.history(ctx).next().value;
  const index = first.progress.log.findIndex(e => e.boundary);
  const earlier = createSession();
  checkpoints.branch(first.name, index + 1, { ...ctx, session: earlier });
  assert.ok(earlier.messages.some(m => m.role === 'tool'));
  assert.doesNotMatch(JSON.stringify(earlier.messages), /终稿|再核对一次/);
  await capsule('/pack', 'handoff', checkpoints, ctx);
  const session = createSession();
  await capsule('/unpack', 'handoff --continue', checkpoints, { ...ctx, session });
  assert.equal(session.messages.length, 1);
  assert.match(session.messages[0].content, /再核对一次.*终稿/);
  assert.equal(readFileSync(join(ctx.workspace, 'note'), 'utf8'), 'text');
  const log = checkpoints.load(first.name);
  log.progress.patches.push('+password: [example]');
  writeFileSync(join(ctx.profile.project, 'regular-' + first.name + '.json'), JSON.stringify(log));
  await assert.rejects(capsule('/pack', 'unsafe', checkpoints, ctx), /凭据/);
  assert.equal(existsSync(join(ctx.workspace, 'unsafe.cyt')), false);
});

test('工具失败后仅暂存工具名，用户主动保存后下次调用提醒', async t => {
  const ctx = setup(t);
  const { model } = await fixture(t, [toolRequest('readFile', { path: 'private-marker' }),
    toolRequest('readFile', { path: 'file.txt' }), { content: '已读取' }]);
  await assert.rejects(ask('读取缺失文件', { ...ctx, model }), /readFile/);
  assert.equal(ctx.profile.rules().length, 0);
  assert.equal(ctx.profile.lastFailure, 'readFile');
  lessons(ctx.profile, 'save 先核对文件名');
  assert.doesNotMatch(JSON.stringify(ctx.profile.rules()), /private-marker/);
  writeFileSync(join(ctx.workspace, 'file.txt'), '内容');
  const events = [];
  await ask('读一下文本', { ...ctx, model, onEvent: event => events.push(event) });
  assert.ok(events.some(e => e.type === 'notice' && e.text.includes('先核对文件名')));
});

test('候选偏好确认前不落盘，个人规则跨项目并可停用，重复纠正有统计', async t => {
  const ctx = setup(t);
  const { profile } = ctx;
  const { model, requests } = await fixture(t, Array(4).fill({ content: '好' }));
  await ask('以后都用中文回答', { ...ctx, model });
  assert.equal(profile.pending.scope, 'personal');
  assert.equal(profile.rules().length, 0);
  assert.equal(existsSync(join(ctx.workspace, '.harness-memory')), false);
  assert.ok(!requests[0].tools.some(item => item.function.name === 'memoryWrite'));
  const saved = profile.confirm();
  const other = new Profile(temporaryWorkspace(t), profile.home);
  await ask('hi', { model, profile: other, workspace: other.root });
  assert.match(requests[1].messages[0].content, /以后都用中文回答/);
  await ask('以后都用中文回答', { ...ctx, model });
  assert.match(profile.stats(), /1\/2/);
  other.change(saved.id, 'disable', '');
  await ask('hi', { model, profile, workspace: ctx.workspace });
  assert.doesNotMatch(requests[3].messages[0].content, /以后都用中文回答/);
  assert.equal(detect('以后都用这个密码：secret'), undefined);
});

test('项目禁写规则遵守路径边界且不能越过原权限，删除后即时生效', t => {
  const ctx = setup(t);
  ctx.profile.suggest(classify('这个项目禁止修改 db 目录'));
  const rule = ctx.profile.confirm();
  assert.equal(rule.kind, 'denyWrite');
  const write = (path, extra) => dispatchTool('writeFile', { path, content: 'x' }, { ...ctx, ...extra });
  assert.throws(() => write('./db//a.sql'), /禁止写入/);
  assert.throws(() => write('db\\b.txt'), /禁止写入/);
  assert.equal(new Profile(temporaryWorkspace(t), ctx.profile.home).active().length, 0);
  assert.throws(() => write('safe', { allowedTools: [] }), /权限/);
  write('db2');
  ctx.profile.change(rule.id, 'edit', '禁止修改 config');
  assert.throws(() => write('config'), /禁止写入/);
  ctx.profile.change(rule.id, 'delete', '');
  return write('config');
});

test('测试规则只执行已授权命令，负向纠正不会触发命令', async t => {
  const ctx = setup(t);
  assert.equal(classify('每次修改后不要运行测试').kind, 'preference');
  ctx.profile.suggest(classify('每次修改代码后运行测试'));
  assert.equal(ctx.profile.confirm().kind, 'test');
  const notices = [];
  const input = { path: 'x.txt', content: 'written' };
  writeFileSync(join(ctx.workspace, 'receipt.test.cjs'), "require('node:assert').equal(require('node:fs').readFileSync('x.txt','utf8'),'written')");
  await dispatchTool('writeFile', input, { ...ctx, commands: [['node','--test']], notify: n => notices.push(n) });
  assert.match(notices.join(''), /测试通过/);
  await assert.rejects(dispatchTool('writeFile', { ...input, path: 'b.txt' }, {
    ...ctx, commands: [['node','--test']], allowedTools: ['writeFile'],
  }), /权限/);
});

test('成功流程按需保存和加载，不复制原命令参数或工具结果', async t => {
  const ctx = setup(t);
  const { model } = await fixture(t, [toolRequest('writeFile', { path: 'data', content: 'private-marker' }),
    toolRequest('readFile', { path: 'data' }), { content: 'ok' }]);
  await ask('写入再读取', { ...ctx, model });
  assert.equal(ctx.profile.skills().length, 0);
  ctx.profile.saveSkill('roundtrip', 'project', '写入再读取');
  const skill = await dispatchTool('loadSkill', { name: 'roundtrip' }, ctx);
  assert.match(skill, /writeFile[\s\S]+readFile/);
  assert.doesNotMatch(skill, /private-marker/);
  assert.throws(() => dispatchTool('loadSkill', { name: 'roundtrip' }, { ...ctx, allowedTools: [] }), /权限/);
});

test('本地模式阻止外部模型和备用模型，自动调度参考同类失败', t => {
  const { profile } = setup(t);
  const env = { AI_BASE_URL: 'http://127.0.0.1/v1', AI_MODEL: 'main', AI_FALLBACK_MODEL: 'other',
    CYT_MODELS: JSON.stringify({ private: { model: 'local', baseURL: 'http://localhost:8080/v1' },
      quality: { model: 'review', baseURL: 'http://localhost/v1' } }) };
  const router = new Router(profile, env);
  assert.equal(router.choose('架构设计').model.modelId, 'review');
  assert.equal(router.choose('继续修改', 'quality').name, 'quality');
  assert.equal(router.choose('一般问题', 'quality').name, 'default');
  assert.equal(router.choose('继续处理敏感文件', 'quality').name, 'private');
  assert.equal(router.choose('敏感文件').fallbackModel, undefined);
  for (let i = 0; i < 2; i++) router.record({ name: 'default', category: 'default', ok: false, ms: 1, tokens: null, cost: null });
  assert.equal(router.choose('一般问题').name, 'quality');
  const invalid = new Router(profile, { ...env, CYT_MODELS: JSON.stringify({ private: { model: 'bad', baseURL: 'https://example.org/v1' } }) });
  assert.throws(() => invalid.choose('仅本地'), /回环/);
});

test('检查点恢复必须确认，遇到外部改动停止，可单独恢复对话', async t => {
  const ctx = setup(t);
  ctx.checkpoints = new Checkpoints(ctx.profile);
  const path = join(ctx.workspace, 'a.txt');
  writeFileSync(path, 'before');
  ctx.session.messages.push({ role: 'user', content: 'initial' });
  ctx.checkpoints.save('base', ctx);
  ctx.session.messages.push({ role: 'assistant', content: 'later' });
  await dispatchTool('writeFile', { path: 'a.txt', content: 'after', mode: 'overwrite' }, ctx);
  await ctx.checkpoints.restore('base', ctx);
  assert.equal(ctx.session.messages.length, 1);
  assert.equal(readFileSync(path, 'utf8'), 'after');
  await assert.rejects(ctx.checkpoints.restore('base', ctx, true), /未批准/);
  ctx.approve = () => true;
  writeFileSync(path, 'external');
  await assert.rejects(ctx.checkpoints.restore('base', ctx, true), /已变更/);
  assert.equal(readFileSync(path, 'utf8'), 'external');
  writeFileSync(path, 'after');
  await ctx.checkpoints.restore('base', ctx, true);
  assert.equal(readFileSync(path, 'utf8'), 'before');
});

test('命令行独立进程管理规则、导出和禁用导入规则，无需密钥', t => {
  const ctx = setup(t);
  function cli(input, home = ctx.profile.home) {
    const result = spawnSync(process.execPath, ['dist/cli.js', input], {
      env: { ...process.env, CYT_HOME: home, HARNESS_WORKSPACE: ctx.workspace }, encoding: 'utf8', timeout: 60000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  assert.match(cli('/rules create personal 默认中文回答'), /已保存/);
  assert.match(cli('/rules'), /默认中文回答/);
  const exported = cli('/profile export');
  const other = temporaryWorkspace(t);
  cli('/profile import ' + exported, other);
  assert.match(cli('/rules', other), /停用/);
});
