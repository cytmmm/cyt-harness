import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dependencies } from '../dist/agent/boundaryModules.js';
import { assess, validateContract } from '../dist/agent/contract.js';
import { readFileSync, writeFileSync, readdirSync, symlinkSync, mkdirSync } from 'node:fs';
import { ask } from '../dist/index.js';
import { temporaryWorkspace,fixture,toolRequest } from '../test-support/fixture.mjs';
import { verifyExamples } from '../dist/agent/boundaries.js';
import { mergeCoverage } from '../dist/agent/coverage.js';
import { grade, snapshot } from '../scripts/evaluation/grade.mjs';

const before='module.exports=x=>x-1;\n';
const after='module.exports=x=>x<0?null:x+1;\n';
const path='step.cjs';
const testPath='step.test.cjs';
const spec="require('node:assert/strict').equal(require('./step.cjs')(2),3)";
const original=['node','--test',testPath];
const run=toolRequest('executeCommand',{command:'node',args:original.slice(1)});
const change=(oldText,newText)=>toolRequest('editFile',{path,oldText,newText});
const done={content:'已修改'};
const goal='修复 step.cjs，负数返回 null，其他数字加一，保留原测试';
const example={cases:[{args:[-2],expected:null}],reason:'负数返回空值'};
const json=value=>({content:JSON.stringify(value)});
async function setup(t,replies) {
  const workspace=temporaryWorkspace(t);
  writeFileSync(join(workspace,path),before);
  writeFileSync(join(workspace,testPath),spec);
  const {model,requests}=await fixture(t,replies);
  const reports=[];
  const options={model,workspace,commands:[original],boundaryTests:true,
    allowedTools:['readFile','editFile','executeCommand','boundaryTests'],
    onEvent(e){if(e.type==='delivery')reports.push(e.report)}};
  return {options,requests,workspace,report:()=>reports.at(-1)};
}

test('原测试和边界断言分开记录，独立复跑必须重新获得全部覆盖',async t=>{
  const {options,report,workspace,requests}=await setup(t,[change(before,after),done,json(example)]);
  await ask(goal,options);
  const delivery=report();
  assert.equal(delivery.verified,true,JSON.stringify(delivery.gaps));
  assert.deepEqual(delivery.evidence[0].matches,[]);
  assert.deepEqual(delivery.supplements[0].lines,[1]);
  assert.equal(requests[2].tools,undefined);
  assert.equal(readFileSync(join(workspace,testPath),'utf8'),spec);
  assert.deepEqual(readdirSync(workspace).sort(),[path,testPath]);
  const item={allowed:[path],files:{[path]:before,[testPath]:spec},check:original};
  const data={item,root:workspace,files:snapshot(workspace),runs:[{progress:{delivery,done:true,changed:[path],revisions:[]}}]};
  assert.ok((await grade(data)).problems.length);
  assert.deepEqual((await grade({...data,boundaryTests:true})).problems,[]);
  delivery.supplements[0].cases[0].expected=0;
  assert.ok((await grade({...data,boundaryTests:true})).problems.length);
});

test('没有授权、读取受限、仅允许运行指定测试时，标出漏测行且不增加模型请求',async t=>{
  for (const extra of [{boundaryTests:false},{permission:({name})=>name==='boundaryTests'?'deny':'allow'},
    {permission:({name,input})=>name==='readFile' && input.path===testPath?'deny':'allow'},
    {allowedTools:['readFile','editFile','executeCommand']},{only:true}]) {
    const {options,requests,report}=await setup(t,[change(before,after),done]);
    const text=await ask(goal+(extra.only?'，只运行原测试':''),{...options,...extra});
    assert.match(text,/未覆盖分支所在行 1/);
    assert.equal(report().verified,false);
    assert.equal(requests.length,2);
  }
});

test('同一行相反分支可由两条授权命令补全，不重复运行也不发起额外请求',async t=>{
  const {options,requests,report,workspace}=await setup(t,[change(before,after),done]);
  const extra='step.negative.test.cjs';
  writeFileSync(join(workspace,extra),"require('node:assert/strict').equal(require('./step.cjs')(-1),null)");
  await ask(goal,{...options,commands:[original,['node','--test',extra]],boundaryTests:false});
  assert.equal(report().verified,true,JSON.stringify(report().gaps));
  assert.deepEqual(report().checkHistory.map(r=>r.argv),[original,['node','--test',extra]]);
  assert.equal(requests.length,2);
  assert.match(report().checks.join(' '),/联合覆盖/);
  const part={path,points:[{offset:1,line:1,hit:false}]};
  assert.deepEqual(mergeCoverage([part,{path,points:[{offset:2,line:1,hit:true}]}]),[]);
});

test('补充验证命中错误分支后修正，旧回执失效，原命令复验通过',async t=>{
  const broken=after.replace('null','0');
  const {options,requests,report}=await setup(t,[change(before,broken),done,json(example),change(broken,after),done,json(example)]);
  await ask(goal,options);
  assert.match(JSON.stringify(requests[3].messages),/边界断言不符/);
  assert.deepEqual(report().supplements.map(s=>[s.current,s.passed]),[[false,false],[true,true]]);
  assert.equal(report().checkHistory.length,2);
  assert.equal(report().verified,true);
});

test('多次真实断言失败后交给隔离的纠错请求，重读实现并复验',async t=>{
  const bad='module.exports=x=>x-2;\n';
  const {options,report,requests}=await setup(t,[run,change(before,bad),run,change(bad,after),run,done]);
  const diagnosis=await fixture(t,[json({cause:'方向错误',strategy:'按需求加一',verify:'原命令复验'})]);
  await ask(goal,{...options,boundaryTests:false,recoveryModel:diagnosis.model});
  assert.equal(diagnosis.requests.length,1);
  assert.equal(diagnosis.requests[0].tools,undefined);
  assert.match(JSON.stringify(diagnosis.requests[0].messages),/AssertionError/);
  assert.match(JSON.stringify(requests[3].messages),/按需求加一/);
  assert.deepEqual(report().checkHistory.map(s=>s.passed),[false,false,true]);
  assert.equal(report().verified,false);
});

test('拒绝任意代码用例、依赖外部对象的模块及缺失的断言',async()=>{
  const p={path,points:[{line:1,offset:23,hit:false}]};
  await assert.rejects(verifyExamples(p,after,{...example,code:'arbitrary'}),/code/);
  await assert.rejects(verifyExamples(p,'module.exports=x=>require("fs")',example),/独立/);
  await assert.rejects(verifyExamples(p,after,{...example,cases:[]}),/未提供/);
  const result=await verifyExamples(p,after,{...example,cases:[{args:[1],expected:2}]});
  assert.equal(result.matches.length,0);
});

test('嵌套条件只记录实际走过的分支，保留原函数的返回值',async()=>{
  const source='module.exports=x=>x<0?(x===-1?null:42):0;';
  const part={path,points:[{line:1,offset:source.indexOf('42'),hit:false}]};
  const input={reason:'负数分支',cases:[{args:[-1],expected:null}]};
  assert.deepEqual((await verifyExamples(part,source,input)).matches,[]);
  input.cases.push({args:[-2],expected:42});
  assert.deepEqual((await verifyExamples(part,source,input)).matches,[{path,lines:[1]}]);
});

const linked="const unit = require('./lib/unit.cjs');\nmodule.exports=x=>x<0?null:x+unit;\n";
const linkedFiles={'lib/unit.cjs':"module.exports=require('./settings.json').step;",'lib/settings.json':'{"step":1}'};
function install(root) {
  mkdirSync(join(root,'lib'));
  for (const [name,body] of Object.entries(linkedFiles)) writeFileSync(join(root,name),body);
}

test('跨模块原测试和边界用例联合覆盖，独立评分重建依赖并拒绝伪造结果',async t=>{
  const {options,report,workspace,requests}=await setup(t,[change(before,linked),done,json(example)]);
  install(workspace);
  await ask(goal,options);
  const delivery=report();
  assert.equal(delivery.verified,true,JSON.stringify(delivery.gaps));
  assert.deepEqual(delivery.supplements[0].lines,[1,2]);
  assert.equal(JSON.parse(requests.at(-1).messages.at(-1).content).modules.length,2);
  const item={allowed:[path],files:{[path]:before,[testPath]:spec,...linkedFiles},check:original};
  const data={item,root:workspace,files:snapshot(workspace),runs:[{progress:{delivery,done:true,changed:[path],revisions:[]}}],boundaryTests:true};
  assert.deepEqual((await grade(data)).replayed,[path]);
  delivery.supplements[0].cases[0].expected=7;
  assert.ok((await grade(data)).falseCompletion);
});

test('模块路径和读取权限在发送前核对，链接、动态依赖、外部模块和循环均拒绝',async t=>{
  const {options,report,workspace,requests}=await setup(t,[change(before,linked),done]);
  install(workspace);
  await ask(goal,{...options,permission:({name,input})=>name==='readFile' && input.path==='lib/settings.json'?'deny':'allow'});
  assert.equal(report().verified,false);
  assert.equal(requests.length,2);
  assert.doesNotMatch(JSON.stringify(requests),/settings\.json/);
  symlinkSync('step.cjs',join(workspace,'ref.cjs'));
  writeFileSync(join(workspace,'cycle.cjs'),"module.exports=require('./cycle.cjs')");
  for(const expr of ['require("./cycle.cjs")','require("./ref.cjs")','require("../other.cjs")',
    'require("./secrets.json")','require(name)','require("./"+name)','require("node:fs")','import("./ref.cjs")',
    'require.resolve("./ref.cjs")','require("./lib/settings.json").fetch() + process.pid']) {
    assert.equal(dependencies(workspace,path,'module.exports=x=>'+expr,()=>true),undefined,expr);
  }
});

test('生成用例期间依赖原文发生变化，原覆盖立即失效',async t=>{
  let cursor=0;
  const replies=[change(before,linked),done,json(example)];
  const {options,workspace}=await setup(t,()=>{
    if (cursor===2) writeFileSync(join(workspace,'lib/settings.json'),'{"step":2}');
    return replies[cursor++];
  });
  install(workspace);
  await assert.rejects(ask(goal,options),/模块依赖或读取权限已变化/);
});

test('用户限制原测试时不自动加入同名的第二条命令',async t=>{
  const {options,report,workspace}=await setup(t,[change(before,after),done]);
  const extra='step.negative.test.cjs';
  writeFileSync(join(workspace,extra),"require('node:assert/strict').equal(require('./step.cjs')(-1),null)");
  await ask(goal+'，仅运行 node --test step.test.cjs',{...options,commands:[original,['node','--test',extra]]});
  assert.equal(report().verified,false);
  assert.deepEqual(report().checkHistory.map(r=>r.argv),[original]);
});

test('脚本迁移需唯一、匹配且不重叠的真实记录，不能替代测试或重放追加',async t=>{
  const request='仅执行一次 node move.cjs 迁移说明文件';
  const plan=validateContract({acceptance:[{kind:'test',expect:'运行脚本 node move.cjs',paths:['dest.txt']}]},request);
  const verdict={findings:[{item:1,verdict:'pass',checks:[],files:['dest.txt'],reason:'成功'}]};
  const proof={program:'node',script:'move.cjs',overlapping:false,paths:['dest.txt']};
  const check=(scripts,p=plan)=>assess(p,verdict,new Set(['dest.txt']),[],undefined,request,scripts)[0].state;
  assert.equal(check([proof]),'已通过');
  for(const scripts of [[],[proof,proof],[{...proof,overlapping:true}],[{...proof,script:'other.cjs'}],[{...proof,paths:[]}]])
    assert.equal(check(scripts),'待验证');
  assert.equal(check([proof],{acceptance:[{kind:'test',expect:'测试通过',paths:[]}]}),'待验证');
  const call=toolRequest('executeCommand',{command:'node',args:['move.cjs']});
  const {workspace,options}=await setup(t,[call,call]);
  writeFileSync(join(workspace,'move.cjs'),"require('node:fs').appendFileSync('dest.txt','a')");
  await assert.rejects(ask('仅执行一次 node move.cjs 写入结果',{...options,commands:[['node','move.cjs']]}),/阻止重复调用/);
  assert.equal(readFileSync(join(workspace,'dest.txt'),'utf8'),'a');
});
