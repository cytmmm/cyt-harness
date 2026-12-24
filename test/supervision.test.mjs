import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { ask, createSession, Profile } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { assess, contract } from '../dist/agent/contract.js';
import { formatReport } from '../dist/agent/acceptance.js';

const goal = '重构 math.cjs，保留加法行为并运行测试';
const plan = { goal:'重构加法', constraints:['保持行为'], deliverables:['math.cjs'],
  acceptance:[{kind:'behavior',expect:'加法正确',paths:['math.cjs']}],
  steps:[{task:'读取',dependsOn:[]},{task:'重构',dependsOn:[1]},{task:'验证',dependsOn:[2]}] };
const finding = {item:1,verdict:'pass',reason:'核对加法',checks:[1],files:['math.cjs'],observation:''};
const verdict = (overrides={}) => ({findings:[{...finding,...overrides}],omissions:[]});
const json = data => ({content:JSON.stringify(data)});
const edit = (oldText='a-b',newText='a+b') => toolRequest('editFile',{path:'math.cjs',oldText,newText});
const done = {content:'执行者声称已完成，内部标记42'};
const check = ['node','--test','math.test.cjs'];

async function setup(t,replies) {
  const {model,requests} = await fixture(t,replies);
  const workspace = temporaryWorkspace(t);
  writeFileSync(join(workspace,'math.cjs'),'module.exports=(a,b)=>a-b');
  writeFileSync(join(workspace,'math.test.cjs'),"require('node:assert').equal(require('./math.cjs')(3,2),5)");
  const checkpoints = new Checkpoints(new Profile(workspace,temporaryWorkspace(t)));
  checkpoints.begin(goal);
  const session = createSession();
  session.messages.push({role:'user',content:'这是之前会话的私有内容'});
  const events = [], meters = [];
  const options = {model, workspace, session, checkpoints, allowedTools:['editFile','readFile','executeCommand'],
    commands:[check],onEvent:event=>events.push(event),meter:source=>event=> {
      if (event.type==='cacheTrace') meters.push(source);
    }};
  return {requests,options,events,meters,progress:()=>checkpoints.load('auto').progress};
}

test('计划有依赖，审查只看原始要求、差异和真实检查，修复后重新验收',async t=>{
  const reject = json(verdict({verdict:'fix',reason:'请保留返回表达式的括号'}));
  const {requests,options,progress,meters}=await setup(t,[
    json(plan),edit(),done,reject,edit('a+b','(a+b)'),done,json(verdict()),
  ]);
  assert.equal(await ask(goal,options),done.content);
  const {delivery,done:finished}=progress();
  assert.ok(finished && delivery.verified);
  assert.equal(delivery.state,'完成');
  assert.equal(delivery.recoveries,1);
  assert.match(formatReport(delivery),/已通过 · 加法正确/);
  assert.deepEqual(delivery.contract.steps[2].dependsOn,[2]);
  assert.deepEqual(meters,['plan','review','review']);
  assert.equal(requests[0].tools,undefined);
  for (const index of [3,6]) {
    const request=requests[index];
    assert.equal(request.tools,undefined);
    assert.doesNotMatch(JSON.stringify(request.messages),/内部标记42|之前会话|请保留返回表达式/);
    const data=JSON.parse(request.messages.at(-1).content);
    assert.equal(data.goal,goal);
    assert.equal(data.checks[0].matches[0].path,'math.cjs');
    assert.match(data.checks[0].tests[0].content,/equal.*3,2/);
    assert.match(data.changes[0].diff,/a\+b/);
  }
  assert.match(JSON.stringify(requests[4].messages),/保留返回表达式/);
});

test('模型虚构检查、审查被禁止、缺少证据时不采纳执行结论',async t=>{
  for(const mode of ['invented','denied','unknown']) {
    const replies=[json(plan),edit(),done];
    if(mode!=='denied') replies.push(json(verdict(mode==='unknown'?{verdict:'unknown'}:{checks:[9]})));
    const {options,progress,requests}=await setup(t,replies);
    if(mode==='denied') options.permission=({name})=>name==='readFile'?'deny':'allow';
    assert.match(await ask(goal,options),/尚未验证/);
    assert.equal(progress().done,false);
    assert.equal(progress().delivery.state,'待验证');
    assert.equal(requests.length,replies.length);
    assert.doesNotMatch(JSON.stringify(options.session.messages.at(-1)),/内部标记42/);
  }
});

test('多文件行为逐一核对引用，不能借用其他文件或构建命令的覆盖',()=>{
  const files=['math.cjs','client.cjs'];
  const requirement={...plan,acceptance:[{kind:'behavior',expect:'两个实现均工作',paths:files}]};
  const testProof={kind:'test',argv:check,passed:true,current:true,output:'ok',matches:[{path:files[0],lines:[1]}]};
  const other={...testProof,matches:[{path:files[1],lines:[2]}]};
  const evaluate=(proof,checks)=>assess(requirement,verdict({files,checks}),new Set(files),[testProof,proof])[0];
  assert.equal(evaluate(other,[1]).state,'待验证');
  assert.equal(evaluate({...other,kind:'build'},[1,2]).state,'待验证');
  assert.equal(evaluate(other,[1,2]).state,'已通过');
  const extra={...other,matches:[],supplements:[{path:files[1],lines:[2],passed:true,current:true}]};
  assert.equal(evaluate(extra,[1,2]).state,'已通过');
  assert.equal(evaluate({...extra,supplements:[{...extra.supplements[0],current:false}]},[1,2]).state,'待验证');
});

test('迁移保留原文，独立审查收到一次脚本成功记录和两个路径，检查点可复核',async t=>{
  const request='仅执行一次 node move.cjs 迁移说明文件，只能通过脚本写入';
  const migration={...plan,goal:request,deliverables:['new.txt'],acceptance:[
    {kind:'file',expect:'迁移说明文件',paths:['old.txt','new.txt']}]};
  const {options,progress,requests}=await setup(t,[json(migration),
    toolRequest('executeCommand',{command:'node',args:['move.cjs']}),done,
    json(verdict({files:['new.txt','old.txt'],checks:[]}))]);
  writeFileSync(join(options.workspace,'move.cjs'),"require('node:fs').renameSync('old.txt','new.txt')");
  writeFileSync(join(options.workspace,'old.txt'),'same');
  await ask(request,{...options,commands:[['node','move.cjs']]});
  const input=JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.equal(progress().delivery.verified,true);
  assert.deepEqual(input.scripts,progress().delivery.scripts);
  assert.equal(input.scripts.length,1);
  assert.equal(input.scripts[0].script,'move.cjs');
  assert.deepEqual(input.scripts[0].paths.sort(),['new.txt','old.txt']);
  assert.equal(input.scripts[0].overlapping,false);
  assert.equal(readFileSync(join(options.workspace,'new.txt'),'utf8'),'same');
});

test('无改动的重复审查修复会停止，不允许模型凭重述绕过',async t=>{
  const {options,requests}=await setup(t,[json(plan),edit(),done,json(verdict({verdict:'fix'})),done]);
  await assert.rejects(ask(goal,options),/停止重复审查/);
  assert.equal(requests.length,5);
});

test('计划和审查共享预算，结构无效或权限不足时不开始写入',async t=>{
  const usage={prompt_tokens:20,completion_tokens:5};
  for(const [responses,pattern] of [
    [[{...json(plan),usage}],/预算/],
    [[json({...plan,steps:[{task:'循环',dependsOn:[1]}]})],/任务计划格式无效/],
    [[json(plan),edit()],/没有执行权限/],
  ]) {
    const {options,requests}=await setup(t,responses);
    if(responses[0].usage) options.maxTokens=25;
    if(responses.length===2) options.allowedTools=['readFile'];
    await assert.rejects(ask(goal,options),pattern);
    assert.equal(requests.length,responses.length);
    assert.match(readFileSync(join(options.workspace,'math.cjs'),'utf8'),/a-b/);
  }
});

test('计划期间用户补充只读后，不执行旧目标的验证或写入',async t=>{
  const {options,requests}=await setup(t,[json(plan),edit()]);
  let queued=true;
  options.takeInput=()=>requests.length===1 && queued ? (queued=false,['只读，不要修改']) : [];
  await assert.rejects(ask(goal,options),/只读/);
  assert.equal(requests.length,2);
  assert.match(readFileSync(join(options.workspace,'math.cjs'),'utf8'),/a-b/);
});

test('接口与性能需要本次回执中的完整原文，并核对路径、状态和测量阈值',()=>{
  const cases=[
    ['api','GET /orders 返回 200','GET /orders 200','已通过'],
    ['api','GET /orders 返回 200','GET /other 200','待验证'],
    ['api','GET /orders 返回 200','GET /orders 503','待验证'],
    ['performance','P95 不超过 100 ms','P95 0.2 s','待验证'],
    ['performance','P95 不超过 100 ms','P95 0.08 s','已通过'],
    ['performance','吞吐至少 200 QPS','吞吐 199 qps','待验证'],
    ['performance','耗时低于 20 ms','耗时 20ms','待验证'],
  ];
  for(const [kind,expect,observation,state] of cases) {
    const goal=contract.parse({...plan,acceptance:[{kind,expect,paths:['math.cjs']}]});
    const proof={kind:'test',argv:check,current:true,passed:true,output:observation,matches:[{path:'math.cjs',lines:[1]}]};
    const result=fields=>assess(goal,verdict({observation}),new Set(['math.cjs']),[{...proof,...fields}])[0].state;
    assert.equal(result({}),state,observation);
    assert.equal(result({output:'没有实际数据'}),'待验证');
    assert.equal(result({current:false}),'待验证');
  }
});

test('补充需求替换旧计划，依赖新目标复验，简单问答保持单次请求',async t=>{
  const {options,requests}=await setup(t,[json(plan),json({...plan,goal:'使用括号'}),edit('a-b','(a+b)'),done,json(verdict())]);
  let queued=true;
  options.takeInput=()=>requests.length===1 && queued ? (queued=false,['保留括号']) : [];
  await ask(goal,options);
  assert.match(JSON.stringify(requests[1].messages),/保留括号/);
  assert.match(JSON.stringify(requests[4].messages),/保留括号/);
  const simple=await setup(t,[{content:'说明'}]);
  assert.equal(await ask('解释一下如何重构接口',simple.options),'说明');
  assert.equal(simple.requests.length,1);
});

test('审查期间原测试发生变化时使通过记录失效',async t=>{
  const replies=[json(plan),edit(),done,json(verdict())];
  const {options}=await setup(t,request=>{
    if(request.messages[0].content.includes('独立交付审查员'))
      writeFileSync(join(options.workspace,'math.test.cjs'),'// overwritten');
    return replies.shift();
  });
  await assert.rejects(ask(goal,options),/测试文件已发生变化/);
});

test('只读权限被拒的原测试不能随审查发送',async t=>{
  const {requests,options}=await setup(t,[json(plan),edit(),done,json(verdict({verdict:'unknown'}))]);
  options.permission=({name,input})=>name==='readFile' && input.path==='math.test.cjs'?'deny':'allow';
  assert.match(await ask(goal,options),/尚未验证/);
  assert.deepEqual(JSON.parse(requests.at(-1).messages.at(-1).content).checks[0].tests,[]);
});

test('独立的命令验收只认引用的当前同类检查，不能替代功能证据',()=>{
  const conditions=contract.parse({...plan,acceptance:[
    {kind:'test',expect:'原测试通过',paths:[]},
    {kind:'behavior',expect:'加法正确',paths:['math.cjs']},
  ]});
  const result={findings:[{...finding,files:[]},{...finding,item:2}],omissions:[]};
  const proof={kind:'test',argv:check,passed:true,current:true,matches:[],output:'ok'};
  const outcomes=fields=>assess(conditions,result,new Set(['math.cjs']),[{...proof,...fields}]).map(r=>r.state);
  assert.deepEqual(outcomes({}),['已通过','待验证']);
  for(const change of [{kind:'build'},{current:false},{passed:false}])
    assert.deepEqual(outcomes(change),['待验证','待验证']);
});

test('保留原测试的审查未列路径时，从真实通过记录补全证据，保留读取限制',async t=>{
  const request=goal+'，保留原测试';
  const requested={...plan,acceptance:[...plan.acceptance,{kind:'preserve',expect:'保留原测试',paths:[]}]};
  const reviewed={findings:[finding,{...finding,item:2,reason:'原测试不变',files:[]}],omissions:[]};
  for(const blocked of [false,true]){
    const {options,progress,requests}=await setup(t,[json(requested),edit(),done,json(reviewed)]);
    if(blocked) options.permission=({name,input})=>name==='readFile' && input.path==='math.test.cjs'?'deny':'allow';
    await ask(request,options);
    const checkData=JSON.parse(requests.at(-1).messages.at(-1).content).checks[0];
    const result=progress().delivery;
    assert.equal(result.verified,!blocked,JSON.stringify(result.gaps));
    assert.equal(result.assessment[1].state,blocked?'待验证':'已通过');
    assert.equal(result.assessment[1].evidence.includes('math.test.cjs'),!blocked);
    assert.deepEqual(checkData.tests.map(test=>test.path),blocked?[]:['math.test.cjs']);
  }
});
