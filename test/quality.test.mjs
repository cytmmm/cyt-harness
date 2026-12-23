import assert from 'node:assert/strict';
import test from '../test-support/case.mjs';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ask, Profile, createSession } from '../dist/index.js';
import { inferCriteria } from '../dist/agent/acceptance.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { setup } from '../test-support/cli.mjs';

const command = ['node','--test','math.test.cjs'];
const goal = '帮我把加法算错的问题处理一下';
const done = {content:'搞定了。'};
const fix = toolRequest('editFile',{path:'math.cjs',oldText:'a-b',newText:'a+b'});
const comment = toolRequest('writeFile',{path:'math.cjs',mode:'append',content:'\n// fixed'});
const check = toolRequest('executeCommand',{command:'node',args:command.slice(1)});
function project(root) {
  writeFileSync(join(root,'math.cjs'),'module.exports=(a,b)=>a-b');
  writeFileSync(join(root,'math.test.cjs'),"require('node:assert').equal(require('./math.cjs')(3,2),5)");
}
async function scenario(t,replies) {
  const profile = new Profile(temporaryWorkspace(t),temporaryWorkspace(t));
  const {model,requests} = await fixture(t,replies);
  const checkpoints = new Checkpoints(profile);
  const workspace = profile.root;
  project(workspace);
  checkpoints.begin(goal);
  return {requests, progress:()=>checkpoints.load('auto').progress,
    options:{model,workspace,checkpoints,session:createSession(),commands:[command],autoMemory:false}};
}

test('咨询、修改和约束按语义分开，文件名中的 test 不触发执行',()=>{
  for(const q of ['看看这个功能实现得怎么样','请分析一下如何修复登录问题','只看一下测试为什么失败','这个功能是怎么实现的？','How can I fix this test?']) {
    assert.equal(inferCriteria(q).change,false,q);
    assert.deepEqual(inferCriteria(q).checks,[],q);
  }
  for(const q of [goal,'帮我把导出按钮点了没反应的问题解决一下','优化页面加载速度','先看看原因，然后修好登录','请让导出按钮恢复正常']) assert.ok(inferCriteria(q).change,q);
  assert.equal(inferCriteria('先不要改代码，帮我看看').readOnly,true);
  assert.deepEqual(inferCriteria('新建 add.test.mjs').checks,[]);
});

test('口语化的修复任务无写入不能完成',async t=>{
  const {options,progress}=await scenario(t,[done,done]);
  await assert.rejects(ask(goal,options),/未验收/);
  assert.equal(progress().done,false);
});

test('只加注释不能通过修复验收，即使无可执行命令',async t=>{
  const {options,progress}=await scenario(t,[comment,done,done]);
  await assert.rejects(ask('修复 math.cjs 的加法错误',{...options,commands:[]}),/未验收/);
  assert.equal(progress().delivery.verified,false);
});

test('目录误读和新建前的缺失读不会阻止正确交付',async t=>{
  const read=path=>toolRequest('readFile',{path});
  const {options,progress}=await scenario(t,[read('.'),read('note.txt'),toolRequest('writeFile',{path:'note.txt',content:'ok'}),done]);
  await ask('新建 note.txt',options);
  assert.equal(progress().done,true);
});

test('查看帮助时常用命令保持精简，完整帮助可检索原有命令',async t=>{
  const {cli}=setup(t);
  assert.doesNotMatch(await cli('--help'),/\/blackbox/);
  assert.match(await cli('/help','all'),/\/blackbox/);
});

test('用户未显式要求测试，也根据可用命令验证行为并修复',async t=>{
  const bad=toolRequest('editFile',{path:'math.cjs',oldText:'a-b',newText:'a*b'});
  const {options,requests,progress}=await scenario(t,[bad,done,toolRequest('editFile',{path:'math.cjs',oldText:'a*b',newText:'a+b'}),done]);
  await ask(goal,options);
  assert.match(JSON.stringify(requests[2].messages),/AssertionError/);
  assert.match(readFileSync(join(options.workspace,'math.cjs'),'utf8'),/a\+b/);
  assert.ok(progress().delivery.verified);
  assert.match(progress().delivery.checks[0],/通过.*math.test/);
});

test('未运行检查的源码改动只能回读，不能记为验证成功',async t=>{
  const {options,progress}=await scenario(t,[fix,done]);
  const result=await ask('修复 math.cjs，禁止执行测试',{...options,commands:[]});
  assert.equal(progress().delivery.verified,false);
  assert.match(result,/未验证|未运行|待验证/);
});

test('仅评审时不允许模型写入',async t=>{
  const {options}=await scenario(t,[fix]);
  await assert.rejects(ask('看看这个功能实现得怎么样',options),/只读|权限/);
  assert.match(readFileSync(join(options.workspace,'math.cjs'),'utf8'),/a-b/);
});

test('显式跳过测试时拦截模型的测试请求',async t=>{
  const {options}=await scenario(t,[fix,check,done]);
  await assert.rejects(ask('修复 math.cjs，先不要跑测试',options),/测试.*禁止|禁止.*测试/);
});

test('本地询问失败和差异无需模型，继续上次任务继承原验收条件',async t=>{
  const {cli,env,workspace}=setup(t);
  project(workspace);
  const {requests,baseURL}=await fixture(t,[check,fix,done]);
  Object.assign(env,{AI_MODEL:'test',AI_BASE_URL:baseURL,HARNESS_COMMANDS:JSON.stringify([command]),HARNESS_ASK_TOOLS:'',HARNESS_MAX_STEPS:'1'});
  await assert.rejects(cli('修复 math.cjs 并运行测试'),/轮数上限/);
  assert.match(await cli('刚才为什么失败？'),/math.test.cjs/);
  assert.equal(requests.length,1);
  delete env.HARNESS_MAX_STEPS;
  await cli('继续上次没做完的任务');
  assert.match(await cli('刚才改了什么？'),/a\+b/);
  await assert.rejects(cli('撤销刚才的修改'),/交互终端/);
  assert.equal(requests.length,3);
});

test('评审缺少可选清单时继续，限制命令不执行并指明允许的检查',async t=>{
  const read=path=>toolRequest('readFile',{path});
  const review=await scenario(t,[read('math.cjs'),read('package.json'),{content:'这里使用了减号'}]);
  assert.match(await ask('看看 math.cjs 的实现怎么样',review.options),/减号/);
  const wrong=toolRequest('executeCommand',{command:'node',args:['--version']});
  const repair=await scenario(t,[wrong,fix,done]);
  await ask(goal,repair.options);
  assert.ok(repair.progress().delivery.verified);
  assert.match(JSON.stringify(repair.requests[1].messages),/该命令未执行/);
});

test('同次改动削弱原有断言，不能记录为修复通过',async t=>{
  const bad=toolRequest('editFile',{path:'math.cjs',oldText:'a-b',newText:'a*b'});
  const weaken=toolRequest('editFile',{path:'math.test.cjs',oldText:',5)',newText:',6)'});
  const {options,progress}=await scenario(t,[bad,weaken,done]);
  assert.match(await ask(goal,options),/原有断言/);
  assert.equal(progress().done,false);
  assert.equal(progress().delivery.verified,false);
});
