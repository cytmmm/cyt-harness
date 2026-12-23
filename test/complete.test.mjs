import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ask, Profile, createSession, dispatchTool } from '../dist/index.js';
import { Steering } from '../dist/steering.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { capsule } from '../dist/personal/capsule.js';
import { replay } from '../dist/personal/replay.js';
import { manageParallel } from '../dist/personal/parallel.js';
import { gitEcho, projectBrief } from '../dist/personal/project.js';
import { insights, recoveries } from '../dist/personal/insights.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

function setup(t) {
  const profile = new Profile(temporaryWorkspace(t), temporaryWorkspace(t));
  const session = createSession();
  session.scope = JSON.stringify([profile.root, 'lead', null]);
  return { workspace: profile.root, profile, session, checkpoints: new Checkpoints(profile), approve: () => true };
}

test('运行命令中暂停、修改计划并继续，旧指令没有完成或被重放', async t => {
  const ctx = setup(t);
  const steering = new Steering();
  const queue = [];
  const cmd = ['node', '-e', "require('node:fs').writeFileSync('started','yes');setTimeout(()=>require('node:fs').writeFileSync('late','x'),10000)"];
  const { model, requests } = await fixture(t, [
    toolRequest('executeCommand', { command: 'node', args: cmd.slice(1) }), { content: '新计划' },
  ]);
  ctx.checkpoints.begin('执行旧计划');
  const task = ask('执行旧计划', { ...ctx, model, commands: [cmd], steering, takeInput: () => queue.splice(0) });
  const { setTimeout: wait } = await import('node:timers/promises');
  const start = Date.now();
  while (!existsSync(join(ctx.workspace,'started'))) {
    if (Date.now() - start > 5000) throw new Error('未启动命令');
    await wait(20);
  }
  steering.interrupt(true);
  await wait(120);
  assert.equal(requests.length, 1);
  queue.push('改成只检查文件');
  steering.interrupt();
  assert.equal(await task, '新计划');
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1].messages), /executeCommand.*改成只检查文件/);
  assert.equal(existsSync(join(ctx.workspace,'late')), false);
  assert.ok(Date.now() - start < 9000);
});

test('跨工作区接续胶囊保留当地改动，冲突时无提前写入，拒绝恢复不会修改待办', async t => {
  const a = setup(t);
  const b = setup(t);
  const file = join(b.workspace, 'demo');
  writeFileSync(join(a.workspace, 'demo'), 'one\ntwo\nthree\n');
  a.checkpoints.begin('更新模块');
  a.session.todos.push({ status: 'pending', content: '执行回归测试' });
  await dispatchTool('writeFile', { path: 'new', content: 'new' }, a);
  await dispatchTool('editFile', { path: 'demo', oldText: 'one', newText: 'ONE' }, a);
  a.checkpoints.persist(a.session, [{ role:'user',content:'更新模块' }, { role:'assistant',content:'修改首行' }], true);
  a.checkpoints.finish();
  await capsule('/pack','demo',a.checkpoints,a);
  writeFileSync(join(b.workspace, 'demo.cyt'), readFileSync(join(a.workspace, 'demo.cyt')));
  writeFileSync(file, 'different\ntwo\nthree\n');
  const unpack = ctx => capsule('/unpack', 'demo --apply', b.checkpoints, ctx);
  await assert.rejects(unpack(b), /冲突/);
  assert.ok(!existsSync(join(b.workspace, 'new')));
  assert.equal(b.session.todos.length,0);
  writeFileSync(file, 'one\ntwo\nTHREE\n');
  await assert.rejects(unpack({ ...b, approve: () => false }), /未批准/);
  assert.equal(b.session.messages.length, 0);
  await unpack(b);
  assert.equal(readFileSync(file,'utf8'), 'ONE\ntwo\nTHREE\n');
  assert.equal(b.session.todos[0].content,'执行回归测试');
  assert.match(b.session.messages[0].content,/修改首行/);
});

test('时间轴按轮回退和分支比较，黑匣子回放无副作用', async t => {
  const ctx = setup(t);
  const { checkpoints, session, workspace } = ctx;
  checkpoints.begin('第一轮');
  const { model } = await fixture(t, [
    toolRequest('writeFile',{ path:'note', content:'v1' }),
    toolRequest('writeFile',{ path:'note', mode:'append', content:'v2' }),
    toolRequest('writeFile',{ path:'new', content:'x' }), {content:'完成'},
  ]);
  await ask('第一轮', { ...ctx, model });
  checkpoints.finish();
  const run = checkpoints.history(ctx).next().value;
  const step = run.progress.log.findIndex(e => e.boundary) + 1;
  assert.match(await replay('replay latest',checkpoints,ctx),/v1v2/);
  assert.equal(readFileSync(join(workspace,'note'),'utf8'),'v1v2');
  writeFileSync(join(workspace,'note'),'external');
  await assert.rejects(replay('rewind latest ' + step,checkpoints,ctx),/已变更/);
  assert.ok(existsSync(join(workspace,'new')));
  writeFileSync(join(workspace,'note'),'v1v2');
  await replay('rewind latest ' + step,checkpoints,ctx);
  assert.equal(readFileSync(join(workspace,'note'),'utf8'),'v1');
  assert.ok(!existsSync(join(workspace,'new')));
  checkpoints.begin('第二轮',undefined,run.name);
  await dispatchTool('writeFile',{ path:'note', mode:'append', content:'v3' },ctx);
  checkpoints.persist(session,session.messages,true);
  checkpoints.finish();
  assert.match(await replay('compare ' + run.name + ' latest', checkpoints,ctx),/v1v3/);
});

test('平行方案按行合并并使用独立副本中的本地依赖实际运行验证', async t => {
  const ctx = setup(t);
  const { workspace, profile } = ctx;
  const before = 'a\nb\n';
  writeFileSync(join(workspace,'file'), before);
  mkdirSync(join(workspace,'node_modules','local-lib'),{recursive:true});
  writeFileSync(join(workspace,'node_modules','local-lib','index.js'),"module.exports = 'A\\nB\\n'");
  writeFileSync(join(workspace,'verify.test.cjs'),"require('assert').equal(require('local-lib'),require('fs').readFileSync('file','utf8'))");
  const rows = ['A','B'].map(key => ({ key, answer: key, usage:'未计价', test:'未运行测试',
    files:[{path:'file',before,after:key === 'A' ? 'A\nb\n' : 'a\nB\n'}] }));
  writeFileSync(join(profile.folder('project',true),'parallel.json'),JSON.stringify({
    scope:JSON.stringify([workspace,null]),results: rows,
  }));
  const result = await manageParallel('merge A B', { ...ctx, commands:[['node','--test']] });
  assert.match(result,/已合并/);
  assert.equal(readFileSync(join(workspace,'file'),'utf8'),'A\nB\n');
});

test('Git 历史与引用分析、偏好冲突和失败后的成功关联', async t => {
  const ctx = setup(t);
  const git = (...args) => execFileSync('git',args,{ cwd:ctx.workspace });
  git('init','-q');
  writeFileSync(join(ctx.workspace,'lib.ts'),'export const x = 1');
  writeFileSync(join(ctx.workspace,'app.ts'),"import { x } from './lib.js';");
  git('add','lib.ts','app.ts');
  git('-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','修复重复加载');
  assert.match(await gitEcho('lib.ts',ctx), /修复重复加载[\s\S]*app.ts/);
  assert.match(await projectBrief(ctx,false),/Git 工作区/);
  ctx.profile.remember('回答简洁','personal');
  ctx.profile.remember('详细解释','project');
  const runs = [
    { name:'two', answer:'改用正确路径', progress:{ goal:'先给结论', additions:[],done:true, log:[{label:'返回',details:'readFile'}] }},
    { name:'one', progress:{ goal:'先给结论',additions:[],done:false,log:[{label:'工具失败',details:'readFile',payload:'ENOENT'}] }},
  ];
  assert.match(insights(runs,ctx.profile),/先给结论[\s\S]*偏好冲突/);
  assert.match(recoveries(runs), /不存在[\s\S]*改用正确路径/);
});
