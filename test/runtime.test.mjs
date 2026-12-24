import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from '../test-support/case.mjs';
import { ask, Runtime, createSession, dispatchTool, registerHook } from '../dist/index.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

function setup(t, options = {}) {
  const workspace = temporaryWorkspace(t);
  const runtime = new Runtime({ workspace, ...options });
  t.after(() => runtime.close());
  return { runtime, workspace, session: createSession() };
}

async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待事件超时');
    await wait(10);
  }
}

test('参数审批在写入前等待，拒绝不写入，Hook 覆盖输入、工具和停止', async t => {
  const workspace = temporaryWorkspace(t);
  const path = 'note.txt';
  const events = [];
  for (const event of ['userPromptSubmit', 'beforeToolUse', 'postToolUse', 'stop']) {
    t.after(registerHook(event, { name: event, run() { events.push(event); return true; } }));
  }
  const options = {
    workspace, allowedTools: ['writeFile'],
    permission: ({ input }) => input.path === path ? 'ask' : 'deny',
    approve: async () => { await wait(1); assert.ok(!existsSync(join(workspace, path))); return true; },
  };
  const { model } = await fixture(t, [toolRequest('writeFile', { path, content: 'ok' }), { content: '完成' }]);
  await ask('写文件', { ...options, model });
  assert.deepEqual(events, ['userPromptSubmit', 'beforeToolUse', 'postToolUse', 'stop']);
  assert.throws(() => dispatchTool('writeFile', { path: 'b', content: '' }, options), /没有执行权限/);
  await assert.rejects(dispatchTool('writeFile', { path, content: 'x', mode: 'overwrite' },
    { ...options, approve: async () => false }), /拒绝/);
  assert.equal(readFileSync(join(workspace, path), 'utf8'), 'ok');
});

test('定点编辑保留字面替换符，glob 不返回隐藏项，歧义时原文不变', t => {
  const ctx = setup(t);
  writeFileSync(join(ctx.workspace, 'one.txt'), 'aabb');
  writeFileSync(join(ctx.workspace, '.hidden.txt'), 'hidden');
  const edit = oldText => dispatchTool('editFile', { path: 'one.txt', oldText, newText: '$&' }, ctx);
  assert.throws(() => edit('a'), /唯一/);
  edit('aa');
  assert.deepEqual(dispatchTool('glob', { pattern: '**/*.txt' }, ctx), ['one.txt']);
  assert.equal(dispatchTool('readFile', { path: 'one.txt' }, ctx), '$&bb');
});

test('历史跨提问复用，第三轮后提醒待办，记忆正文受权限约束', async t => {
  const ctx = setup(t);
  const { model, requests } = await fixture(t, Array.from({ length: 6 }, (_, i) => ({ content: '答复-' + i })));
  for (const query of ['以后都用中文', '继续', '再继续', '进度']) await ask(query, { ...ctx, model });
  assert.match(JSON.stringify(requests[1].messages), /答复-0/);
  assert.deepEqual(requests[3].messages.slice(0, requests[2].messages.length), requests[2].messages);
  assert.match(requests[3].messages.at(-1).content, /连续三轮/);
  const entry = dispatchTool('memoryWrite', { title: '部署约定', content: 'only-when-readable' }, ctx);
  await ask('部署约定', { ...ctx, model, session: createSession() });
  assert.doesNotMatch(requests[4].messages[0].content, /only-when-readable/);
  assert.match(requests[4].messages.at(-1).content, /only-when-readable/);
  await ask('部署约定', { ...ctx, model, session: createSession(), allowedTools: ['memorySearch'] });
  assert.ok(requests[5].messages.at(-1).content.includes(entry.id));
  assert.doesNotMatch(JSON.stringify(requests[5]), /only-when-readable/);
  await assert.rejects(ask('继续', { ...ctx, model, allowedTools: [] }), /独立会话/);
});

test('超长结果可按编号分段无损恢复，包括 emoji', async t => {
  const ctx = setup(t);
  const original = '文本📄'.repeat(800);
  writeFileSync(join(ctx.workspace, 'file.txt'), original);
  const { model, requests } = await fixture(t, [toolRequest('readFile', { path: 'file.txt' }), { content: '已保存' }]);
  await ask('读文件', { ...ctx, model, resultBytes: 508 });
  const { id } = JSON.parse(requests[1].messages.at(-1).content);
  let offset = 0;
  let restored = '';
  while (offset !== null) {
    const page = dispatchTool('resultRead', { id, offset }, { ...ctx, resultBytes: 508 });
    restored += page.text;
    offset = page.next;
  }
  assert.equal(restored, original);
});

test('重启恢复依赖，两个独立进程只有一个能领取已解锁任务', async t => {
  const { runtime, workspace } = setup(t);
  const a = runtime.state.create('A');
  const b = runtime.state.create('B', [a.id]);
  runtime.state.close();
  assert.throws(() => runtime.state.claim('worker', b.id), /依赖/);
  runtime.state.claim('lead', a.id);
  runtime.state.update(a.id, 'lead', 'complete');
  const code = "import {Runtime} from './dist/index.js'; const r = new Runtime({workspace:process.argv[1]}); console.log(r.state.claim(process.argv[2])?.id ?? 'empty'); await r.close()";
  const result = await Promise.all(['x', 'y'].map(name =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, workspace, name])));
  assert.deepEqual(result.map(r => r.stdout.trim()).sort(), [b.id, 'empty'].sort());
});

test('后台命令只投递一次，禁止额外参数，非零退出可查询', async t => {
  const ctx = setup(t);
  const args = ['-e', 'console.log(42); process.exitCode=2'];
  const run = input => dispatchTool('backgroundRun', { command: 'node', args: input },
    { ...ctx, commands: [['node', ...args]] });
  assert.throws(() => run([...args, 'extra']), /未获授权/);
  const job = run(args);
  const status = () => dispatchTool('backgroundStatus', { id: job.id }, ctx);
  assert.equal(status().status, 'running');
  await until(() => status().status !== 'running');
  assert.equal(status().status, 'failed');
  assert.match(ctx.runtime.drain()[0], /42/);
  assert.deepEqual(ctx.runtime.drain(), []);
});

test('五段 cron 保留持久计划，多个运行实例只交付一次', async t => {
  const { runtime, workspace } = setup(t);
  const now = Date.UTC(2026, 5, 1, 0, 0);
  assert.throws(() => runtime.state.schedule('* * *', 'bad'), /五段/);
  runtime.state.schedule('* * * * *', 'temp', false, now);
  const plan = runtime.state.schedule('* * * * *', 'saved', true, now);
  const next = new Runtime({ workspace });
  t.after(() => next.close());
  assert.deepEqual(next.state.schedules(), [plan]);
  assert.deepEqual(next.state.due(now + 60000), [plan]);
  assert.deepEqual(runtime.state.due(now + 60000).map(x => x.prompt), ['temp']);
  runtime.state.cancel(plan.id);
  assert.deepEqual(next.state.schedules(), []);
});

test('队友优先收信，按请求类型和收件人校验审批，同意关闭后停止领取', async t => {
  const { runtime } = setup(t, { pollMs: 5 });
  const team = runtime.team;
  const order = [];
  team.spawn('a', '先读信', async input => { order.push(input); return '收到'; },
    async () => { order.push('claim'); });
  await until(() => order.includes('claim'));
  assert.match(order[0], /先读信/);
  const plan = team.request('a', 'lead', 'plan', '计划');
  assert.throws(() => team.reply('lead', plan.request_id, 'shutdown', true, 'ok'), /不匹配/);
  assert.throws(() => team.reply('a', plan.request_id, 'plan', true, 'ok'), /不匹配/);
  team.reply('lead', plan.request_id, 'plan', true, 'ok');
  assert.throws(() => team.reply('lead', plan.request_id, 'plan', true, 'ok'), /不匹配/);
  const end = team.request('lead', 'a', 'shutdown', '结束');
  team.reply('a', end.request_id, 'shutdown', true, 'ok');
  await until(() => team.list()[0].status === 'closed');
  assert.ok(runtime.drain().some(text => text.includes(end.request_id)));
});

test('任务工作树只影响绑定目录，保留与移除有事件记录', async t => {
  const ctx = setup(t);
  const git = (...args) => execFileSync('git', args, { cwd: ctx.workspace, stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-qm', 'init');
  const state = ctx.runtime.state;
  const { id } = state.create('文件隔离');
  state.update(id, 'lead', 'bind');
  const { model } = await fixture(t, [toolRequest('loadTools', {names:['taskClaim','taskComplete']}), toolRequest('taskClaim', { id }),
    toolRequest('writeFile', { path: 'only.txt', content: 'isolated' }),
    toolRequest('taskComplete', { id }), { content: '完成' }]);
  await ask('操作任务', { ...ctx, model });
  const path = join(ctx.workspace, '.harness-state', 'task-' + id, 'only.txt');
  assert.equal(readFileSync(path, 'utf8'), 'isolated');
  assert.ok(!existsSync(join(ctx.workspace, 'only.txt')));
  state.update(id, 'lead', 'keep');
  assert.throws(() => state.update(id, 'lead', 'remove'), /untracked|modified|更改|跟踪/);
  const { unlinkSync } = await import('node:fs');
  unlinkSync(path);
  state.update(id, 'lead', 'remove');
  assert.deepEqual(state.events(id).map(x => x.action), ['create','bind','claim','complete','keep','remove']);
});

test('MCP stdio 连接后下一轮发现并真实调用工具，拒绝未授权和非法参数', async t => {
  const ctx = setup(t, { servers: { math: { command: process.execPath, args: [resolve('test-support/mcp-server.mjs')] } } });
  const name = 'mcp__math__square';
  const { model, requests } = await fixture(t, [toolRequest('loadTools', {names:['mcpConnect']}), toolRequest('mcpConnect', { server: 'math' }),
    toolRequest('loadTools', {query:'math'}), toolRequest('loadTools', {names:[name]}),
    toolRequest(name, { n: 9 }), { content: '81' }]);
  await ask('计算平方', { ...ctx, model });
  assert.ok(!requests[0].tools.some(tool => tool.function.name === name));
  assert.ok(!requests[2].tools.some(tool => tool.function.name === name));
  assert.match(requests[3].messages.at(-1).content, /mcp__math__square/);
  assert.ok(requests[4].tools.some(tool => tool.function.name === name));
  assert.match(requests[5].messages.at(-1).content, /81/);
  assert.throws(() => dispatchTool(name, { n: 9 }, { ...ctx, allowedTools: [] }), /权限/);
  assert.throws(() => dispatchTool(name, { n: 'nine' }, ctx), /MCP 参数错误/);
});

test('主循环启动队友，先完成 A 再自动认领 B，主会话只收最终答复', async t => {
  const ctx = setup(t, { pollMs: 10, idleMs: 300 });
  const a = ctx.runtime.state.create('A');
  const b = ctx.runtime.state.create('B', [a.id]);
  const seen = [];
  const model = (await import('../dist/index.js')).configuredModel({
    AI_PROVIDER: 'compatible', AI_BASE_URL: 'http://localhost/v1', AI_MODEL: 'protocol-test',
  }, async (_, init) => {
    const request = JSON.parse(init.body);
    const worker = request.messages[0].content.includes('当前身份 dev');
    const last = request.messages.at(-1);
    let message;
    if (!worker) {
      message = last.role === 'tool' ? { content: '已启动' } : toolRequest('teamSpawn', { name: 'dev' });
    } else if (last.role === 'tool') {
      message = { content: '队友完成' };
    } else {
      const id = last.content.includes(b.id) ? b.id : a.id;
      seen.push(id);
      message = toolRequest('taskComplete', { id });
    }
    return Response.json({ choices: [{ index: 0, message: { role: 'assistant', ...message },
      finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] });
  });
  assert.equal(await ask('启动队友', { ...ctx, model, allowedTools:['teamSpawn','taskClaim','taskComplete'] }), '已启动');
  await until(() => ctx.runtime.team.list()[0]?.status === 'idle');
  assert.deepEqual(seen, [a.id, b.id]);
  assert.ok(ctx.runtime.state.tasks().every(task => task.owner === 'dev' && task.status === 'completed'));
  const delivered = JSON.stringify(ctx.session.messages) + JSON.stringify(ctx.runtime.drain());
  assert.match(delivered, /队友完成/);
  assert.doesNotMatch(delivered, /taskComplete-id/);
});

test('旧聊天按整轮裁剪，手动压缩保留最新请求', async t => {
  const ctx = setup(t);
  const { model, requests } = await fixture(t, [
    { content: '首答' }, { content: 'x'.repeat(3000) }, { content: '最近答复' },
    toolRequest('loadTools', {names:['compact']}), toolRequest('compact', {}), { content: '最新答复' },
  ]);
  for (const input of ['初始需求', '旧聊天', '最近请求', '压缩历史']) await ask(input, { ...ctx, model });
  const history = JSON.stringify(requests.at(-1).messages);
  assert.doesNotMatch(history, /旧聊天|xxxx/);
  assert.match(history, /初始需求/);
  assert.match(history, /压缩历史/);
});
