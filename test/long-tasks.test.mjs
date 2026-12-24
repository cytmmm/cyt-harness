import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { validateModelMessages } from 'ai';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { ask, createSession, dispatchTool, Profile } from '../dist/index.js';
import { Delivery } from '../dist/agent/acceptance.js';
import { contextMessage } from '../dist/context.js';
import { createCompactor } from '../dist/compact.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';

function setup(t) {
  const profile = new Profile(temporaryWorkspace(t), temporaryWorkspace(t));
  const session = createSession();
  session.scope = JSON.stringify([profile.root,'lead',null]);
  return {workspace:profile.root, session, checkpoints:new Checkpoints(profile)};
}

test('同一任务不同轮次均能处理上下文溢出，读写不重放',async t=>{
  const ctx=setup(t);
  const read=path=>{
    writeFileSync(join(ctx.workspace,path),path.repeat(path==='a'?6000:14000));
    const tool=toolRequest('readFile',{path});
    tool.tool_calls[0].id=path;
    return tool;
  };
  const {model,requests}=await fixture(t,[
    read('a'),{httpStatus:413},toolRequest('writeFile',{path:'log.txt',mode:'append',content:'X'}),
    read('b'),{httpStatus:413},{content:'完成'},
  ]);
  const calls=[];
  ctx.checkpoints.begin('读取两个文件，向日志追加一次');
  await ask('读取两个文件，向日志追加一次',{...ctx,model,archiveMemory:false,onTool:name=>calls.push(name)});
  assert.deepEqual(calls,['readFile','writeFile','readFile']);
  assert.equal(readFileSync(join(ctx.workspace,'log.txt'),'utf8'),'X');
  assert.equal(requests.length,6);
  for (const [i,id] of [[2,'a'],[5,'b']]) {
    assert.match(requests[i].messages.find(m=>m.tool_call_id===id).content,/中段已省略/);
  }
  assert.equal(validateModelMessages({messages:ctx.session.messages}).valid,true);
});

test('写入后工具轮尚未落盘就中断，跨两次恢复保留确认要求，禁止重放',async t=>{
  const ctx=setup(t);
  const {session,checkpoints,workspace}=ctx;
  const file=join(workspace,'log.txt');
  const call={path:'log.txt',mode:'append',content:'X'};
  const d=new Delivery('写入 log.txt',report=>checkpoints.delivery(report));
  checkpoints.begin(d.goal);
  checkpoints.starting('write','writeFile',call);
  const result=await dispatchTool('writeFile',call,{workspace,delivery:d,checkpoints:d.recorder(checkpoints)});
  checkpoints.ended('write','writeFile',true,result);
  checkpoints.persist(session,[{role:'user',content:d.goal}]);
  const first=checkpoints.latest();
  assert.deepEqual(checkpoints.load(first).progress.pending,['writeFile log.txt']);
  checkpoints.finish('中断');
  await checkpoints.restore(first,ctx);
  assert.deepEqual(session.resumeDelivery.pending,['writeFile log.txt']);
  const {model}=await fixture(t,[toolRequest('readFile',{path:'log.txt'}),toolRequest('writeFile',call)]);
  checkpoints.begin(d.goal);
  await assert.rejects(ask('继续',{...ctx,model,maxSteps:1}),/轮数上限/);
  checkpoints.finish('中断');
  await checkpoints.restore(checkpoints.latest(),ctx);
  assert.deepEqual(session.resumeDelivery.pending,['writeFile log.txt']);
  checkpoints.begin(d.goal);
  await assert.rejects(ask('继续',{...ctx,model}),/需要用户确认/);
  assert.equal(readFileSync(file,'utf8'),'X');
});

test('整轮落盘后普通已完成写入不再处于待确认状态',async t=>{
  const ctx=setup(t);
  const {model}=await fixture(t,[toolRequest('writeFile',{path:'log.txt',mode:'append',content:'ok'})]);
  ctx.checkpoints.begin('写入 log.txt');
  await assert.rejects(ask('写入 log.txt',{...ctx,model,maxSteps:1}),/轮数上限/);
  assert.deepEqual(ctx.checkpoints.load('auto').progress.pending,[]);
});

test('长会话裁剪时完整保留本轮多条用户补充，旧轮工具记录成对裁剪',async t=>{
  const {model,requests}=await fixture(t,[]);
  const user=content=>({role:'user',content});
  const messages=[user('起始'),user('旧轮'.repeat(3000)),user('近期'),user('本轮')];
  const additions=['不要修改测试','保持导出接口','先验证','不要提交'];
  for (const addition of additions) messages.push(contextMessage('steer',addition));
  const compact=createCompactor({model,contextBytes:1500});
  const reduced=await compact({messages});
  assert.deepEqual(reduced.messages.map(m=>m.content),['起始','近期','本轮',...additions]);
  assert.equal(requests.length,0);
});

test('摘要只保留写入方式和路径提示，不靠摘要模型记住追加操作',async t=>{
  const {model}=await fixture(t,[{content:'已处理旧任务'}]);
  const messages=[{role:'user',content:'追加一次'}];
  const pair=(name,input,output)=>{
    messages.push({role:'assistant',content:[{type:'tool-call',toolName:name,toolCallId:name,input}]},
      {role:'tool',content:[{type:'tool-result',toolName:name,toolCallId:name,output:{type:'text',value:output}}]});
  };
  pair('writeFile',{mode:'append',path:'out.txt',content:'X'.repeat(4000)},'ok');
  pair('readFile',{path:'x'},'actual');
  const compact=createCompactor({model,contextBytes:1300});
  const result=await compact({messages});
  const content=JSON.stringify(result.messages);
  assert.match(content,/已处理旧任务/);
  assert.match(content,/out\.txt.*append/);
  assert.doesNotMatch(content,/XXX/);
  assert.equal(validateModelMessages({messages:result.messages}).valid,true);
});

test('回复截断后的临时输出上限不泄漏到下一工具轮',async t=>{
  const {model,requests}=await fixture(t,[
    {content:'不完整',finish:'length'},toolRequest('calculate',{left:2,operator:'+',right:1}),{content:'3'},
  ]);
  assert.equal(await ask('计算',{model,allowedTools:['calculate']}),'3');
  assert.deepEqual(requests.map(r=>r.max_tokens),[8192,65536,8192]);
});

test('连续读写四十轮后恢复，保留已经写入的逐次内容和原始回退点',async t=>{
  const ctx=setup(t);
  const {checkpoints,workspace}=ctx;
  const target=join(workspace,'work.txt');
  const initial='用户原文\n';
  writeFileSync(target,initial);
  writeFileSync(join(workspace,'notes.txt'),'上下文'.repeat(350));
  const replies=[];
  let expected=initial;
  for(let i=1;i<=20;i++) {
    const text=String(i)+'\n';
    expected+=text;
    const write=toolRequest('writeFile',{path:'work.txt',mode:'append',content:text});
    const read=toolRequest('readFile',{path:'notes.txt'});
    write.tool_calls[0].id='write-'+i;
    read.tool_calls[0].id='read-'+i;
    replies.push(write,read);
  }
  const {model,requests}=await fixture(t,[...replies,{content:'完成'}]);
  const options={...ctx,model,allowedTools:['writeFile','readFile'],contextBytes:20000};
  ctx.session.scope=JSON.stringify([ctx.workspace,'lead',options.allowedTools.slice().sort()]);
  checkpoints.begin('追加日志');
  await assert.rejects(ask('追加日志',{...options,maxSteps:40}),/轮数上限/);
  checkpoints.finish('中断');
  await checkpoints.restore('auto',options);
  const saved=ctx.session.resumeDelivery;
  assert.equal(saved.revisions.length,20);
  assert.equal(saved.revisions[0].before,initial);
  assert.equal(saved.revisions.at(-1).after,expected);
  assert.equal(saved.pending.length,0);
  checkpoints.begin('继续');
  await ask('继续',options);
  assert.equal(requests.length,41);
  assert.equal(readFileSync(target,'utf8'),expected);
  assert.equal(checkpoints.load('auto').progress.revisions.length,20);
  assert.ok(requests.some(request=>JSON.stringify(request.messages).includes('重复结果')));
});
