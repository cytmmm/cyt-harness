import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSession, dispatchTool, Profile, Runtime } from '../dist/index.js';
import { temporaryWorkspace } from '../test-support/fixture.mjs';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { Delivery } from '../dist/agent/acceptance.js';
import { actions } from '../dist/agent/actions.js';

function setup(t) {
  const profile = new Profile(temporaryWorkspace(t), temporaryWorkspace(t));
  const history = new Checkpoints(profile);
  const workspace = profile.root;
  const session = createSession();
  const runtime = new Runtime({ workspace });
  t.after(() => runtime.close());
  const ctx = { profile, session, workspace, runtime, approve: () => true, checkpoints: history };
  session.scope = JSON.stringify([workspace, 'lead', undefined]);
  const delivery = new Delivery('运行测试', report => history.delivery(report));
  const put = (path, data) => writeFileSync(join(workspace, path), data);
  const read = path => readFileSync(join(workspace, path), 'utf8');
  const start = () => {
    history.begin('更新文件');
    history.delivery(delivery.snapshot());
    history.persist(session, []);
    return history.latest();
  };
  const stop = () => {
    history.persist(session, [], true);
    history.finish();
  };
  const run = (code, name = 'executeCommand', overrides) => dispatchTool(name, {
    command: 'node', args: ['-e', 'const fs = require("node:fs");' + code],
  }, { ...ctx, delivery, checkpoints: delivery.recorder(history), ...overrides });
  return { history, workspace, put, read, run, start, stop, ctx, runtime, delivery };
}

test('命令失败也记录未提交原文、新增和删除，按文件预览及回退避开其他冲突', async t => {
  const { history, put, read, run, start, stop, ctx, workspace, delivery } = setup(t);
  put('old file', '\uFEFF未提交\r\n');
  put('deleted', '保留\n');
  start();
  await assert.rejects(run('fs.writeFileSync("old file","new");fs.unlinkSync("deleted");fs.writeFileSync("created","");process.exit(9)'), /进程失败/);
  delivery.verifyFiles();
  stop();
  assert.deepEqual(history.load('auto').progress.changed.sort(), ['created','deleted','old file']);
  const diff = await actions('diff latest -- "old file"', history, ctx);
  assert.match(diff, /未提交/);
  assert.doesNotMatch(diff, /deleted|created/);
  put('old file', 'user change');
  await assert.rejects(actions('undo', history, ctx), /文件已变更/);
  assert.ok(existsSync(join(workspace,'created')));
  assert.ok(!existsSync(join(workspace,'deleted')));
  await assert.rejects(actions('undo -- deleted absent', history, ctx), /没有该文件/);
  await assert.rejects(actions('undo latest deleted', history, ctx), /用法/);
  await assert.rejects(actions('undo --', history, ctx), /用法/);
  await assert.rejects(actions('undo -- deleted', history, { ...ctx, approve: () => false }), /未批准/);
  assert.match(await actions('undo -- deleted created', history, ctx), /回退 2/);
  assert.equal(read('deleted'), '保留\n');
  assert.ok(!existsSync(join(workspace,'created')));
  assert.equal(read('old file'), 'user change');
  put('old file', 'new');
  await actions('undo latest -- "old file"', history, ctx);
  assert.equal(read('old file'), '\uFEFF未提交\r\n');
});

test('手动检查点可还原被命令删除的文件，不保存二进制、受限项和凭据', async t => {
  const { history, put, read, ctx, workspace } = setup(t);
  put('saved','original');
  put('bin','plain');
  mkdirSync(join(workspace, 'node_modules'));
  history.save('safe', ctx);
  const command = { command: 'node', args: ['-e', [
    'const fs = require("node:fs")', 'fs.unlinkSync("saved")', 'fs.writeFileSync("bin", Buffer.from([0,1,2]))',
    ...['.env','node_modules/test','secret.json','deny'].map(file => 'fs.writeFileSync("' + file + '","never save")'),
  ].join(';')] };
  await dispatchTool('executeCommand', command, { ...ctx, permission: ({input}) => input.path === 'deny' ? 'deny' : 'allow' });
  assert.deepEqual(history.load('safe').files, [{ path: 'saved', before: 'original', after: null }]);
  await history.restore('safe',ctx,true);
  assert.equal(read('saved'), 'original');
});

test('前台中断等到退出处理完成，记录最后一次写入', { skip: process.platform === 'win32' }, async t => {
  const { run, start, stop, history, workspace } = setup(t);
  start();
  const controller = new AbortController();
  const pending = run('process.on("SIGTERM",()=>{fs.writeFileSync("ready","last");process.exit(0)});fs.writeFileSync("ready","running");setInterval(()=>{},1000)',
    'executeCommand', { signal: controller.signal });
  while (!existsSync(join(workspace, 'ready'))) await pause(10);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  stop();
  assert.deepEqual(history.load('auto').progress.revisions, [{ path: 'ready', before: null, after: 'last' }]);
});

test('后台中止时补记原任务并让旧验收失效，不污染新任务', async t => {
  const { run, start, stop, history, workspace, runtime, delivery } = setup(t);
  const first = start();
  delivery.record(['node','--test'], true, 0, 'pass 1');
  delivery.verifyFiles();
  delivery.finish();
  const { id } = await run('fs.writeFileSync("started","ok");setInterval(()=>{},1000)', 'backgroundRun');
  stop();
  assert.equal(history.load(first).progress.delivery.verified, true);
  const newer = start();
  while (!existsSync(join(workspace, 'started'))) await pause(10);
  runtime.jobs.stop(id,'lead');
  const result = await runtime.jobs.wait(id,'lead');
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.changes.paths, ['started']);
  stop();
  const before = history.load(first).progress;
  assert.deepEqual(before.changed, ['started']);
  assert.equal(before.delivery.verified, false);
  assert.equal(before.delivery.evidence[0].current, false);
  assert.deepEqual(history.load(newer).progress.changed, []);
});

test('手动执行独立命令也可查看受保护范围并按差异回退', async t => {
  const { ctx, history, workspace } = setup(t);
  await dispatchTool('executeCommand', { command:'node', args:['-e','require("fs").writeFileSync("new","file")'] }, ctx);
  assert.match(await actions('show', history, ctx), /UTF-8/);
  await actions('undo -- new', history, ctx);
  assert.equal(existsSync(join(workspace,'new')), false);
});

test('执行较晚结束的后台命令不重复收集同时发生的内置写入和前台变化', async t => {
  const { ctx, history, run, start, stop, runtime, workspace, delivery } = setup(t);
  start();
  const { id } = await run('setInterval(()=>{},1000)', 'backgroundRun');
  await dispatchTool('writeFile', {path:'built in', content:'first'}, { ...ctx, delivery, checkpoints: delivery.recorder(history) });
  mkdirSync(join(workspace, 'dist'));
  await dispatchTool('writeFile', {path:'dist/output', content:'generated'}, { ...ctx, delivery, checkpoints: delivery.recorder(history) });
  await run('fs.writeFileSync("foreground","second")');
  runtime.jobs.stop(id, 'lead');
  const result = await runtime.jobs.wait(id,'lead');
  stop();
  assert.deepEqual(result.changes.paths, []);
  assert.deepEqual(history.load('auto').progress.revisions.map(r => r.path), ['built in', 'dist/output', 'foreground']);
  await actions('undo',history,ctx);
  assert.equal(existsSync(join(workspace, 'built in')), false);
  assert.equal(existsSync(join(workspace, 'foreground')), false);
});
