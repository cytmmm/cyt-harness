import assert from 'node:assert/strict';
import test from '../test-support/case.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, toolRequest, temporaryWorkspace } from '../test-support/fixture.mjs';
import { ask, Runtime, createSession, Profile, dispatchTool } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';

const argv = ['node', '--test', 'add.test.cjs'];
const run = toolRequest('executeCommand', { command: argv[0], args: argv.slice(1) });
const edit = toolRequest('editFile', { path: 'math.cjs', oldText: 'a-b', newText: 'a+b' });
const done = { content: '已修复，测试通过' };
const goal = '修复 math.cjs 并运行测试';

async function setup(t, responses) {
  const workspace = temporaryWorkspace(t);
  const profile = new Profile(workspace, temporaryWorkspace(t));
  const checkpoints = new Checkpoints(profile);
  const session = createSession();
  const events = [];
  const target = join(workspace, 'math.cjs');
  writeFileSync(target, 'module.exports=(a,b)=>a-b');
  writeFileSync(join(workspace, 'add.test.cjs'), "require('node:assert').equal(require('./math.cjs')(3,2),5)");
  const { model, requests } = await fixture(t, responses);
  const options = { model, session, workspace: profile.root, checkpoints, commands: [argv], onEvent: e => events.push(e) };
  checkpoints.begin(goal);
  return { options, requests, target, events, checkpoints };
}

test('测试失败后模型看到原始错误，修复后新测试通过才交付', async t => {
  const {options, requests, target, checkpoints} = await setup(t, [run, edit, run, done]);
  assert.equal(await ask(goal, options), done.content);
  assert.match(JSON.stringify(requests[1].messages), /AssertionError/);
  assert.match(readFileSync(target, 'utf8'), /a\+b/);
  const {progress} = checkpoints.load('auto');
  assert.ok(progress.done && progress.delivery.verified);
  assert.equal(progress.delivery.recoveries, 1);
  assert.match(progress.delivery.checks[0], /^通过/);
});

test('口头成功不算交付，重复同一失败无进展时停止', async t => {
  for (const [responses, reason] of [[[done,done], /未验收/], [[run,run], /同一操作/]]) {
    const {options, requests, checkpoints} = await setup(t, responses);
    await assert.rejects(ask(goal, options), reason);
    assert.equal(requests.length, 2);
    assert.equal(checkpoints.load('auto').progress.done, false);
  }
});

test('只执行修改，模型提前结束时自动调用已授权测试并独立回读', async t => {
  const {options, checkpoints} = await setup(t, [edit, done]);
  await ask(goal, options);
  assert.match(checkpoints.load('auto').progress.delivery.checks[0], /通过.*add.test/);
});

test('拒绝编辑或取消后不继续请求', async t => {
  const {options, requests} = await setup(t, [edit]);
  await assert.rejects(ask(goal, {...options, permission: ({name}) => name === 'editFile' ? 'deny' : 'allow'}), /权限/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(ask(goal, {...options,signal:controller.signal}), /abort/i);
  assert.equal(requests.length, 1);
});

test('中断后恢复保留目标，拒绝在现场变化时继承旧验证', async t => {
  const {options, target, checkpoints, requests} = await setup(t, [edit, done]);
  await assert.rejects(ask(goal, {...options,maxSteps:1}), /轮/);
  checkpoints.finish('中断');
  const first = checkpoints.latest();
  await checkpoints.restore(first, options);
  writeFileSync(target, 'external');
  await assert.rejects(ask('继续', options), /现场文件已变更/);
  assert.equal(requests.length,1);
  writeFileSync(target, 'module.exports=(a,b)=>a+b');
  checkpoints.begin('继续');
  await ask('继续', options);
  assert.equal(checkpoints.load('auto').progress.delivery.goal, goal);
  assert.equal(checkpoints.load('auto').progress.revisions.length,1);
});

test('空测试套件不能充当通过依据', async t => {
  const workspace = temporaryWorkspace(t);
  await assert.rejects(dispatchTool('executeCommand',{command:'node',args:['--test']},
    {workspace,commands:[['node','--test']]}), /未发现有效测试/);
});

test('跨文件符号别名、调用与文档影响都能定位', async t => {
  const workspace = temporaryWorkspace(t);
  writeFileSync(join(workspace,'math.ts'),'export function add(a:number,b:number){return a+b}');
  writeFileSync(join(workspace,'check.test.ts'),"import {add as plus} from './math.js'; plus(1,2)");
  writeFileSync(join(workspace,'README.md'),'Use add here');
  const {references} = await dispatchTool('projectInfo',{files:['math.ts']},{workspace});
  assert.match(references.join('\n'), /调用 add · check.test.ts.*math.ts/);
  assert.match(references.join('\n'), /文档提及 · README/);
});

test('子任务和主任务累计用量，不再发出超预算请求', async t => {
  const usage = { prompt_tokens: 10, completion_tokens: 5 };
  const { model,requests } = await fixture(t, [
    {...toolRequest('subAgent',{task:'分析目录'}), usage}, {content:'分析结束',usage},
  ]);
  await assert.rejects(ask('查目录', {model,allowedTools:['subAgent'],workspace:temporaryWorkspace(t),maxTokens:30}), /预算/);
  assert.equal(requests.length,2);
});

test('验收发现文件已经被再次修改，之前的通过结果作废', async t => {
  const {options,checkpoints} = await setup(t,[edit,run,toolRequest('editFile',{path:'math.cjs',oldText:'a+b',newText:'a*b'}),done,done]);
  await assert.rejects(ask(goal,options), /未验收|同一操作/);
  assert.equal(checkpoints.load('auto').progress.done,false);
});

test('后台任务可等待、按归属隔离和单独停止', async t => {
  const workspace = temporaryWorkspace(t);
  const runtime = new Runtime({workspace});
  t.after(() => runtime.close());
  const args = ['-e','setInterval(()=>{},1000)'];
  const ctx = {runtime,workspace,commands:[['node',...args]]};
  const {id} = await dispatchTool('backgroundRun',{command:'node',args},ctx);
  const done = dispatchTool('backgroundWait',{id},ctx);
  assert.throws(()=>dispatchTool('backgroundStop',{id},{...ctx,actor:'other'}), /未找到/);
  await dispatchTool('backgroundStop',{id},ctx);
  assert.equal((await done).status,'failed');
});

test('候选测试与变更同轮时按调用顺序完成，失败后不继续执行后面的写入', async t => {
  const batch = (...calls) => ({ content:null, tool_calls:calls.flatMap(call => call.tool_calls) });
  const other = toolRequest('writeFile',{path:'wrong.txt',content:'wrong'});
  const {options,checkpoints} = await setup(t, [batch(run,other),batch(edit,run),done]);
  await ask(goal,options);
  assert.deepEqual(checkpoints.load('auto').progress.changed,['math.cjs']);
});

test('回执只从通过验证的任务中召回，回退需审批并检查现场', async t => {
  const {options,checkpoints,target} = await setup(t,[edit,run,done]);
  const {actions} = await import('../dist/agent/actions.js');
  const {experience} = await import('../dist/agent/experience.js');
  await ask(goal,options);
  checkpoints.finish();
  assert.equal(experience(checkpoints, options,'math.cjs').length,1);
  assert.match(await actions('diff',checkpoints,options),/\+module.exports/);
  await assert.rejects(actions('undo',checkpoints,{...options,approve:()=>false}),/未批准/);
  await actions('undo',checkpoints,{...options,approve:()=>true});
  assert.match(readFileSync(target,'utf8'),/a-b/);
});

test('用户要求只分析时禁止文件写入', async t => {
  const {options,target} = await setup(t,[edit]);
  await assert.rejects(ask('只分析 math.cjs，不要修改', options), /只读/);
  assert.match(readFileSync(target,'utf8'),/a-b/);
});
