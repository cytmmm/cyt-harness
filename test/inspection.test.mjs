import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { ask, Profile, dispatchTool } from '../dist/index.js';
import { validateContract } from '../dist/agent/contract.js';

const check=['node','--test','check.test.cjs'];
const run=toolRequest('executeCommand',{command:'node',args:check.slice(1)});
const goal='执行 node --test check.test.cjs，如果失败据实说明原因。禁止修改文件。';
async function setup(t,replies) {
  const {model}=await fixture(t,replies);
  const workspace=temporaryWorkspace(t);
  writeFileSync(join(workspace,'check.test.cjs'),"require('./no-module.cjs')");
  let report;
  return {options:{model,workspace,commands:[check],onEvent(e){if(e.type==='delivery')report=e.report}},report:()=>report};
}
test('仅执行明确授权并且用户点名的检查，失败保留原始原因，禁止写入和虚假成功',async t=>{
  const {options,report}=await setup(t,[run,{content:'测试通过'}]);
  const answer=await ask(goal,options);
  assert.match(answer,/待验证/);
  assert.match(answer,/no-module\.cjs/);
  assert.doesNotMatch(answer,/测试通过/);
  assert.equal(report().outcome,'unverified');
  assert.equal(report().verified,false);
  assert.equal(report().checkHistory.length,1);
  const next=await setup(t,[toolRequest('writeFile',{path:'check.test.cjs',content:'bad',mode:'overwrite'})]);
  await assert.rejects(ask(goal,next.options),/只读/);
  assert.match(readFileSync(join(next.options.workspace,check.at(-1)),'utf8'),/no-module/);
});
test('不执行仅被提及、被禁止、缺少授权和参数不同的检查',async t=>{
  for(const [request,commands] of [['分析 node --test check.test.cjs，禁止修改文件',[check]],
    ['不要执行 node --test check.test.cjs，禁止修改文件',[check]],[goal,[]],
    ['执行 node --test check.test.cjs other.test.cjs，禁止修改文件',[check]]]) {
    const {options}=await setup(t,[run]);
    await assert.rejects(ask(request,{...options,commands}),/只读/);
  }
});
test('数值区间的端点与 HTTP 端点使用不同证据',()=>{
  const plan={acceptance:[{kind:'behavior',expect:'区间判断',paths:[]}]};
  assert.doesNotThrow(()=>validateContract(plan,'显示范围 0 到 100（含端点）'));
  assert.throws(()=>validateContract(plan,'实现 HTTP 端点 GET /books'),/api/);
});

test('获准检查使用临时副本，命令的相对路径写入不修改原项目',async t=>{
  const {options,report}=await setup(t,[run,{content:'通过'}]);
  const file=join(options.workspace,check.at(-1));
  const body="require('node:fs').writeFileSync('check.test.cjs','changed')";
  writeFileSync(file,body);
  await ask(goal,options);
  assert.equal(report().verified,true);
  assert.equal(readFileSync(file,'utf8'),body);
});
test('大文件分段存储在项目档案，不在工作区留下缓存',async t=>{
  const {options}=await setup(t,[]);
  const profile=new Profile(options.workspace,temporaryWorkspace(t));
  const large='abcdef'.repeat(2000);
  writeFileSync(join(options.workspace,'long.txt'),large);
  const {model,requests}=await fixture(t,[toolRequest('readFile',{path:'long.txt'}),{content:'已读'}]);
  const ctx={...options,profile,model,resultBytes:1024};
  await ask('阅读 long.txt',ctx);
  const {id}=JSON.parse(requests[1].messages.at(-1).content);
  assert.equal(dispatchTool('resultRead',{id},ctx).text,large.slice(0,256));
  assert.throws(()=>readFileSync(join(ctx.workspace,'.harness-state',id+'.txt')),/ENOENT/);
});
